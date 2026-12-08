// AI Usage Deck v2 (docs/specs/usage-only/VERIFICATION.md): TC-UX (structure), UR (E ring render),
// UB (bands/settings), UC (click refresh), UA (blink state machine/scheduler), UP (PI, docs, pack, samples).
// Modules are loaded inside each test so a missing module fails only the cases that need it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import zlib from 'node:zlib'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { ROOT, tempDir, rmrf, MIN, HOUR, DAY } from './helpers.mjs'

const win = process.platform === 'win32'
const rel = (...p) => path.join(ROOT, ...p)
const PLUGIN = rel('streamdeck', 'local.ai-status-deck.sdPlugin')
const load = (p) => import(pathToFileURL(rel(...p.split('/'))).href)
const core = (name) => load(`core/${name}`)
const NOW = Date.UTC(2026, 11, 7, 3, 0, 0)
const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

async function windows() {
  const { normalizeWindow } = await core('usage.mjs')
  const w = (used, over = {}, window = '5h', now = NOW) =>
    normalizeWindow({ used_pct: used, resets_at: NOW + 2 * HOUR, captured_at: NOW - MIN, ...over }, window, now)
  return { normalizeWindow, w }
}

// ---------- UX: structure (M1) ----------

test('TC-UX01 Orca bridge and project status are gone (files, scripts, code paths)', () => {
  for (const p of ['bridge', 'tools/sync-bridge-copy.mjs', 'core/state.mjs', 'core/project-settings.mjs', 'core/project-inspector.mjs',
    'streamdeck/local.ai-status-deck.sdPlugin/ui/project.html', 'test/deck.test.mjs', 'test/snapshot.test.mjs']) {
    assert.ok(!fs.existsSync(rel(...p.split('/'))), `${p} removed`)
  }
  for (const d of [path.join(PLUGIN, 'imgs', 'actions'), path.join(PLUGIN, 'imgs', 'keys'), rel('streamdeck', 'samples')]) {
    assert.deepEqual(fs.readdirSync(d).filter((n) => /^project/.test(n)), [], `${path.relative(ROOT, d)} has no project images`)
  }
  const pkg = JSON.parse(fs.readFileSync(rel('package.json'), 'utf8'))
  assert.equal(pkg.scripts['test:bridge'], undefined)
  assert.equal(pkg.scripts['validate:bridge'], undefined)
  assert.ok(!/orca/i.test(pkg.description), 'package description has no Orca')
  const sources = [
    ...fs.readdirSync(rel('core')).map((n) => rel('core', n)),
    rel('streamdeck', 'src', 'plugin.ts'),
    ...fs.readdirSync(rel('integrations', 'claude-statusline')).filter((n) => n.endsWith('.mjs')).map((n) => rel('integrations', 'claude-statusline', n))
  ]
  for (const f of sources) {
    const t = code(fs.readFileSync(f, 'utf8'))
    for (const re of [/state\.json/, /HEARTBEAT/, /\bwatchJson\b/, /\bwriteJsonAtomic\b/, /ProjectAction/, /interpretDeckState/]) {
      assert.ok(!re.test(t), `${path.relative(ROOT, f)} still has ${re}`)
    }
  }
})

test('TC-UX02 manifest: same UUID, 0.2.0.0, "AI Usage Deck", no Orca, a single usage action', () => {
  const m = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'manifest.json'), 'utf8'))
  assert.equal(m.UUID, 'local.ai-status-deck')
  assert.equal(m.Version, '0.2.0.0')
  assert.equal(m.Name, 'AI Usage Deck')
  assert.equal(m.Description, 'Claude / ChatGPT / Gemini subscription usage (local files only, zero network)')
  assert.deepEqual(m.Actions.map((a) => a.UUID), ['local.ai-status-deck.usage'])
  assert.ok(!/orca/i.test(JSON.stringify(m)), 'no Orca anywhere in the manifest')
})

function autocrlfCheckout(withAttributes) {
  const dir = tempDir('crlf-')
  try {
    const ui = path.join(dir, 'streamdeck', 'local.ai-status-deck.sdPlugin', 'ui')
    fs.mkdirSync(ui, { recursive: true })
    fs.copyFileSync(path.join(PLUGIN, 'ui', 'sdpi-components.js'), path.join(ui, 'sdpi-components.js'))
    if (withAttributes) fs.copyFileSync(rel('streamdeck', '.gitattributes'), path.join(dir, 'streamdeck', '.gitattributes'))
    fs.copyFileSync(rel('streamdeck', 'vendor.lock.json'), path.join(dir, 'streamdeck', 'vendor.lock.json'))
    const git = (...args) => {
      const r = spawnSync('git', ['-c', 'core.autocrlf=true', '-c', 'core.safecrlf=false', ...args], { cwd: dir, encoding: 'utf8', windowsHide: true })
      assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`)
    }
    git('init', '-q')
    git('add', '-A')
    fs.rmSync(path.join(ui, 'sdpi-components.js'))
    git('checkout-index', '-f', '--all')
    const size = fs.statSync(path.join(ui, 'sdpi-components.js')).size
    const check = spawnSync(process.execPath, [rel('tools', 'vendor-sdpi.mjs'), '--check', '--lock', path.join(dir, 'streamdeck', 'vendor.lock.json'), '--plugin', path.join(dir, 'streamdeck', 'local.ai-status-deck.sdPlugin')], { encoding: 'utf8', windowsHide: true })
    return { size, status: check.status, out: check.stdout + check.stderr }
  } finally {
    rmrf(dir)
  }
}

test('TC-UX03 (TC-X11 moved) streamdeck/.gitattributes keeps sdpi-components.js bytes; nothing inside the plugin folder', () => {
  const attrs = rel('streamdeck', '.gitattributes')
  assert.ok(fs.existsSync(attrs), 'streamdeck/.gitattributes present')
  assert.match(fs.readFileSync(attrs, 'utf8'), /^local\.ai-status-deck\.sdPlugin\/ui\/sdpi-components\.js\s+-text\s*$/m)
  assert.ok(!fs.existsSync(path.join(PLUGIN, 'ui', '.gitattributes')), 'no .gitattributes inside the packaged folder')
  assert.ok(!fs.existsSync(rel('.gitattributes')), 'no new file at the repository root')
  const pinned = JSON.parse(fs.readFileSync(rel('streamdeck', 'vendor.lock.json'), 'utf8')).files['ui/sdpi-components.js'].size
  const kept = autocrlfCheckout(true)
  assert.equal(kept.size, pinned)
  assert.equal(kept.status, 0, kept.out)
  const control = autocrlfCheckout(false)
  assert.notEqual(control.size, pinned, 'without the rule the checkout changes the bytes')
  assert.notEqual(control.status, 0, 'and the build gate refuses it')
})

test('TC-UX04 deckLocation lives in core/deck-dir.mjs; the Claude reader still reads <LOCALAPPDATA>\\AIStatusDeck', { skip: !win }, async () => {
  const { deckLocation } = await core('deck-dir.mjs')
  const { claudeLocation, readApprovedClaudeUsage, CLAUDE_MIRROR_FILE } = await core('claude.mjs')
  const dir = tempDir('deckloc-')
  try {
    const env = { LOCALAPPDATA: dir, SystemRoot: process.env.SystemRoot }
    const deck = path.join(dir, 'AIStatusDeck')
    assert.equal(deckLocation(env).dir, deck)
    assert.equal(claudeLocation(env).file, path.join(deck, CLAUDE_MIRROR_FILE))
    fs.mkdirSync(deck)
    const iso = new Date(NOW - MIN).toISOString()
    fs.writeFileSync(path.join(deck, CLAUDE_MIRROR_FILE), JSON.stringify({ schema: 1, source: 'claude-statusline', written_at: iso, windows: { '5h': { used_pct: 37, resets_at: Math.floor((NOW + HOUR) / 1000), captured_at: iso } } }))
    const r = await readApprovedClaudeUsage(env, NOW)
    assert.equal(r.error, undefined, r.error)
    assert.equal(r.windows['5h'].state, 'ok')
    assert.equal(r.windows['5h'].remaining_pct, 63)
  } finally {
    rmrf(dir)
  }
})

function wrapFs() {
  const mkdirCalls = []
  const impl = { lstatSync: fs.lstatSync, realpathSync: fs.realpathSync, mkdirSync: (p, o) => { mkdirCalls.push({ p, o }); return fs.mkdirSync(p, o) } }
  return { impl, mkdirCalls }
}

test('TC-UX05 deck folder guard: one non-recursive mkdir on a Claude trigger; missing/broken env and junctions create nothing', { skip: !win }, async (t) => {
  const { createDeckDirGuard } = await core('deck-dir.mjs')
  const af = await core('atomic-file.mjs')
  const dir = tempDir('guard-')
  try {
    const base = { ...process.env, LOCALAPPDATA: dir }
    delete base.AI_STATUS_DECK_LOCAL_ROOTS
    const w = wrapFs()
    let calls = 0
    const ensure = (...a) => { calls++; return af.ensureTrustedDir(...a) }
    const g = createDeckDirGuard({ env: base, fs: w.impl, ensure })
    assert.deepEqual(g.onClaudeKey(), { ok: true, created: true })
    assert.equal(w.mkdirCalls.length, 1)
    assert.equal(w.mkdirCalls[0].o, undefined, 'non-recursive mkdir')
    assert.equal(w.mkdirCalls[0].p, path.join(dir, 'AIStatusDeck'))
    assert.equal(g.onClaudeKey().ok, true)
    assert.equal(calls, 1, 'no further work after success')

    for (const [name, env] of [['no LOCALAPPDATA', (() => { const e = { ...base }; delete e.LOCALAPPDATA; return e })()], ['broken config', { ...base, AI_STATUS_DECK_LOCAL_ROOTS: '{x' }]]) {
      const w2 = wrapFs()
      let c2 = 0
      const g2 = createDeckDirGuard({ env, fs: w2.impl, ensure: (...a) => { c2++; return af.ensureTrustedDir(...a) } })
      assert.deepEqual(g2.onClaudeKey(), { ok: false, code: 'no_deck_root' }, name)
      assert.equal(c2, 0, `${name}: ensure not called`)
      assert.equal(w2.mkdirCalls.length, 0, `${name}: nothing created`)
    }

    const real = path.join(dir, 'real')
    fs.mkdirSync(real)
    const link = path.join(dir, 'link')
    try {
      fs.symlinkSync(real, link, 'junction')
    } catch (e) {
      return t.skip(`cannot create junction: ${e.code}`)
    }
    const w3 = wrapFs()
    const g3 = createDeckDirGuard({ env: { ...base, LOCALAPPDATA: link }, fs: w3.impl, ensure: af.ensureTrustedDir })
    const r3 = g3.onClaudeKey()
    assert.equal(r3.ok, false)
    assert.match(r3.code, /reparse_point/)
    assert.equal(w3.mkdirCalls.length, 0)
    assert.ok(!fs.existsSync(path.join(real, 'AIStatusDeck')))
  } finally {
    rmrf(dir)
  }
})

const methodBodies = (src) => {
  const parts = src.split(/override\s+(?:async\s+)?(on\w+)\s*\(/)
  const out = []
  for (let i = 1; i < parts.length; i += 2) out.push({ name: parts[i], body: parts[i + 1] })
  return out
}

test('TC-UX06 plugin wiring: no project action, no settings writes, deck folder only on Claude triggers, cleanup on disappear', () => {
  const src = code(fs.readFileSync(rel('streamdeck', 'src', 'plugin.ts'), 'utf8'))
  for (const re of [/ProjectAction/, /project\.html/, /\.setSettings\(/, /LONG_PRESS/, /watchJson/]) assert.ok(!re.test(src), `plugin.ts has ${re}`)
  const bodies = methodBodies(src)
  const withGuard = bodies.filter((b) => /onClaudeKey\(/.test(b.body)).map((b) => b.name).sort()
  assert.deepEqual(withGuard, ['onDidReceiveSettings', 'onWillAppear'])
  assert.equal([...src.matchAll(/onClaudeKey\(/g)].length, 2, 'no other call site')
  const gone = bodies.find((b) => b.name === 'onWillDisappear')
  assert.ok(gone, 'onWillDisappear present')
  assert.match(gone.body, /blinker\.cancel\(/)
  assert.match(gone.body, /alert\.forget\(/)
  assert.match(gone.body, /painter\.forget\(/)
})

// minimal stored (method 0) / deflated (method 8) zip writer for synthetic packages
function zip(entries, zip64 = false) {
  const locals = []
  const central = []
  let offset = 0
  for (const [name, text, deflate] of entries) {
    const data = Buffer.from(text)
    const body = deflate ? zlib.deflateRawSync(data) : data
    const nameBuf = Buffer.from(name)
    const crc = zlib.crc32(data)
    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(deflate ? 8 : 0, 8)
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nameBuf.length, 26)
    locals.push(lh, nameBuf, body)
    const ch = Buffer.alloc(46)
    const extra = Buffer.alloc(zip64 ? 20 : 0)
    if (zip64) {
      extra.writeUInt16LE(1, 0)
      extra.writeUInt16LE(16, 2)
      extra.writeBigUInt64LE(BigInt(data.length), 4)
      extra.writeBigUInt64LE(BigInt(body.length), 12)
    }
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(deflate ? 8 : 0, 10)
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(zip64 ? 0xffffffff : body.length, 20); ch.writeUInt32LE(zip64 ? 0xffffffff : data.length, 24); ch.writeUInt16LE(nameBuf.length, 28)
    ch.writeUInt16LE(extra.length, 30)
    ch.writeUInt32LE(offset, 42)
    central.push(ch, nameBuf, extra)
    offset += 30 + nameBuf.length + body.length
  }
  const cd = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, end])
}

const P = 'local.ai-status-deck.sdPlugin/'
function packageFixture() {
  return [
    [P + 'manifest.json', '{"UUID":"local.ai-status-deck"}'],
    [P + 'bin/plugin.js', 'export {}\n', true],
    [P + 'bin/package.json', '{ "type": "module" }\n'],
    [P + 'bin/claude-statusline.mjs', 'export {}\n', true],
    [P + 'ui/usage.html', '<script src="usage.js"></script>'],
    [P + 'ui/usage.js', '(function(){})()'],
    [P + 'ui/sdpi-components.js', fs.readFileSync(path.join(PLUGIN, 'ui', 'sdpi-components.js')), true],
    [P + 'ui/THIRD_PARTY_LICENSES.txt', fs.readFileSync(path.join(PLUGIN, 'ui', 'THIRD_PARTY_LICENSES.txt')), true],
    [P + 'imgs/plugin.png', 'png']
  ]
}

test('TC-UX07 package inspector: forbidden entries (.gitattributes, tests, samples, src, maps) and network code are reported', async () => {
  const { inspectPack } = await load('tools/inspect-pack.mjs')
  const good = packageFixture()
  const ok = inspectPack(zip(good))
  assert.deepEqual(ok.problems, [], ok.problems.join('\n'))
  assert.ok(ok.entries.includes(P + 'bin/plugin.js'))
  const bad = inspectPack(zip([...good, [P + 'ui/.gitattributes', 'x -text'], [P + 'samples/a.svg', '<svg/>'], [P + 'src/plugin.ts', ''], [P + 'bin/plugin.js.map', '{}'], [P + 'x.test.mjs', '']]))
  for (const n of ['ui/.gitattributes', 'samples/a.svg', 'src/plugin.ts', 'bin/plugin.js.map', 'x.test.mjs']) assert.ok(bad.problems.some((p) => p.includes(n)), `${n} reported`)
  const missing = inspectPack(zip(good.filter(([n]) => !n.endsWith('ui/usage.js'))))
  assert.ok(missing.problems.some((p) => /missing/.test(p) && p.includes('ui/usage.js')))
  const net = inspectPack(zip(good.map(([n, t, d]) => (n.endsWith('ui/usage.js') ? [n, 'fetch("https://example.com")', d] : n.endsWith('claude-statusline.mjs') ? [n, "import 'node:child_process'", d] : [n, t, d]))))
  assert.ok(net.problems.some((p) => p.includes('ui/usage.js')), 'network call in the PI script reported')
  assert.ok(net.problems.some((p) => p.includes('claude-statusline.mjs')), 'child process in the statusline reported (deflated entry read)')
  const sdk = (body) => inspectPack(zip(good.map(([n, t, d]) => (n.endsWith('bin/plugin.js') ? [n, body, d] : [n, t, d]))))
  for (const body of ['await fetch("https://example.com")', 'globalThis.fetch(u)', 'const f = fetch (u)']) {
    assert.ok(sdk(body).problems.some((p) => p.includes('bin/plugin.js')), `reported: ${body}`)
  }
  // a machine-local V8 compile cache left by a running dev link must never ship
  const cache = inspectPack(zip([...good, [P + 'bin/node-compile-cache/v26.13.0-x64-0/0a1b2c3d', 'x']]))
  assert.ok(cache.problems.some((p) => p.includes('node-compile-cache')), 'compile cache reported')
})

test('TC-UX09 package inspector refuses non-SDK networking and duplicate entries', async () => {
  const { inspectPack } = await load('tools/inspect-pack.mjs')
  const good = packageFixture()
  const bodies = [
    'client.fetch(url)',
    'client["fetch"](url)',
    'class A { async #fetch(command, event) {} async g() { return this.#fetch("getSettings", "didReceiveSettings") } }',
    'new WebSocket(url)',
    'import { request } from "node:https"; request(url)',
    'import("node:net")'
  ]
  for (const body of bodies) {
    const archive = zip(good.map((e) => e[0] === P + 'bin/plugin.js' ? [e[0], body] : e))
    assert.ok(inspectPack(archive).problems.some((p) => p.includes('bin/plugin.js')), body)
  }
  assert.ok(inspectPack(zip([...good, good[1]])).problems.some((p) => /duplicate.*bin\/plugin\.js/.test(p)))
})

test('TC-UX10 package inspector compares the archived SDPI component bytes to the SHA-256 pin', async () => {
  const { inspectPack } = await load('tools/inspect-pack.mjs')
  const good = packageFixture()
  assert.deepEqual(inspectPack(zip(good)).problems, [])
  assert.deepEqual(inspectPack(zip(good, true)).problems, [], 'Stream Deck CLI uses ZIP64 file sizes')
  const changed = good.map(([name, data, deflate]) => {
    if (name !== P + 'ui/sdpi-components.js') return [name, data, deflate]
    const altered = Buffer.from(data)
    altered[altered.length - 1] ^= 1
    return [name, altered, deflate]
  })
  assert.ok(inspectPack(zip(changed, true)).problems.some((p) => /sdpi-components\.js.*SHA-256/.test(p)))
})

test('TC-UX12 package inspector requires the complete third-party notice', async () => {
  const { inspectPack } = await load('tools/inspect-pack.mjs')
  const notice = P + 'ui/THIRD_PARTY_LICENSES.txt'
  const missing = packageFixture().filter(([name]) => name !== notice)
  assert.deepEqual(inspectPack(zip(missing)).problems, [`missing: ${notice}`])

  const truncated = [...missing, [notice, 'MIT License\n', true]]
  assert.deepEqual(inspectPack(zip(truncated, true)).problems, [`${notice}: differs from the repository notice`])
})

test('TC-UX11 an explicit deck with missing or blank LOCALAPPDATA is refused before disk access', { skip: !win }, async () => {
  const { approvedLocalRoot, deckRootProblem, ensureTrustedDir } = await core('atomic-file.mjs')
  const { createDeckDirGuard } = await core('deck-dir.mjs')
  const deck = '\\\\?\\Volume{00000000-0000-0000-0000-000000000001}\\Local\\AIStatusDeck'
  for (const LOCALAPPDATA of [undefined, '', '  ']) {
    const env = { LOCALAPPDATA, AI_STATUS_DECK_LOCAL_ROOTS: JSON.stringify({ schema: 1, deck }) }
    const noIO = new Proxy({}, { get() { assert.fail('deck filesystem access') } })
    assert.equal(approvedLocalRoot('deck', env), null)
    assert.equal(deckRootProblem(env), 'deck_not_default')
    assert.deepEqual(createDeckDirGuard({ env, fs: noIO }).onClaudeKey(), { ok: false, code: 'no_deck_root' })
    assert.deepEqual(ensureTrustedDir(deck, noIO, { env }), { ok: false, code: 'create_not_default_root' })
  }
})

test('TC-UX08 the build clears a stale bin/node-compile-cache before bundling (best effort, never outside bin/)', async () => {
  const text = fs.readFileSync(rel('streamdeck', 'rollup.config.mjs'), 'utf8')
  assert.match(text, /node-compile-cache/)
  const { cleanCompileCache } = await import(pathToFileURL(rel('streamdeck', 'clean-cache.mjs')).href)
  const dir = tempDir('cache-')
  try {
    const bin = path.join(dir, 'bin')
    fs.mkdirSync(path.join(bin, 'node-compile-cache', 'v'), { recursive: true })
    fs.writeFileSync(path.join(bin, 'node-compile-cache', 'v', 'a'), 'x')
    fs.writeFileSync(path.join(bin, 'plugin.js'), 'keep')
    assert.deepEqual(cleanCompileCache(bin), { removed: true })
    assert.ok(!fs.existsSync(path.join(bin, 'node-compile-cache')))
    assert.equal(fs.readFileSync(path.join(bin, 'plugin.js'), 'utf8'), 'keep', 'other outputs untouched')
    assert.deepEqual(cleanCompileCache(bin), { removed: false }, 'nothing to do')
    const failing = { rmSync: () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }) }, existsSync: () => true }
    assert.deepEqual(cleanCompileCache(bin, failing), { removed: false, code: 'EBUSY' }, 'a locked cache is reported, not thrown')
  } finally {
    rmrf(dir)
  }
})

// ---------- UR: E ring render (M2) ----------

const CLAUDE_D = 'M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z'
const CODEX_D = 'M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z'
const GEMINI_D = 'M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z'

async function renderer() {
  const r = await core('render.mjs')
  const { w, normalizeWindow } = await windows()
  const key = (over = {}) => r.renderUsageKey({ provider: 'claude', window: '5h', mode: 'remaining', usage: w(37), now: NOW, ...over }).svg
  return { ...r, w, normalizeWindow, key }
}
const bgOf = (svg) => /<rect [^>]*fill="(#[0-9A-Fa-f]{6})"/.exec(svg)?.[1]?.toLowerCase()
const unxml = (s) => s?.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
const footOf = (svg) => unxml(/<text [^>]*y="131"[^>]*>([^<]*)<\/text>/.exec(svg)?.[1])
const arcOf = (svg) => /<(path|circle) [^>]*class="arc"[^>]*\/>/.exec(svg)?.[0] ?? null
const trackOf = (svg) => /<circle [^>]*class="track"[^>]*\/>/.exec(svg)?.[0] ?? null
const attr = (el, name) => new RegExp(`\\b${name}="([^"]*)"`).exec(el ?? '')?.[1]

// Independent SVG path reader: every segment as absolute M/L/C/A/Z numbers (H/V -> L), arc flags as single
// characters. Used to prove the renderer's normalized icon paths keep the official geometry.
function absoluteSegments(d) {
  const ARGS = { M: 2, L: 2, H: 1, V: 1, C: 6, A: 7, Z: 0 }
  const out = []
  let i = 0, cmd = '', x = 0, y = 0, sx = 0, sy = 0
  const skip = () => { while (i < d.length && /[\s,]/.test(d[i])) i++ }
  const number = () => {
    skip()
    const m = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y
    m.lastIndex = i
    const r = m.exec(d)
    assert.ok(r, `number at ${i} in ${d.slice(i, i + 12)}`)
    i = m.lastIndex
    return Number(r[0])
  }
  const flag = () => { skip(); assert.match(d[i], /[01]/, `arc flag at ${i}`); return Number(d[i++]) }
  while (true) {
    skip()
    if (i >= d.length) break
    if (/[A-Za-z]/.test(d[i])) cmd = d[i++]
    else assert.ok(cmd && !/[Zz]/.test(cmd), `implicit command at ${i}`)
    const up = cmd.toUpperCase()
    assert.ok(up in ARGS, `supported command ${cmd}`)
    const rel = cmd !== up
    const ox = rel ? x : 0, oy = rel ? y : 0
    if (up === 'Z') { out.push(['Z']); x = sx; y = sy; continue }
    if (up === 'M') { x = ox + number(); y = oy + number(); sx = x; sy = y; out.push(['M', x, y]); cmd = rel ? 'l' : 'L'; continue }
    if (up === 'L') { x = ox + number(); y = oy + number(); out.push(['L', x, y]); continue }
    if (up === 'H') { x = ox + number(); out.push(['L', x, y]); continue }
    if (up === 'V') { y = oy + number(); out.push(['L', x, y]); continue }
    if (up === 'C') {
      const c = [ox + number(), oy + number(), ox + number(), oy + number(), ox + number(), oy + number()]
      x = c[4]; y = c[5]; out.push(['C', ...c]); continue
    }
    const a = [number(), number(), number(), flag(), flag()]
    x = ox + number(); y = oy + number(); out.push(['A', ...a, x, y])
  }
  return out
}
// Normalized form the renderer must emit for Qt6Svg: absolute M/L/C/A/Z only, one space between tokens,
// every command letter explicit, arc flags as their own token, plain decimals (no exponent, no "-0").
function assertQtSafePath(d, official, label) {
  const tokens = d.split(' ')
  const ARGS = { M: 2, L: 2, C: 6, A: 7, Z: 0 }
  let k = 0
  assert.equal(tokens[0], 'M', `${label}: starts with M`)
  while (k < tokens.length) {
    const c = tokens[k++]
    assert.ok(c in ARGS, `${label}: command token "${c}"`)
    for (let n = 0; n < ARGS[c]; n++, k++) {
      const t = tokens[k]
      if (c === 'A' && (n === 3 || n === 4)) assert.match(t, /^[01]$/, `${label}: arc flag "${t}"`)
      else assert.match(t ?? '', /^-?(0|[1-9]\d*)(\.\d*[1-9])?$/, `${label}: number "${t}"`)
      assert.notEqual(t, '-0', `${label}: no -0`)
    }
  }
  const got = absoluteSegments(d)
  const want = absoluteSegments(official)
  assert.equal(got.length, want.length, `${label}: segment count`)
  for (let s = 0; s < want.length; s++) {
    assert.equal(got[s][0], want[s][0], `${label}: segment ${s} command`)
    for (let n = 1; n < want[s].length; n++) assert.ok(Math.abs(got[s][n] - want[s][n]) <= 0.001, `${label}: segment ${s} value ${n}: ${got[s][n]} vs ${want[s][n]}`)
  }
}
// Minimal element tree of the renderer output (attributes kept as raw strings).
function svgTree(svg) {
  const re = /<(\/?)([A-Za-z][\w-]*)((?:\s+[\w:-]+="[^"]*")*)\s*(\/?)>|([^<]+)/gy
  const root = { name: '#doc', attrs: '', children: [], parent: null }
  let cur = root, m
  while (re.lastIndex < svg.length && (m = re.exec(svg))) {
    if (m[5] !== undefined) { assert.equal(cur.name, 'text', `text content only inside <text>: ${m[5]}`); continue }
    if (m[1]) { assert.equal(cur.name, m[2], `closing </${m[2]}>`); cur = cur.parent; continue }
    const el = { name: m[2], attrs: m[3], children: [], parent: cur }
    cur.children.push(el)
    if (!m[4]) cur = el
  }
  assert.equal(re.lastIndex, svg.length, 'whole document parsed')
  assert.equal(cur, root, 'all elements closed')
  assert.equal(root.children.length, 1, 'one root element')
  return root.children[0]
}
const walk = (el, f) => { f(el); for (const c of el.children) walk(c, f) }
const OFFICIAL = { claude: CLAUDE_D, codex: CODEX_D, gemini: GEMINI_D }
/** The icon <path> elements: children of the root-level <g transform> group. */
function iconPathsOf(svg) {
  const groups = svgTree(svg).children.filter((c) => c.name === 'g')
  assert.equal(groups.length, 1, 'one icon group under the root')
  assert.equal(attr(groups[0].attrs, 'transform'), ICON_TRANSFORM)
  return groups[0].children.map((p) => {
    assert.equal(p.name, 'path', 'icon group holds only paths')
    return { d: attr(p.attrs, 'd'), fill: attr(p.attrs, 'fill'), rule: attr(p.attrs, 'fill-rule') }
  })
}
const ICON_TRANSFORM = `translate(49 33) scale(${46 / 24})`
const hasIcon = (svg, provider) => {
  const paths = iconPathsOf(svg)
  assert.ok(paths.length > 0, 'icon paths')
  for (const p of paths) assertQtSafePath(p.d, OFFICIAL[provider], provider)
  return true
}

test('TC-UR01 ring geometry: 144 canvas rx 18, R 40.25 / 13.5 stroke from 12 o\'clock, dark medallion r 34.5', async () => {
  const { key } = await renderer()
  const svg = key()
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="144" height="144" viewBox="0 0 144 144">/)
  assert.match(svg, /<rect [^>]*rx="18"/)
  const track = trackOf(svg)
  assert.ok(track, 'track ring')
  for (const [k, v] of [['cx', '72'], ['cy', '56'], ['r', '40.25'], ['stroke-width', '13.5'], ['fill', 'none']]) assert.equal(attr(track, k), v, `track ${k}`)
  const arc = arcOf(svg)
  assert.equal(attr(arc, 'transform'), 'rotate(-90 72 56)')
  assert.equal(attr(arc, 'stroke-width'), '13.5')
  assert.match(svg, /<circle cx="72" cy="56" r="34\.5" fill="#12151d"\/>/)
})

test('TC-UR02 official icons: exact 24x24 paths, colours and fill rules, 46 px, inline only', async () => {
  const { key, ICONS } = await renderer()
  assert.ok(ICONS, 'ICONS exported')
  const claude = key({ provider: 'claude' })
  const [cp, ...cRest] = iconPathsOf(claude)
  assert.deepEqual([cp.fill, cp.rule, cRest.length], ['#D97757', 'nonzero', 0], 'Claude path')
  assertQtSafePath(cp.d, CLAUDE_D, 'claude')
  const codex = key({ provider: 'codex' })
  const [xp, ...xRest] = iconPathsOf(codex)
  assert.deepEqual([xp.fill, xp.rule, xRest.length], ['#FFFFFF', 'evenodd', 0], 'ChatGPT path')
  assertQtSafePath(xp.d, CODEX_D, 'codex')
  const gem = key({ provider: 'gemini' })
  const gp = iconPathsOf(gem)
  assert.deepEqual(gp.map((p) => [p.fill, p.rule]), [['#3186FF', undefined], ['url(#gem-0)', undefined], ['url(#gem-1)', undefined], ['url(#gem-2)', undefined]], 'Gemini base + three gradient layers')
  for (const p of gp) assertQtSafePath(p.d, GEMINI_D, 'gemini')
  for (const [x1, y1, x2, y2, color, offset] of [['7', '15.5', '11', '12', '#08B962', '1'], ['8', '5.5', '11.5', '11', '#F94543', '1'], ['3.5', '13.5', '17.5', '12', '#FABC12', '0.46']]) {
    const re = new RegExp(`<linearGradient id="gem-\\d" gradientUnits="userSpaceOnUse" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"><stop offset="0" stop-color="${color}"/><stop offset="${offset}" stop-color="${color}" stop-opacity="0"/></linearGradient>`)
    assert.match(gem, re, `${color} gradient`)
  }
  for (const svg of [claude, codex, gem]) {
    assert.equal(svg.match(/<svg\b/g).length, 1, 'no nested <svg> (Qt6Svg 6.11.1 skips it: QTBUG-121981)')
    assert.ok(svg.includes(`<g transform="${ICON_TRANSFORM}">`), '46 px icon box at 49,33')
    const body = svg.replace(' xmlns="http://www.w3.org/2000/svg"', '')
    assert.ok(!/https?:|href|<image|@import|<script/i.test(body), 'no external reference')
  }
})

test('TC-UR03 bottom line: window + time left only (5H 1h 49m / 7D 3d 2h / 5H <1m / 5H --), English, no % or model', async () => {
  const { key, w, normalizeWindow } = await renderer()
  const text = (svg) => {
    const m = /<text ([^>]*)>([^<]*)<\/text>/.exec(svg)
    assert.ok(m, 'one text line')
    assert.equal([...svg.matchAll(/<text /g)].length, 1, 'exactly one text element')
    assert.equal(attr(m[1], 'y'), '131')
    assert.equal(attr(m[1], 'font-size'), '21')
    assert.equal(attr(m[1], 'font-weight'), '700')
    return unxml(m[2])
  }
  assert.equal(text(key({ usage: w(37, { resets_at: NOW + HOUR + 49 * MIN + 30_000 }) })), '5H 1h 49m')
  assert.equal(text(key({ window: '7d', usage: w(37, { resets_at: NOW + 3 * DAY + 2 * HOUR + 30_000 }, '7d') })), '7D 3d 2h')
  assert.equal(text(key({ usage: w(37, { resets_at: NOW + 30_000 }) })), '5H <1m')
  assert.equal(text(key({ usage: normalizeWindow(null, '5h', NOW) })), '5H --')
  assert.equal(text(key({ usage: null })), '5H --')
  for (const svg of [key(), key({ mode: 'used' }), key({ provider: 'codex' })]) {
    const t = text(svg)
    assert.ok(!/%|[가-힣]|Claude|ChatGPT|Gemini|Codex|남음|사용/.test(t), t)
  }
})

test('TC-UR04 progress arc follows the mode; round caps only for 0 < pct < 100 and not stale; 100 % full circle, 0 % none', async () => {
  const { key, w } = await renderer()
  const rem = arcOf(key())
  assert.equal(attr(rem, 'data-pct'), '63')
  assert.equal(attr(rem, 'stroke-linecap'), 'round')
  assert.equal(attr(arcOf(key({ mode: 'used' })), 'data-pct'), '37')
  const full = arcOf(key({ usage: w(0) }))
  assert.match(full, /^<circle /)
  assert.equal(attr(full, 'data-pct'), '100')
  assert.equal(attr(full, 'stroke-linecap'), undefined)
  assert.equal(arcOf(key({ usage: w(0), mode: 'used' })), null, 'used 0 %: no arc')
  const stale = arcOf(key({ usage: w(37, { captured_at: NOW - 45 * MIN }) }))
  assert.equal(attr(stale, 'stroke-linecap'), undefined)
})

const E1_BG = { claude: '#231612', codex: '#10201d', gemini: '#131a2e' }
const E2_BG = { claude: '#9a4322', codex: '#0f766e', gemini: '#1d4ed8' }

test('TC-UR05 E1 (default): dark brand tint per provider, thin border, traffic-light ring', async () => {
  const { key, w } = await renderer()
  for (const p of ['claude', 'codex', 'gemini']) {
    const svg = key({ provider: p })
    assert.equal(bgOf(svg), E1_BG[p], p)
    const frame = /<rect [^>]*>/.exec(svg)[0]
    assert.ok(Number(attr(frame, 'stroke-width')) > 0 && Number(attr(frame, 'stroke-width')) <= 3, 'thin border')
  }
  assert.equal(attr(arcOf(key({ usage: w(37) })), 'stroke'), '#22c55e')
  assert.equal(attr(arcOf(key({ usage: w(60) })), 'stroke'), '#eab308')
  assert.equal(attr(arcOf(key({ usage: w(90) })), 'stroke'), '#ef4444')
})

test('TC-UR06 E2: vivid brand background, high-contrast ring white / light yellow / light red', async () => {
  const { key, w } = await renderer()
  for (const p of ['claude', 'codex', 'gemini']) assert.equal(bgOf(key({ provider: p, bgStyle: 'e2' })), E2_BG[p], p)
  assert.equal(attr(arcOf(key({ bgStyle: 'e2', usage: w(37) })), 'stroke'), '#ffffff')
  assert.equal(attr(arcOf(key({ bgStyle: 'e2', usage: w(60) })), 'stroke'), '#fef08a')
  assert.equal(attr(arcOf(key({ bgStyle: 'e2', usage: w(90) })), 'stroke'), '#fecaca')
})

test('TC-UR07 E3 traffic background: green / yellow / red key, ring and text in fg, medallion kept', async () => {
  const { key, w } = await renderer()
  for (const [used, bg, fg] of [[37, '#15803d', '#ffffff'], [60, '#eab308', '#111827'], [90, '#dc2626', '#ffffff']]) {
    for (const bgStyle of ['e1', 'e2']) {
      const svg = key({ usage: w(used), trafficBg: true, bgStyle })
      assert.equal(bgOf(svg), bg, `${used}% ${bgStyle}`)
      assert.equal(attr(arcOf(svg), 'stroke'), fg)
      assert.equal(attr(/<text [^>]*>/.exec(svg)[0], 'fill'), fg)
      assert.match(svg, /<circle cx="72" cy="56" r="34\.5" fill="#12151d"\/>/)
    }
  }
})

test('TC-UR08 reset passed: corrected to 100 % left / 0 % used, safe colour, "--", dashed ring', async () => {
  const { key, w } = await renderer()
  const reset = w(80, { resets_at: NOW - MIN })
  assert.equal(reset.state, 'reset')
  const svg = key({ usage: reset })
  const arc = arcOf(svg)
  assert.equal(attr(arc, 'data-pct'), '100')
  assert.equal(attr(arc, 'stroke'), '#22c55e')
  assert.equal(attr(arc, 'stroke-dasharray'), '10 6')
  assert.equal(footOf(svg), '5H --')
  const used = key({ usage: reset, mode: 'used' })
  assert.equal(arcOf(used), null, '0 % used: no arc')
  assert.equal(attr(trackOf(used), 'stroke-dasharray'), '10 6', 'the dashed track still marks it')
  assert.equal(bgOf(key({ usage: reset, trafficBg: true })), '#15803d')
})

test('TC-UR09 stale: dashed ring (10 6) on the ring itself, no outer dashed border', async () => {
  const { key, w } = await renderer()
  const svg = key({ usage: w(37, { captured_at: NOW - 45 * MIN }) })
  assert.equal(attr(arcOf(svg), 'stroke-dasharray'), '10 6')
  assert.equal(attr(trackOf(svg), 'stroke-dasharray'), '10 6')
  assert.ok(!/<rect [^>]*stroke-dasharray/.test(svg), 'no dashed rectangle')
  assert.ok(!/stroke-dasharray/.test(key()), 'fresh value is solid')
})

test('TC-UR15 Qt6Svg-safe structure: one <svg>, root-level <defs> and icon <g>, normalized official paths for every key', async () => {
  const { key, w, normalizeWindow } = await renderer()
  const ALLOWED = new Set(['svg', 'defs', 'linearGradient', 'stop', 'rect', 'circle', 'path', 'g', 'text'])
  const usages = [w(37), w(62), w(88), w(37, { captured_at: NOW - 45 * MIN }), w(80, { resets_at: NOW - MIN }), normalizeWindow(null, '5h', NOW), null]
  const PATHS = { claude: 1, codex: 1, gemini: 4 }
  let n = 0
  for (const provider of ['claude', 'codex', 'gemini']) {
    for (const style of [{}, { bgStyle: 'e2' }, { trafficBg: true }, { bgStyle: 'e2', trafficBg: true }]) {
      for (const frame of ['steady', 'off']) {
        for (const usage of usages) {
          for (const wm of [{}, { window: '7d', mode: 'used' }]) {
            const label = `${provider} ${JSON.stringify(style)} ${frame} ${usage?.state ?? 'null'} ${JSON.stringify(wm)}`
            const svg = key({ provider, usage, frame, ...style, ...wm })
            assert.equal(svg.match(/<svg\b/g).length, 1, `${label}: exactly one <svg>`)
            const root = svgTree(svg)
            assert.equal(root.name, 'svg', label)
            const names = []
            const parents = {}
            walk(root, (el) => { names.push(el.name); (parents[el.name] ??= new Set()).add(el.parent.name) })
            for (const name of names) assert.ok(ALLOWED.has(name), `${label}: <${name}> allowed`)
            assert.deepEqual([...(parents.svg ?? [])], ['#doc'], `${label}: no nested <svg>`)
            const defs = root.children.filter((c) => c.name === 'defs')
            assert.equal(names.filter((x) => x === 'defs').length, defs.length, `${label}: <defs> only directly under the root`)
            const ids = defs.flatMap((d) => d.children.map((g) => {
              assert.equal(g.name, 'linearGradient', label)
              return attr(g.attrs, 'id')
            }))
            assert.deepEqual(ids, provider === 'gemini' ? ['gem-0', 'gem-1', 'gem-2'] : [], `${label}: gradients`)
            if (provider !== 'gemini') assert.equal(defs.length, 0, `${label}: no empty <defs>`)
            const refs = [...svg.matchAll(/url\(#([^)]+)\)/g)].map((m) => m[1])
            for (const r of refs) assert.ok(ids.includes(r), `${label}: url(#${r}) resolves to a root <defs> gradient`)
            const paths = iconPathsOf(svg)
            assert.equal(paths.length, PATHS[provider], `${label}: icon path count`)
            for (const p of paths) assertQtSafePath(p.d, OFFICIAL[provider], label)
            n++
          }
        }
      }
    }
  }
  assert.equal(n, 3 * 4 * 2 * 7 * 2)
})

test('TC-UR14 render corrects a cached fresh or stale window at the reset boundary', async () => {
  const { key, w } = await renderer()
  for (const captured_at of [NOW - MIN, NOW - 45 * MIN]) {
    const usage = Object.freeze(w(85, { resets_at: NOW + MIN, captured_at }))
    const corrected = w(85, { resets_at: NOW + MIN, captured_at }, '5h', NOW + MIN)
    assert.equal(attr(arcOf(key({ usage, now: NOW + MIN - 1 })), 'data-pct'), '15')
    for (const mode of ['remaining', 'used']) {
      for (const now of [NOW + MIN, NOW + 2 * MIN]) {
        const options = { mode, now, trafficBg: true }
        assert.equal(key({ usage, ...options }), key({ usage: corrected, ...options }))
      }
    }
  }
})

test('TC-UR10 none: track only, icon and "5H --"', async () => {
  const { key, normalizeWindow } = await renderer()
  const svg = key({ usage: normalizeWindow(null, '5h', NOW) })
  assert.equal(arcOf(svg), null)
  assert.ok(trackOf(svg))
  assert.ok(hasIcon(svg, 'claude'))
  assert.equal(footOf(svg), '5H --')
})

test('TC-UR11 blink OFF frame: #0f172a background, 8 px border in the state colour, ring, icon and time kept', async () => {
  const { key, w } = await renderer()
  for (const [used, color] of [[37, '#22c55e'], [60, '#eab308'], [90, '#ef4444']]) {
    for (const opts of [{}, { bgStyle: 'e2' }, { trafficBg: true }]) {
      const svg = key({ usage: w(used), frame: 'off', ...opts })
      assert.equal(bgOf(svg), '#0f172a')
      assert.ok(new RegExp(`<rect [^>]*stroke="${color}"[^>]*stroke-width="8"`).test(svg), `${used}%: 8 px ${color} border`)
      assert.ok(arcOf(svg) && hasIcon(svg, 'claude') && footOf(svg) === footOf(key({ usage: w(used) })))
    }
  }
})

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a, b) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

test('TC-UR12 text contrast >= 4.5:1 for every provider, style, band and the OFF frame', async () => {
  const { key, w, normalizeWindow } = await renderer()
  const usages = [w(37), w(60), w(90), normalizeWindow(null, '5h', NOW), w(80, { resets_at: NOW - MIN })]
  for (const provider of ['claude', 'codex', 'gemini']) {
    for (const style of [{}, { bgStyle: 'e2' }, { trafficBg: true }, { bgStyle: 'e2', trafficBg: true }]) {
      for (const frame of ['steady', 'off']) {
        for (const usage of usages) {
          const svg = key({ provider, usage, frame, ...style })
          const fg = attr(/<text [^>]*>/.exec(svg)[0], 'fill')
          const c = contrast(fg, bgOf(svg))
          assert.ok(c >= 4.5, `${provider} ${JSON.stringify(style)} ${frame} ${usage.state}: ${c.toFixed(2)}`)
        }
      }
    }
  }
})

test('TC-UR13 same input -> same hash; sub-minute changes keep the hash', async () => {
  const { renderUsageKey, w } = await renderer()
  const opts = { provider: 'codex', window: '5h', mode: 'remaining', usage: w(20, { resets_at: NOW + 2 * HOUR + 30_000 }), now: NOW }
  assert.equal(renderUsageKey(opts).hash, renderUsageKey(opts).hash)
  assert.equal(renderUsageKey(opts).hash, renderUsageKey({ ...opts, now: NOW + 20_000 }).hash)
  assert.notEqual(renderUsageKey(opts).hash, renderUsageKey({ ...opts, frame: 'off' }).hash)
})

// ---------- UB: bands and settings (M3) ----------

test('TC-UB01 default bands 51/20/20 and 49/80/80, blink on', async () => {
  const { DEFAULT_BANDS, sanitizeBands } = await core('usage-bands.mjs')
  const want = { remSafe: 51, remDanger: 20, remBlinkAt: 20, usedSafe: 49, usedDanger: 80, usedBlinkAt: 80, blinkEnabled: true }
  assert.deepEqual({ ...DEFAULT_BANDS }, want)
  assert.deepEqual({ ...sanitizeBands({}) }, want)
  assert.deepEqual({ ...sanitizeBands(undefined) }, want)
})

test('TC-UB02 band boundaries: remaining r>=51 / 20..50 / <20, used u<=49 / 50..80 / >80, none', async () => {
  const { bandOf, DEFAULT_BANDS } = await core('usage-bands.mjs')
  const { w, normalizeWindow } = await windows()
  const rem = (left) => bandOf(w(100 - left), 'remaining', DEFAULT_BANDS)
  assert.deepEqual([100, 51, 50, 20, 19, 0].map(rem), ['safe', 'safe', 'warn', 'warn', 'danger', 'danger'])
  const used = (u) => bandOf(w(u), 'used', DEFAULT_BANDS)
  assert.deepEqual([0, 49, 50, 80, 81, 100].map(used), ['safe', 'safe', 'warn', 'warn', 'danger', 'danger'])
  assert.equal(bandOf(normalizeWindow(null, '5h', NOW), 'remaining', DEFAULT_BANDS), 'none')
  assert.equal(bandOf(null, 'used', DEFAULT_BANDS), 'none')
  assert.equal(bandOf(w(90, { resets_at: NOW - MIN }), 'remaining', DEFAULT_BANDS), 'safe', 'reset passed: corrected')
  assert.equal(bandOf(w(90, { resets_at: NOW - MIN }), 'used', DEFAULT_BANDS), 'safe')
})

test('TC-UB03 sanitizeBands: blank/NaN -> default, rounding, 1..99 clamp, swapped inversion (input untouched), S == D two colours', async () => {
  const { sanitizeBands, bandOf } = await core('usage-bands.mjs')
  const { w } = await windows()
  const s = (x) => ({ ...sanitizeBands(x) })
  assert.equal(s({ remSafe: '', remDanger: 'abc', remBlinkAt: NaN, usedSafe: null }).remSafe, 51)
  assert.equal(s({ remDanger: 'abc' }).remDanger, 20)
  assert.equal(s({ remBlinkAt: NaN }).remBlinkAt, 20)
  assert.equal(s({ usedSafe: null }).usedSafe, 49)
  assert.equal(s({ remSafe: 60.6 }).remSafe, 61)
  assert.equal(s({ remSafe: '45' }).remSafe, 45)
  assert.equal(s({ remSafe: 0, remDanger: 0 }).remDanger, 1)
  assert.equal(s({ remSafe: 150 }).remSafe, 99)
  assert.equal(s({ usedBlinkAt: -5 }).usedBlinkAt, 1)
  const input = { remSafe: 10, remDanger: 40, usedSafe: 90, usedDanger: 30 }
  const copy = JSON.parse(JSON.stringify(input))
  const out = s(input)
  assert.deepEqual([out.remSafe, out.remDanger, out.usedSafe, out.usedDanger], [40, 10, 30, 90])
  assert.deepEqual(input, copy, 'stored settings are not modified')
  const two = sanitizeBands({ remSafe: 30, remDanger: 30, usedSafe: 70, usedDanger: 70 })
  const remBands = new Set(Array.from({ length: 101 }, (_, left) => bandOf(w(100 - left), 'remaining', two)))
  assert.deepEqual([...remBands].sort(), ['danger', 'safe'])
  assert.equal(bandOf(w(70), 'remaining', two), 'safe')
  assert.equal(bandOf(w(71), 'remaining', two), 'danger')
  assert.deepEqual([...new Set(Array.from({ length: 101 }, (_, u) => bandOf(w(u), 'used', two)))].sort(), ['danger', 'safe'])
  assert.equal(s({ blinkEnabled: false }).blinkEnabled, false)
  assert.equal(s({ blinkEnabled: 'false' }).blinkEnabled, false)
  assert.equal(s({ blinkEnabled: 'true' }).blinkEnabled, true)
})

test('TC-UB04 blink threshold: remaining r <= remBlinkAt, used u >= usedBlinkAt', async () => {
  const { inBlinkZone, sanitizeBands } = await core('usage-bands.mjs')
  const { w, normalizeWindow } = await windows()
  const b = sanitizeBands({ remBlinkAt: 30, usedBlinkAt: 70 })
  assert.equal(inBlinkZone(w(70), 'remaining', b), true)
  assert.equal(inBlinkZone(w(69), 'remaining', b), false)
  assert.equal(inBlinkZone(w(70), 'used', b), true)
  assert.equal(inBlinkZone(w(69), 'used', b), false)
  assert.equal(inBlinkZone(normalizeWindow(null, '5h', NOW), 'used', b), false)
  assert.equal(inBlinkZone(w(99, { resets_at: NOW - MIN }), 'remaining', b), false, 'reset corrected is never in the zone')
})

test('TC-UB05 settings: chatgpt alias, defaults, booleans from strings; hash ignores the look but not the bands', async () => {
  const { sanitizeUsageSettings, settingsHash } = await core('usage-bands.mjs')
  const s = sanitizeUsageSettings
  assert.equal(s({ provider: 'chatgpt' }).provider, 'codex')
  assert.equal(s({ provider: 'ChatGPT' }).provider, 'codex')
  assert.equal(s({ provider: 'codex' }).provider, 'codex')
  assert.equal(s({ provider: 'gemini' }).provider, 'gemini')
  assert.equal(s({ provider: 'x' }).provider, 'claude')
  assert.equal(s({}).window, '5h')
  assert.equal(s({ window: '7d' }).window, '7d')
  assert.equal(s({}).mode, 'remaining')
  assert.equal(s({ mode: 'used' }).mode, 'used')
  assert.equal(s({}).bgStyle, 'e1')
  assert.equal(s({ bgStyle: 'e2' }).bgStyle, 'e2')
  assert.equal(s({ bgStyle: 'zz' }).bgStyle, 'e1')
  assert.equal(s({}).trafficBg, false)
  assert.equal(s({ trafficBg: 'true' }).trafficBg, true)
  assert.equal(s({ trafficBg: true }).trafficBg, true)
  assert.equal(s({ trafficBg: 'false' }).trafficBg, false)
  assert.equal(s({}).bands.remSafe, 51)
  const base = s({ provider: 'codex' })
  assert.equal(settingsHash(base), settingsHash(s({ provider: 'codex', bgStyle: 'e2', trafficBg: true })))
  for (const over of [{ remSafe: 60 }, { mode: 'used' }, { window: '7d' }, { provider: 'claude' }, { blinkEnabled: false }, { usedBlinkAt: 90 }]) {
    assert.notEqual(settingsHash(base), settingsHash(s({ provider: 'codex', ...over })), JSON.stringify(over))
  }
})

// ---------- UC: click refresh (M3) ----------

const okRaw = (used = 37) => ({ provider: 'claude', raws: { '5h': { used_pct: used, resets_at: NOW + 2 * HOUR, captured_at: NOW - MIN }, '7d': null } })

test('TC-UC01 key press (short or long) refreshes only its provider and never writes settings', () => {
  const src = code(fs.readFileSync(rel('streamdeck', 'src', 'plugin.ts'), 'utf8'))
  const up = methodBodies(src).find((b) => b.name === 'onKeyUp')
  assert.ok(up, 'onKeyUp present')
  assert.match(up.body, /clicks\.press\(/)
  assert.ok(!/setSettings|LONG_PRESS|downAt/.test(src), 'no long-press mode switch, no settings write')
})

test('TC-UC02 concurrent refreshes of one provider share a single read and a single cache update', async () => {
  const { createUsageRefresher } = await core('usage-sources.mjs')
  const { createUsageCache } = await core('usage-cache.mjs')
  const cache = createUsageCache()
  let applies = 0
  const apply = cache.apply.bind(cache)
  cache.apply = (...a) => { applies++; return apply(...a) }
  let reads = 0
  let release
  const ref = createUsageRefresher({ cache, now: () => NOW, timeoutMs: 1000, providers: { claude: () => { reads++; return new Promise((r) => (release = () => r(okRaw()))) } } })
  const a = ref.refresh('claude')
  const b = ref.refresh('claude')
  await new Promise((r) => setImmediate(r))
  release()
  const [ra, rb] = await Promise.all([a, b])
  assert.equal(reads, 1)
  assert.equal(applies, 1)
  assert.equal(ra, rb)
  assert.equal(ra.windows['5h'].state, 'ok')
  const c = ref.refresh('claude')
  await new Promise((r) => setImmediate(r))
  assert.equal(reads, 2, 'a new read once the first one settled')
  release()
  await c
})

test('TC-UC03 a hung provider times out with held values and never starts a second concurrent read', async () => {
  const { createUsageRefresher } = await core('usage-sources.mjs')
  const { createUsageCache } = await core('usage-cache.mjs')
  const cache = createUsageCache()
  let reads = 0
  let hang = false
  let release = () => {}
  const ref = createUsageRefresher({ cache, now: () => NOW, timeoutMs: 20, providers: { claude: () => { reads++; return hang ? new Promise((r) => (release = () => r(okRaw()))) : okRaw() } } })
  assert.equal((await ref.refresh('claude')).windows['5h'].state, 'ok')
  hang = true
  const r1 = await ref.refresh('claude')
  assert.equal(r1.error, 'timeout')
  assert.equal(r1.windows['5h'].held, true)
  assert.equal(r1.windows['5h'].state, 'ok')
  const r2 = await ref.refresh('claude')
  assert.equal(r2.error, 'timeout')
  assert.equal(reads, 2, 'the hung read is not duplicated')
  release()
})

test('TC-UC04 feedback: showOk for ok/stale/reset without error, showAlert for errors and none', async () => {
  const { clickFeedback } = await core('usage-alert.mjs')
  const { w, normalizeWindow } = await windows()
  const res = (win, error) => ({ provider: 'claude', ...(error ? { error } : {}), windows: { '5h': win, '7d': normalizeWindow(null, '7d', NOW) } })
  assert.equal(clickFeedback(res(w(37)), '5h'), true)
  assert.equal(clickFeedback(res(w(37, { captured_at: NOW - 45 * MIN })), '5h'), true)
  assert.equal(clickFeedback(res(w(37, { resets_at: NOW - MIN })), '5h'), true)
  assert.equal(clickFeedback(res(w(37)), '7d'), false, 'the selected window decides')
  assert.equal(clickFeedback(res({ ...w(37), held: true }, 'timeout'), '5h'), false)
  assert.equal(clickFeedback(res(normalizeWindow(null, '5h', NOW)), '5h'), false)
  assert.equal(clickFeedback(null, '5h'), false)
})

function clickRig() {
  let t = NOW
  const calls = []
  let blinking = false
  let result = { provider: 'codex', windows: { '5h': { state: 'ok' }, '7d': { state: 'none' } } }
  return {
    calls,
    advance: (ms) => (t += ms),
    blink: () => (blinking = true),
    setResult: (r) => (result = r),
    deps: {
      now: () => t,
      refresh: async (p) => { calls.push(`refresh:${p}`); return result },
      cancelBlink: () => { calls.push('cancel'); const was = blinking; blinking = false; return was },
      paintSteady: async () => calls.push('steady'),
      forceRepaint: async () => calls.push('repaint'),
      showOk: async () => calls.push('ok'),
      showAlert: async () => calls.push('alert')
    }
  }
}

test('TC-UC05 press while blinking: cancel -> steady frame -> refresh -> showOk/showAlert', async () => {
  const { createClickController } = await core('usage-alert.mjs')
  const rig = clickRig()
  const ctl = createClickController(rig.deps)
  rig.blink()
  await ctl.press('k1', { provider: 'codex', window: '5h' })
  assert.deepEqual(rig.calls, ['cancel', 'steady', 'refresh:codex', 'ok'])
  rig.calls.length = 0
  rig.advance(5000)
  await ctl.press('k1', { provider: 'codex', window: '7d' })
  assert.deepEqual(rig.calls, ['cancel', 'refresh:codex', 'alert'], 'not blinking: no steady frame; 7d none -> alert')
})

test('TC-UC06 presses within 1 s only force a re-render', async () => {
  const { createClickController } = await core('usage-alert.mjs')
  const rig = clickRig()
  const ctl = createClickController(rig.deps)
  await ctl.press('k1', { provider: 'gemini', window: '5h' })
  rig.calls.length = 0
  rig.advance(400)
  await ctl.press('k1', { provider: 'gemini', window: '5h' })
  assert.deepEqual(rig.calls, ['cancel', 'repaint'])
  rig.calls.length = 0
  rig.advance(1200)
  await ctl.press('k1', { provider: 'gemini', window: '5h' })
  assert.deepEqual(rig.calls, ['cancel', 'refresh:gemini', 'ok'])
  rig.calls.length = 0
  await ctl.press('k2', { provider: 'claude', window: '5h' })
  assert.deepEqual(rig.calls, ['cancel', 'refresh:claude', 'ok'], 'per key')
})

test('TC-UC07 refresh observations cannot restart the clicked key before feedback', async () => {
  const { createClickController, createBlinkScheduler } = await core('usage-alert.mjs')
  for (const ok of [true, false]) {
    const calls = []
    const blinker = createBlinkScheduler({ now: () => NOW, setTimeout: () => 0, clearTimeout() {}, onTick() {} })
    const ctl = createClickController({
      cancelBlink: (id) => { calls.push('cancel'); return blinker.cancel(id) },
      paintSteady: async (id) => { assert.equal(blinker.frame(id), null); calls.push('steady') },
      refresh: async () => {
        calls.push('refresh')
        for (const id of ['clicked', 'other']) {
          if (!ctl.isFeedbackPending?.(id)) blinker.start(id)
        }
        return { windows: { '5h': { state: ok ? 'ok' : 'none' } } }
      },
      forceRepaint: async () => assert.fail('first click'),
      showOk: async () => { calls.push('ok'); assert.equal(blinker.frame('clicked'), null) },
      showAlert: async () => { calls.push('alert'); assert.equal(blinker.frame('clicked'), null) }
    })
    blinker.start('clicked')
    await ctl.press('clicked', { provider: 'codex', window: '5h' })
    assert.deepEqual(calls, ['cancel', 'steady', 'refresh', ok ? 'ok' : 'alert'])
    assert.equal(blinker.frame('other'), 'off')
    assert.equal(ctl.isFeedbackPending('clicked'), false)
    blinker.dispose()
  }
  const plugin = fs.readFileSync(rel('streamdeck', 'src', 'plugin.ts'), 'utf8')
  assert.match(plugin, /if \(fire && !clicks\.isFeedbackPending\(id\)\) blinker\.start\(id\)/)
})

// ---------- UA: blink state machine and scheduler (M4) ----------

async function alertRig(bandsOver = {}) {
  const { createUsageAlert } = await core('usage-alert.mjs')
  const { sanitizeBands } = await core('usage-bands.mjs')
  const { w, normalizeWindow } = await windows()
  const A = createUsageAlert()
  const bands = sanitizeBands(bandsOver)
  const obs = (id, view, over = {}) => A.observe(id, { view, mode: 'remaining', bands, cfgHash: 'h', accountGen: null, now: NOW, ...over })
  return { A, obs, w, normalizeWindow, bands }
}

test('TC-UA01 the first observation never blinks (load, restart, willAppear)', async () => {
  const { A, obs, w } = await alertRig()
  assert.equal(obs('k', w(90)), false)
  A.forget('k')
  assert.equal(obs('k', w(95)), false, 'after forget (willDisappear/willAppear) a value is a new baseline')
})

test('TC-UA02 band worsening blinks once per {resetsAt, band}; improvement and repeats do not', async () => {
  const { obs, w } = await alertRig()
  assert.deepEqual([obs('a', w(40)), obs('a', w(55)), obs('a', w(56)), obs('a', w(85)), obs('a', w(90))], [false, true, false, true, false])
  assert.deepEqual([obs('b', w(10)), obs('b', w(85))], [false, true], 'green -> red')
  assert.deepEqual([obs('c', w(40)), obs('c', w(55)), obs('c', w(45)), obs('c', w(55))], [false, true, false, false], 'yellow again in the same period')
  assert.deepEqual([obs('d', w(40)), obs('d', w(55), { mode: 'used' })], [false, false], 'mode is part of the configuration')
})

test('TC-UA03 the user blink threshold fires once when first entered; a baseline already inside does not', async () => {
  const { obs, w } = await alertRig({ remBlinkAt: 30 })
  assert.deepEqual([obs('a', w(60)), obs('a', w(65)), obs('a', w(71)), obs('a', w(72))], [false, false, true, false])
  assert.deepEqual([obs('b', w(75)), obs('b', w(76))], [false, false])
})

test('TC-UA04 reset complete: a later resetsAt with raw used exactly 0 blinks; 0.4 % (shown 0 %) does not', async () => {
  const { obs, w } = await alertRig()
  const A1 = NOW + 2 * HOUR
  const B = A1 + 5 * HOUR
  const later = { now: A1 + MIN }
  const next = (used) => w(used, { resets_at: B, captured_at: A1 }, '5h', A1 + MIN)
  assert.equal(next(0).state, 'ok')
  assert.deepEqual([obs('a', w(40, { resets_at: A1 })), obs('a', next(0), later)], [false, true])
  const tiny = next(0.4)
  assert.equal(tiny.used_pct, 0, 'displayed as 0 %')
  assert.deepEqual([obs('b', w(40, { resets_at: A1 })), obs('b', tiny, later)], [false, false])
})

test('TC-UA05 reset_corrected blinks once; a late real 0 % for the new period is the same event', async () => {
  const { obs, w, normalizeWindow } = await alertRig()
  const A1 = NOW + HOUR
  const raw = { used_pct: 40, resets_at: A1, captured_at: NOW - MIN }
  assert.equal(obs('a', normalizeWindow(raw, '5h', NOW)), false)
  const corrected = normalizeWindow(raw, '5h', A1 + MIN)
  assert.equal(corrected.state, 'reset')
  assert.equal(obs('a', corrected, { now: A1 + MIN }), true)
  assert.equal(obs('a', corrected, { now: A1 + 2 * MIN }), false)
  const fresh = normalizeWindow({ used_pct: 0, resets_at: A1 + 5 * HOUR, captured_at: A1 + 3 * MIN }, '5h', A1 + 4 * MIN)
  assert.equal(obs('a', fresh, { now: A1 + 4 * MIN }), false, 'consumed')
  const fresh100 = normalizeWindow({ used_pct: 0, resets_at: A1 + 5 * HOUR, captured_at: A1 + 3 * MIN }, '5h', A1 + 4 * MIN)
  assert.equal(obs('a', fresh100, { mode: 'remaining', now: A1 + 5 * MIN }), false)
})

test('TC-UA06 no reset blink when the previous value was already reset or 0 %', async () => {
  const { obs, w } = await alertRig()
  const A1 = NOW + 2 * HOUR
  const next = w(0, { resets_at: A1 + 5 * HOUR, captured_at: A1 }, '5h', A1 + MIN)
  assert.equal(next.state, 'ok')
  assert.deepEqual([obs('a', w(0, { resets_at: A1 })), obs('a', next, { now: A1 + MIN })], [false, false])
})

test('TC-UA07 an account generation change re-baselines without blinking', async () => {
  const { obs, w } = await alertRig()
  assert.deepEqual([obs('a', w(40), { accountGen: 'g1' }), obs('a', w(85), { accountGen: 'g2' }), obs('a', w(90), { accountGen: 'g2' })], [false, false, false])
})

test('TC-UA08 a settings hash change re-baselines without blinking', async () => {
  const { obs, w } = await alertRig()
  assert.deepEqual([obs('a', w(40), { cfgHash: 'h1' }), obs('a', w(85), { cfgHash: 'h2' })], [false, false])
})

test('TC-UA09 none and null drop the baseline; stale and held leave it alone', async () => {
  const { obs, w, normalizeWindow } = await alertRig()
  assert.deepEqual([obs('a', w(40)), obs('a', normalizeWindow(null, '5h', NOW)), obs('a', w(85))], [false, false, false])
  assert.deepEqual([obs('b', w(40)), obs('b', null), obs('b', w(85))], [false, false, false])
  assert.deepEqual([obs('c', w(40)), obs('c', w(85, { captured_at: NOW - 45 * MIN }))], [false, false], 'stale')
  assert.deepEqual([obs('d', w(40)), obs('d', { ...w(85), held: true })], [false, false], 'held')
  const A1 = NOW + HOUR
  const raw = { used_pct: 40, resets_at: A1, captured_at: NOW - 45 * MIN }
  assert.deepEqual([obs('e', normalizeWindow(raw, '5h', NOW)), obs('e', normalizeWindow(raw, '5h', A1 + MIN), { now: A1 + MIN })], [false, false], 'a stale first reading cannot establish a baseline for a later reset')
})

test('TC-UA10 wake from sleep re-baselines every key', async () => {
  const { A, obs, w } = await alertRig()
  obs('a', w(40))
  obs('b', w(40))
  A.rebaselineAll()
  assert.deepEqual([obs('a', w(85)), obs('b', w(85))], [false, false])
})

test('TC-UA14 stale, held and out-of-range usage do not blink or replace the fresh baseline', async () => {
  const { A, obs, w } = await alertRig()
  const newer = NOW + 5 * HOUR
  const cases = [
    { ...w(85), state: 'stale' },
    { ...w(85), held: true },
    { ...w(0, { resets_at: newer }), state: 'stale' },
    { ...w(0, { resets_at: newer }), held: true },
    { ...w(40), state: 'reset', held: true },
    ...[-1, 101, NaN, Infinity].map((used_pct) => ({ ...w(40), used_pct })),
    w(-1, { resets_at: newer }),
    w(101)
  ]
  for (const view of cases) {
    A.rebaselineAll()
    assert.equal(obs('k', view), false)
    assert.equal(A.size(), 0, 'an unusable first observation cannot create a baseline')
    assert.equal(obs('k', w(40)), false)
    assert.equal(obs('k', view), false, 'an unusable observation cannot raise an alert')
    assert.equal(obs('k', w(85)), true, 'the next fresh value compares against the last fresh baseline')
  }
})

test('TC-UA11 blinkEnabled = false never blinks', async () => {
  const { obs, w } = await alertRig({ blinkEnabled: false })
  const A1 = NOW + 2 * HOUR
  assert.deepEqual([obs('a', w(40, { resets_at: A1 })), obs('a', w(85, { resets_at: A1 })), obs('a', w(0, { resets_at: A1 + 5 * HOUR, captured_at: A1 }, '5h', A1 + MIN), { now: A1 + MIN })], [false, false, false])
})

test('TC-UA12 scheduler: off,on x3 at 400 ms, then stops; one timer for all blinking keys; cancel cleans up', async () => {
  const { createBlinkScheduler, BLINK_HALF_MS, BLINK_FRAMES } = await core('usage-alert.mjs')
  assert.equal(BLINK_HALF_MS, 400)
  assert.equal(BLINK_FRAMES, 6)
  let t = 0
  let seq = 0
  const timers = new Map()
  const ticks = []
  const s = createBlinkScheduler({
    now: () => t,
    setTimeout: (fn, ms) => { timers.set(++seq, { fn, at: t + ms }); return seq },
    clearTimeout: (id) => timers.delete(id),
    onTick: (ids) => ticks.push([...ids])
  })
  const advance = (ms) => {
    const end = t + ms
    for (;;) {
      const due = [...timers.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
      if (!due) break
      timers.delete(due[0])
      t = due[1].at
      due[1].fn()
    }
    t = end
  }
  assert.equal(timers.size, 0, 'no timer without blinking keys')
  s.start('a')
  const frames = []
  for (let i = 0; i < 6; i++) {
    frames.push(s.frame('a'))
    advance(400)
  }
  assert.deepEqual(frames, ['off', 'on', 'off', 'on', 'off', 'on'])
  assert.equal(s.frame('a'), null)
  assert.equal(s.isBlinking('a'), false)
  assert.equal(timers.size, 0, 'timer stopped after 2.4 s')
  assert.ok(ticks.some((ids) => ids.includes('a')), 'the finished key is repainted steady')
  s.start('a')
  advance(100)
  s.start('b')
  assert.equal(timers.size, 1, 'a single 400 ms tick for every blinking key')
  assert.equal(s.cancel('a'), true)
  assert.equal(s.cancel('a'), false)
  assert.equal(timers.size, 1)
  assert.equal(s.cancel('b'), true)
  assert.equal(timers.size, 0)
  s.start('c')
  s.dispose()
  assert.equal(timers.size, 0)
})

test('TC-UA13 the cache hands the account generation on as a symbol that never serializes', async () => {
  const { createUsageCache, ACCOUNT_GENERATION } = await core('usage-cache.mjs')
  const cache = createUsageCache()
  const r = cache.apply('codex', { ...okRaw(), provider: 'codex', [ACCOUNT_GENERATION]: 'gen-secret' }, NOW)
  assert.equal(r[ACCOUNT_GENERATION], 'gen-secret')
  assert.ok(!JSON.stringify(r).includes('gen-secret'))
  assert.ok(!Object.keys(r).some((k) => String(r[k]).includes('gen-secret')))
  assert.equal(cache.apply('claude', okRaw(), NOW)[ACCOUNT_GENERATION], undefined)
})

// ---------- UP: PI, docs, packaging, samples (M5) ----------

const piHtml = () => fs.readFileSync(path.join(PLUGIN, 'ui', 'usage.html'), 'utf8')
const piJs = () => fs.readFileSync(path.join(PLUGIN, 'ui', 'usage.js'), 'utf8')

test('TC-UP01 PI markup: English brand names (codex value kept), E1/E2, traffic Off/On, bands, sources, local script only', () => {
  const body = piHtml().replace(/<!--[\s\S]*?-->/g, '')
  const select = (setting) => {
    const m = new RegExp(`<sdpi-select\\b[^>]*setting="${setting}"[^>]*>([\\s\\S]*?)</sdpi-select>`).exec(body)
    assert.ok(m, `${setting} select`)
    return [...m[1].matchAll(/<option value="([^"]*)">([^<]*)<\/option>/g)].map((o) => [o[1], o[2]])
  }
  assert.deepEqual(select('provider'), [['claude', 'Claude'], ['codex', 'ChatGPT'], ['gemini', 'Gemini']])
  assert.deepEqual(select('bgStyle'), [['e1', 'Dark Brand (E1)'], ['e2', 'Vivid Brand (E2)']])
  assert.deepEqual(select('trafficBg'), [['false', 'Off'], ['true', 'On']])
  assert.deepEqual(select('window').map((o) => o[0]), ['5h', '7d'])
  assert.deepEqual(select('mode').map((o) => o[0]), ['remaining', 'used'])
  assert.deepEqual(select('blinkEnabled').map((o) => o[0]), ['true', 'false'])
  for (const id of ['remSafe', 'remDanger', 'remBlinkAt', 'usedSafe', 'usedDanger', 'usedBlinkAt']) {
    assert.match(body, new RegExp(`<input [^>]*id="${id}"[^>]*type="number"[^>]*min="1"[^>]*max="99"`), id)
    assert.ok(!new RegExp(`setting="${id}"`).test(body), `${id} is not auto-saved per keystroke by sdpi`)
  }
  assert.match(body, /id="applyBands"/)
  assert.match(body, /id="bandPreview"/)
  for (const s of ['Codex', 'local.agy-usage', 'statusLine', 'local files']) assert.ok(body.includes(s), `help mentions ${s}`)
  const scripts = [...body.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)]
  assert.deepEqual(scripts.map((s) => /src="([^"]+)"/.exec(s[1])?.[1]), ['sdpi-components.js', 'usage.js'])
  assert.ok(scripts.every((s) => s[2].trim() === ''), 'no inline code')
  assert.ok(!/\son[a-z]+\s*=/i.test(body), 'no inline handlers')
  assert.ok(!/https?:\/\/|url\(\s*['"]?\/\/|@import/i.test(body), 'no remote reference')
})

test('TC-UP02 PI bands: saved atomically on change/blur/Apply via a signature field; input only previews; same rules as core', async () => {
  const src = code(piJs())
  assert.match(src, /useSettings\(\s*name\s*,\s*[^,]+,\s*0\s*,\s*false\s*\)/, 'band fields bound without saving')
  assert.match(src, /useSettings\(\s*'bandsSig'\s*,\s*[^,]+,\s*0\s*,\s*true\s*\)/, 'one save through the signature field')
  assert.match(src, /addEventListener\('input', preview\)/)
  assert.match(src, /addEventListener\('change', commit\)/)
  assert.match(src, /addEventListener\('blur', commit\)/)
  assert.match(src, /applyBands[\s\S]*addEventListener\('click', commit\)/)
  assert.ok(!/addEventListener\('input', commit\)/.test(src))
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\b|new Function|fetch\(|XMLHttpRequest|WebSocket|import\(/.test(src))
  const ctx = { window: {} }
  vm.runInNewContext(piJs(), ctx)
  const pi = ctx.window.AIUsageDeckPI
  assert.ok(pi && typeof pi.sanitizeBands === 'function', 'PI exposes its sanitizer')
  const { sanitizeBands } = await core('usage-bands.mjs')
  const inputs = [{}, { remSafe: '', remDanger: 'x' }, { remSafe: 60.6, remDanger: 70 }, { usedSafe: 95, usedDanger: 10, usedBlinkAt: 150 }, { remSafe: 30, remDanger: 30 }, { remBlinkAt: -3, usedBlinkAt: '85' }, { blinkEnabled: 'false' }]
  for (const i of inputs) assert.deepEqual(JSON.parse(JSON.stringify(pi.sanitizeBands(i))), { ...sanitizeBands(i) }, JSON.stringify(i))
})

test('TC-UP03 PI and integration scripts: no network, process, dynamic code (vendored file is pinned by hash)', () => {
  const BANNED = [/\bfetch\s*\(/, /\bWebSocket\b/, /\bXMLHttpRequest\b/, /\bEventSource\b/, /\bsendBeacon\b/, /['"](node:)?(http|https|http2|net|tls|dgram|dns|child_process|worker_threads|cluster|vm|inspector)['"]/, /\beval\s*\(/, /\bnew\s+Function\b/, /\bimport\s*\(/]
  const files = fs.readdirSync(path.join(PLUGIN, 'ui')).filter((n) => n.endsWith('.js') && n !== 'sdpi-components.js').map((n) => path.join(PLUGIN, 'ui', n))
  files.push(rel('integrations', 'claude-statusline', 'ai-status-deck-statusline.mjs'))
  assert.ok(files.length >= 2)
  for (const f of files) {
    const t = code(fs.readFileSync(f, 'utf8'))
    for (const re of BANNED) assert.ok(!re.test(t), `${path.relative(ROOT, f)} matches ${re}`)
  }
})

const doc = (...p) => fs.readFileSync(rel(...p), 'utf8')

test('TC-UP04 docs: single .streamDeckPlugin, no Orca bridge install, Claude statusLine new vs existing patch, not-affiliated notice', () => {
  const setup = doc('docs', 'PHASE1_SETUP.md')
  const steps = [...setup.matchAll(/^## (\d)\. (.+)$/gm)].map((m) => m[2])
  assert.deepEqual(steps.length, 2)
  assert.match(steps[0], /Stream Deck 플러그인/)
  assert.match(steps[1], /Claude/)
  for (const [name, t] of [['README.md', doc('README.md')], ['PHASE1_SETUP.md', setup], ['PLAN.md', doc('docs', 'PLAN.md')]]) {
    assert.ok(!/orca plugin install|bridge\/|브리지 설치/.test(t), `${name}: no bridge install`)
    assert.match(t, /\.streamDeckPlugin/, `${name}: single package`)
    assert.match(t, /statusLine/, `${name}: Claude statusLine`)
    assert.match(t, /not affiliated|비제휴/i, `${name}: brand notice`)
  }
  assert.match(setup, /claude-statusline\.mjs/, 'bundled statusLine script')
  assert.match(setup, /## 고급 B\. [^\n]*기존 statusLine/, 'existing statusLine patch is advanced')
  assert.match(doc('README.md'), /AI Usage Deck/)
})

function powershellBlocks() {
  const md = doc('docs', 'PHASE1_SETUP.md').replace(/\r\n/g, '\n')
  return [...md.matchAll(/^([ \t]*)```powershell\n([\s\S]*?)^\1```/gm)].map((m) => m[2].split('\n').map((l) => (l.startsWith(m[1]) ? l.slice(m[1].length) : l)).join('\n'))
}

test('TC-X12 every PowerShell block in PHASE1_SETUP.md parses without errors (Parser.ParseInput)', { skip: !win }, () => {
  const blocks = powershellBlocks()
  assert.ok(blocks.length >= 4, `found ${blocks.length} blocks`)
  const dir = tempDir('ps-parse-')
  try {
    const input = path.join(dir, 'blocks.json')
    fs.writeFileSync(input, JSON.stringify(blocks))
    const script = `$b = [IO.File]::ReadAllText('${input.replace(/'/g, "''")}') | ConvertFrom-Json; $out = @(); $i = 0; foreach ($s in $b) { $t = $null; $e = $null; [void][System.Management.Automation.Language.Parser]::ParseInput([string]$s, [ref]$t, [ref]$e); foreach ($x in $e) { $out += ('block ' + $i + ' line ' + $x.Extent.StartLineNumber + ': ' + $x.ErrorId) }; $i++ }; 'ERRORS ' + $out.Count; $out`
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /^ERRORS 0\s*$/m, r.stdout)
  } finally {
    rmrf(dir)
  }
})

test('TC-X13 every external command in PHASE1_SETUP.md checks $LASTEXITCODE; no work-tree overwrite; no unquoted placeholder', () => {
  let commands = 0
  for (const block of powershellBlocks()) {
    for (const raw of block.split('\n')) {
      const line = raw.trim()
      if (!/^(\$\w+\s*=\s*)?(&|npm(\.cmd)?\s|streamdeck\s|node\s)/.test(line)) continue
      commands++
      assert.match(line, /\$LASTEXITCODE -ne \d+\) \{ (Pop-Location; )?throw/, `no exit-code guard: ${line}`)
    }
  }
  assert.ok(commands >= 6, `checked ${commands} commands`)
  assert.ok(!/git checkout|orca\s/.test(powershellBlocks().join('\n')))
  assert.ok(!/<[^>\n]*>/.test(powershellBlocks().join('\n').replace(/'[^'\n]*'/g, "''")), 'no unquoted <placeholder>')
})

test('TC-UP05 bundled statusLine: one line out, only the two windows mirrored to the default deck, never fails', { skip: !win }, () => {
  const script = rel('integrations', 'claude-statusline', 'ai-status-deck-statusline.mjs')
  assert.ok(fs.existsSync(script), 'statusLine entry script')
  const cfg = fs.readFileSync(rel('streamdeck', 'rollup.config.mjs'), 'utf8')
  assert.ok(cfg.includes('ai-status-deck-statusline.mjs') && cfg.includes('bin/claude-statusline.mjs'), 'bundled into the plugin')
  const dir = tempDir('statusline-')
  try {
    const deck = path.join(dir, 'AIStatusDeck')
    fs.mkdirSync(deck)
    const base = { ...process.env, LOCALAPPDATA: dir }
    delete base.AI_STATUS_DECK_LOCAL_ROOTS
    const now = Math.floor(Date.now() / 1000)
    const payload = JSON.stringify({ session_id: 'secret-session', cwd: dir, model: { display_name: 'Opus' }, rate_limits: { five_hour: { used_percentage: 37, resets_at: now + 3600 }, seven_day: { used_percentage: 12, resets_at: now + 86400 } } })
    const run = (input, env = base) => spawnSync(process.execPath, [script], { input, env, encoding: 'utf8', windowsHide: true, timeout: 10_000 })
    const r = run(payload)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stderr, '')
    const lines = r.stdout.trim().split(/\r?\n/)
    assert.equal(lines.length, 1)
    assert.match(lines[0], /^Claude .*5H 63% .*7D 88%/)
    assert.ok(!lines[0].includes(dir) && !lines[0].includes('secret-session'))
    const snap = JSON.parse(fs.readFileSync(path.join(deck, 'claude-usage.json'), 'utf8'))
    assert.deepEqual(Object.keys(snap.windows).sort(), ['5h', '7d'])
    assert.ok(!JSON.stringify(snap).includes('secret-session') && !JSON.stringify(snap).includes('Opus'))
    for (const bad of ['', 'not json', '{"rate_limits":"x"}']) {
      const b = run(bad)
      assert.equal(b.status, 0, `input ${JSON.stringify(bad)}`)
      assert.match(b.stdout.trim(), /^Claude/)
    }
    fs.rmSync(path.join(deck, 'claude-usage.json'))
    const custom = run(payload, { ...base, AI_STATUS_DECK_LOCAL_ROOTS: JSON.stringify({ schema: 1, deck: path.join(dir, 'other') }) })
    assert.equal(custom.status, 0)
    assert.ok(!fs.existsSync(path.join(deck, 'claude-usage.json')), 'a non-default explicit deck is not written')
    const missing = run(payload, { ...base, LOCALAPPDATA: path.join(dir, 'nowhere') })
    assert.equal(missing.status, 0)
    assert.ok(!fs.existsSync(path.join(dir, 'nowhere')), 'never creates folders')
  } finally {
    rmrf(dir)
  }
})

test('TC-UP06 samples: E1/E2/E3/OFF/stale/none/reset SVGs equal the renderer output; PNG background matches its SVG', async () => {
  const { buildSamples } = await load('tools/gen-samples.mjs')
  const samples = buildSamples()
  for (const n of ['usage-e1-claude-safe', 'usage-e2-codex-warn', 'usage-e3-gemini-danger', 'usage-blink-off', 'usage-stale', 'usage-none', 'usage-reset']) assert.ok(samples[n], n)
  const dir = rel('streamdeck', 'samples')
  for (const [n, img] of Object.entries(samples)) assert.equal(fs.readFileSync(path.join(dir, `${n}.svg`), 'utf8'), img.svg, `${n}.svg is current`)
  const svgs = fs.readdirSync(dir).filter((n) => n.endsWith('.svg')).map((n) => n.slice(0, -4)).sort()
  assert.deepEqual(svgs, Object.keys(samples).sort(), 'no leftover samples')
  if (!win) return
  const png = path.join(dir, 'usage-e1-claude-safe.png')
  const scriptText = ['Add-Type -AssemblyName System.Drawing', '$bmp = [System.Drawing.Bitmap]::new($env:AI_USAGE_DECK_TEST_PNG)', 'try { $bmp.GetPixel(10, 72).ToArgb().ToString("X8") } finally { $bmp.Dispose() }'].join('\n')
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', scriptText], { env: { ...process.env, AI_USAGE_DECK_TEST_PNG: png }, encoding: 'utf8', windowsHide: true })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout.trim(), 'FF' + E1_BG.claude.slice(1).toUpperCase())
})
