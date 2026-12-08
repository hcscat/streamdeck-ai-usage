// Checks a `streamdeck pack` output (.streamDeckPlugin, a zip) without extracting it to disk:
//   - forbidden entries: .gitattributes / .git*, tests, samples, src, TypeScript, source maps, node_modules,
//     a machine-local node-compile-cache, private AI guideline files
//   - required entries: manifest, bin/plugin.js (+ package.json), bin/claude-statusline.mjs, the PI files
//   - the approved SHA-256 of the archived SDPI component and its complete third-party notice
//   - no network APIs, network/process modules, dynamic code or remote URLs outside the pinned SDK
// CLI: node tools/inspect-pack.mjs <file.streamDeckPlugin>  -> entry list, problems, RESULT line; exit 1 on problems.
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { readPin, SDPI_ENTRY, sha256 } from './vendor-lib.mjs'

const MAX_ENTRY_BYTES = 64 * 1024 * 1024
const MAX_ENTRIES = 16
const ZIP64 = 0xffffffff
const VENDOR_LOCK = fileURLToPath(new URL('../streamdeck/vendor.lock.json', import.meta.url))
const NOTICE_ENTRY = 'ui/THIRD_PARTY_LICENSES.txt'
const NOTICE_FILE = new URL('../THIRD_PARTY_LICENSES.txt', import.meta.url)
const utf8 = new TextDecoder('utf-8', { fatal: true })

// Stream Deck writes ZIP64 entry sizes even when the archive fits in a standard central directory.
function resolveZip64(buf, start, end, entry) {
  const fields = ['usize', 'csize', 'local'].filter((key) => entry[key] === ZIP64)
  if (fields.length === 0) return
  for (let p = start; p + 4 <= end;) {
    const id = buf.readUInt16LE(p)
    const size = buf.readUInt16LE(p + 2)
    p += 4
    if (p + size > end) break
    if (id === 1 && size >= fields.length * 8) {
      for (const [i, key] of fields.entries()) {
        const value = buf.readBigUInt64LE(p + i * 8)
        if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('ZIP64 entry value out of range')
        entry[key] = Number(value)
      }
      return
    }
    p += size
  }
  throw new Error('missing or malformed ZIP64 entry data')
}

/** Central directory of a zip buffer: [{ name, method, csize, usize, local }]. */
export function zipEntries(buf) {
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('not a zip file')
  const count = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  const out = []
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad central directory')
    const nameEnd = p + 46 + buf.readUInt16LE(p + 28)
    const extraEnd = nameEnd + buf.readUInt16LE(p + 30)
    const next = extraEnd + buf.readUInt16LE(p + 32)
    if (next > eocd) throw new Error('truncated central directory')
    const entry = {
      name: utf8.decode(buf.subarray(p + 46, nameEnd)),
      method: buf.readUInt16LE(p + 10),
      csize: buf.readUInt32LE(p + 20),
      usize: buf.readUInt32LE(p + 24),
      local: buf.readUInt32LE(p + 42)
    }
    resolveZip64(buf, nameEnd, extraEnd, entry)
    out.push(entry)
    p = next
  }
  return out
}

/** Uncompressed bytes of one entry (stored or deflated). */
export function entryData(buf, e) {
  if (buf.readUInt32LE(e.local) !== 0x04034b50) throw new Error('bad local header')
  const nameStart = e.local + 30
  const nameEnd = nameStart + buf.readUInt16LE(e.local + 26)
  if (utf8.decode(buf.subarray(nameStart, nameEnd)) !== e.name) throw new Error('ZIP entry names differ')
  const start = nameEnd + buf.readUInt16LE(e.local + 28)
  if (e.usize > MAX_ENTRY_BYTES || start + e.csize > buf.length) throw new Error('invalid ZIP entry size')
  const raw = buf.subarray(start, start + e.csize)
  if (e.method !== 0 && e.method !== 8) throw new Error(`unsupported compression method ${e.method}`)
  const data = e.method === 0 ? raw : zlib.inflateRawSync(raw, { maxOutputLength: MAX_ENTRY_BYTES })
  if (data.length !== e.usize) throw new Error('ZIP entry size differs from its header')
  return data
}

const FORBIDDEN = [
  [/(^|\/)\.gitattributes$/, 'git attributes file'],
  [/(^|\/)\.git(ignore|modules)?(\/|$)/, 'git metadata'],
  [/\.test\.[cm]?[jt]s$/, 'test file'],
  [/(^|\/)test\//, 'test folder'],
  [/(^|\/)samples\//, 'sample'],
  [/(^|\/)src\//, 'source folder'],
  [/\.ts$/, 'TypeScript source'],
  [/\.map$/, 'source map'],
  [/(^|\/)node_modules\//, 'node_modules'],
  [/(^|\/)node-compile-cache\//, 'machine-local V8 compile cache'],
  [/(^|\/)(AGENTS|CLAUDE)[^/]*\.md$/i, 'private guideline file']
]
export const REQUIRED = ['manifest.json', 'bin/plugin.js', 'bin/package.json', 'bin/claude-statusline.mjs', 'ui/usage.html', 'ui/usage.js', SDPI_ENTRY, NOTICE_ENTRY]
const ALLOWED = new Set([
  ...REQUIRED,
  'bin/', 'ui/', 'imgs/', 'imgs/actions/', 'imgs/keys/',
  'imgs/category.png', 'imgs/category@2x.png',
  'imgs/plugin.png', 'imgs/plugin@2x.png',
  'imgs/actions/usage.png', 'imgs/actions/usage@2x.png', 'imgs/keys/usage.png', 'imgs/keys/usage@2x.png'
])
const OWN = ['ui/usage.html', 'ui/usage.js', 'bin/claude-statusline.mjs']
const STRICT = [
  /\b(?:fetch|WebSocket|XMLHttpRequest|EventSource|sendBeacon|WebTransport|RTCPeerConnection)\b/,
  /['"](?:node:)?(?:https?|http2|net|tls|dgram|dns(?:\/promises)?|child_process|worker_threads|cluster|vm|inspector|undici|ws|axios)['"]/,
  /\b(?:eval|getBuiltinModule)\b|\bFunction\s*\(|['"]Function['"]/,
  /\b(?:https?|wss?|ftp):\/\/(?!www\.w3\.org\/2000\/svg\b)/i
]
// Review and re-pin this Rollup prefix when upgrading the locked SDK or its bundled dependencies.
// The exact bytes cover ActionBase's private command/event helper and the SDK's loopback WebSocket
// transport. A look-alike #fetch method or call anywhere else still matches STRICT.
const APP_START = '\n// Trusted-root boundary for local usage files'
const SDK_SHA256 = 'ce0176577027330405e6f350a699b1b5a74cb23e3708e1ae3108c61476432697'
const SDK_NETWORK_INTERNALS = /\b(?:require\$\$(?:0|1\$2|3|5)(?![\w$])|requireWebsocket(?:Server)?\b|connection\b)/

/** @returns {{entries: string[], problems: string[], sdpiSha256: string|null}} */
export function inspectPack(buf) {
  const problems = []
  const list = zipEntries(buf)
  const entries = list.map((e) => e.name)
  if (entries.length > MAX_ENTRIES) problems.push(`too many archive entries: ${entries.length} (maximum ${MAX_ENTRIES})`)
  const prefix = /^[a-z0-9.-]+\.sdPlugin\//i.exec(entries[0] ?? '')?.[0] ?? ''
  const inner = new Map()
  for (const e of list) {
    if (!prefix || !e.name.startsWith(prefix)) {
      problems.push(`outside the plugin folder: ${e.name}`)
      continue
    }
    const rel = e.name.slice(prefix.length)
    if (inner.has(rel)) problems.push(`duplicate: ${e.name}`)
    inner.set(rel, e)
    for (const [re, why] of FORBIDDEN) if (re.test(rel)) problems.push(`forbidden (${why}): ${e.name}`)
    if (!ALLOWED.has(rel)) problems.push(`unexpected: ${e.name}`)
  }
  for (const r of REQUIRED) if (!inner.has(r)) problems.push(`missing: ${prefix}${r}`)
  const read = (rel) => {
    const e = inner.get(rel)
    if (!e) return null
    try {
      return entryData(buf, e)
    } catch (err) {
      problems.push(`unreadable: ${e.name} (${err.message})`)
      return null
    }
  }
  const scan = (rel, isPlugin = false) => {
    const bytes = read(rel)
    if (!bytes) return
    let source
    try {
      source = utf8.decode(bytes)
    } catch {
      problems.push(`${prefix}${rel} is not valid UTF-8`)
      return
    }
    if (isPlugin) {
      source = source.replaceAll('\r\n', '\n')
      const start = source.indexOf(APP_START)
      if (start >= 0) {
        if (sha256(source.slice(0, start)) === SDK_SHA256) source = source.slice(start)
        else problems.push(`${prefix}${rel}: SDK prefix SHA-256 differs from the reviewed bundle`)
      }
    }
    for (const re of STRICT) if (re.test(source)) problems.push(`${prefix}${rel} matches ${re}`)
    if (isPlugin && SDK_NETWORK_INTERNALS.test(source)) problems.push(`${prefix}${rel} uses SDK transport internals`)
  }
  for (const rel of OWN) scan(rel)
  scan('bin/plugin.js', true)
  let sdpiSha256 = null
  const sdpi = read(SDPI_ENTRY)
  if (sdpi) {
    const { pin } = readPin(VENDOR_LOCK)
    sdpiSha256 = sha256(sdpi)
    if (sdpiSha256 !== pin.sha256) problems.push(`${prefix}${SDPI_ENTRY}: SHA-256 differs from the vendor pin`)
  }
  const notice = read(NOTICE_ENTRY)
  if (notice) {
    const expected = fs.readFileSync(NOTICE_FILE, 'utf8').replaceAll('\r\n', '\n')
    if (notice.toString('utf8').replaceAll('\r\n', '\n') !== expected) {
      problems.push(`${prefix}${NOTICE_ENTRY}: differs from the repository notice`)
    }
  }
  return { entries, problems, sdpiSha256 }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = process.argv[2]
  if (!file) {
    console.error('usage: node tools/inspect-pack.mjs <file.streamDeckPlugin>')
    process.exit(2)
  }
  const r = inspectPack(fs.readFileSync(file))
  for (const e of r.entries) console.log(`entry ${e}`)
  for (const p of r.problems) console.log(`problem ${p}`)
  console.log(`RESULT ${JSON.stringify({ entries: r.entries.length, problems: r.problems.length, sdpiSha256: r.sdpiSha256 })}`)
  process.exit(r.problems.length ? 1 : 0)
}
