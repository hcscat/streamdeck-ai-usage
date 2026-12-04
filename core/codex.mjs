// Codex usage from local session logs (<CODEX_HOME>/sessions/YYYY/MM/DD/rollout-*.jsonl).
// No `codex app-server`, no network. Each `event_msg` / `token_count` line carries
// `rate_limits.{primary,secondary}.{used_percent, window_minutes, resets_at}`; windows are mapped
// by `window_minutes` (300 -> 5h, 10080 -> 7d), never by primary/secondary position.
// Whitelist only: credits, balance, plan_type and everything else in the line are dropped.
//
// All file-system work is asynchronous (fs.promises): the Stream Deck plugin's event loop keeps
// running while folders are listed and tails are scanned.
//
// Selection rules
//   - Each window is chosen on its own: the newest *selectable* event for 5h and the newest for 7d,
//     across all scanned files, compared by the event's own timestamp (never by file mtime).
//     Selectable = numeric usage, capture time not in the future (+5 min skew), reset after 2020 and
//     no further ahead than the window allows (5h: +6 h, 7d: +8 days, from both now and the capture
//     time). A partial event, a future-dated event or an implausible reset cannot hide the other window.
//   - One account only: every rollout starts with a `session_meta` line naming
//     `payload.creator_account_id`. The reader pins the account of the newest rollout that names one
//     (or `accountPin`), skips rollouts of other accounts and rollouts that name none. Nothing
//     verifiable -> no value. The account id never leaves this module; the result carries only a
//     private hash under the ACCOUNT_GENERATION symbol (not serialized) so caches can drop values
//     of a previous account.
//   - One profile only: CODEX_HOME (or %USERPROFILE%\.codex) is the trusted root; every component
//     from the drive root down, day folders included, must be a real folder (no junction/symlink).
//
// Bounded work per refresh: exactly `days` local-date folders, at most `maxDirEntries` names read per
// folder, `maxCandidates` files stat-ed, `deadlineMs` for the listing, `maxFiles` files read,
// `maxBytesPerFile` tail bytes per file and `budgetBytes` in total. Lines over 64 KiB (UTF-8 bytes)
// are never parsed, and once a line is known to be too long it stays discarded back to its starting
// newline even across chunk boundaries. A last line without its newline (writer still appending) is
// held back. Unchanged files are served from `cache`.
import fs from 'node:fs'
import path from 'node:path'
import { approvedLocalRoot, checkTrustedPathAsync, openVerifiedAsync, isLocalAbsolutePath, isPinnedVolumePath } from './atomic-file.mjs'
import { normalizeWindows, toEpochMs, clampPct, MIN_VALID_EPOCH_MS, CLOCK_SKEW_MS, WINDOWS } from './usage.mjs'
import { ACCOUNT_GENERATION } from './usage-cache.mjs'

const WINDOW_BY_MINUTES = Object.freeze({ 300: '5h', 10080: '7d' })
const KEYS = ['5h', '7d']
export const MAX_LINE_BYTES = 64 * 1024
const META_MAX_BYTES = 64 * 1024
const ROLLOUT_RE = /^rollout-[A-Za-z0-9._-]{1,200}\.jsonl$/
const TOKEN_COUNT = Buffer.from('"token_count"')
const DAY = 86_400_000
const CACHE_MAX = 64

export function defaultCodexLocation(env = process.env) {
  const root = approvedLocalRoot('codex', env)
  return { root, sessions: root ? path.join(root, 'sessions') : null }
}

/** Whitelisted rate limits from one JSONL line, or null when the line is not a usable token_count. */
export function extractRateLimitsFromLine(line) {
  if (typeof line !== 'string' || Buffer.byteLength(line, 'utf8') > MAX_LINE_BYTES) return null
  if (!line.includes('"token_count"') || !line.includes('"rate_limits"')) return null
  let obj
  try {
    obj = JSON.parse(line)
  } catch {
    return null
  }
  if (obj?.type !== 'event_msg' || obj.payload?.type !== 'token_count') return null
  const rl = obj.payload.rate_limits
  if (!rl || typeof rl !== 'object') return null
  if (rl.limit_id != null && rl.limit_id !== 'codex') return null
  const capturedAt = toEpochMs(obj.timestamp)
  if (capturedAt === null) return null
  const windows = {}
  for (const slot of ['primary', 'secondary']) {
    const w = rl[slot]
    const key = w && WINDOW_BY_MINUTES[w.window_minutes]
    if (!key || windows[key]) continue
    const used = clampPct(w.used_percent) === null ? null : Number(w.used_percent)
    windows[key] = { used_pct: used, resets_at: toEpochMs(w.resets_at), captured_at: capturedAt }
  }
  if (!windows['5h'] && !windows['7d']) return null
  return { captured_at: capturedAt, windows }
}

/** A window value worth selecting (see the header); `key` picks the window's reset horizon. */
function selectable(w, key, now) {
  const horizon = WINDOWS[key]?.horizonMs
  return (
    Boolean(w) &&
    horizon !== undefined &&
    typeof w.used_pct === 'number' &&
    Number.isFinite(w.used_pct) &&
    typeof w.captured_at === 'number' &&
    w.captured_at >= MIN_VALID_EPOCH_MS &&
    w.captured_at <= now + CLOCK_SKEW_MS &&
    typeof w.resets_at === 'number' &&
    w.resets_at >= MIN_VALID_EPOCH_MS &&
    w.resets_at <= now + horizon &&
    w.resets_at <= w.captured_at + horizon
  )
}

/** Backward scan of an open FileHandle: newest selectable event per window. */
async function scanTail(handle, size, { chunkBytes, maxBytes, now }) {
  const found = { '5h': null, '7d': null }
  let bytesRead = 0
  let pendingTail = false
  let end = size
  let tail = [] // pieces (file order) of the line that continues past `end`
  let tailLen = 0
  let tailSkip = true // the bytes after the file's last newline are an unfinished line
  let atEof = true
  const done = () => found['5h'] !== null && found['7d'] !== null
  const consider = (buf) => {
    if (buf.length === 0 || buf.length > MAX_LINE_BYTES || buf.indexOf(TOKEN_COUNT) === -1) return
    const hit = extractRateLimitsFromLine(buf.toString('utf8').replace(/\r$/, ''))
    if (!hit) return
    for (const k of KEYS) if (found[k] === null && selectable(hit.windows[k], k, now)) found[k] = hit.windows[k]
  }
  while (end > 0 && bytesRead < maxBytes && !done()) {
    const len = Math.min(chunkBytes, end, maxBytes - bytesRead)
    const start = end - len
    const buf = Buffer.alloc(len)
    let got = 0
    while (got < len) {
      const { bytesRead: n } = await handle.read(buf, got, len - got, start + got)
      if (!n) break
      got += n
    }
    bytesRead += got
    if (got < len) break // file shrank underneath us: stop with what we have
    const last = buf.lastIndexOf(10)
    if (last === -1) {
      if (atEof && buf.length) pendingTail = true
      if (!tailSkip) {
        tail.unshift(buf)
        tailLen += buf.length
        if (tailLen > MAX_LINE_BYTES) {
          tailSkip = true
          tail = []
          tailLen = 0
        }
      }
      if (start === 0 && !tailSkip) consider(Buffer.concat(tail))
    } else {
      const lastSeg = buf.subarray(last + 1)
      if (atEof && lastSeg.length) pendingTail = true
      if (!tailSkip && lastSeg.length + tailLen <= MAX_LINE_BYTES) consider(Buffer.concat([lastSeg, ...tail]))
      const first = buf.indexOf(10)
      if (first < last) {
        const mid = buf.subarray(first + 1, last)
        let e = mid.length
        for (let i = mid.length - 1; i >= -1 && !done(); i--) {
          if (i === -1 || mid[i] === 10) {
            consider(mid.subarray(i + 1, e))
            e = i
          }
        }
      }
      const head = buf.subarray(0, first)
      tailSkip = head.length > MAX_LINE_BYTES
      tail = tailSkip ? [] : [head]
      tailLen = tailSkip ? 0 : head.length
      if (start === 0 && !tailSkip && !done()) consider(head)
    }
    atEof = false
    end = start
  }
  return { windows: found, bytesRead, pendingTail }
}

/**
 * Reads `file` backwards and resolves the newest selectable value per window.
 * @param {{root?: string, chunkBytes?: number, maxBytes?: number, now?: number, fs?: typeof fs}} [opts]
 */
export async function readCodexTail(file, opts = {}) {
  const fsImpl = opts.fs ?? fs
  const h = await openVerifiedAsync(file, opts.root ?? path.dirname(file), { fs: fsImpl })
  if (!h.ok) return { windows: { '5h': null, '7d': null }, bytesRead: 0, pendingTail: false, error: h.code }
  try {
    return await scanTail(h.handle, h.stat.size, { chunkBytes: opts.chunkBytes ?? 256 * 1024, maxBytes: opts.maxBytes ?? 4 * 1024 * 1024, now: opts.now ?? Date.now() })
  } catch {
    return { windows: { '5h': null, '7d': null }, bytesRead: 0, pendingTail: false, error: 'read_failed' }
  } finally {
    try {
      await h.handle.close()
    } catch {
      // ignore
    }
  }
}

/** `creator_account_id` from the rollout's first line (`session_meta`), or null when it names none. */
export async function readSessionAccount(file, root, fsImpl = fs) {
  const h = await openVerifiedAsync(file, root, { fs: fsImpl })
  if (!h.ok) return null
  try {
    const len = Math.min(h.stat.size, META_MAX_BYTES)
    const buf = Buffer.alloc(len)
    let got = 0
    while (got < len) {
      const { bytesRead: n } = await h.handle.read(buf, got, len - got, got)
      if (!n) break
      got += n
    }
    const nl = buf.subarray(0, got).indexOf(10)
    if (nl === -1) return null
    const meta = JSON.parse(buf.subarray(0, nl).toString('utf8').replace(/^﻿/, '').replace(/\r$/, ''))
    if (meta?.type !== 'session_meta') return null
    const id = meta.payload?.creator_account_id
    return typeof id === 'string' && id.length > 0 && id.length <= 200 ? id : null
  } catch {
    return null
  } finally {
    try {
      await h.handle.close()
    } catch {
      // ignore
    }
  }
}

const pad = (n) => String(n).padStart(2, '0')

/**
 * Rollout files from exactly `days` local-date folders (today and the days before), newest mtime first.
 * @returns {Promise<{files: {file: string, mtimeMs: number, size: number, ino: number, dev: number}[], capped: {entries: boolean, candidates: boolean, time: boolean}}>}
 */
export async function listRecentRollouts(root, now, opts = {}) {
  const { days = 8, maxFiles = 12, maxDirEntries = 512, maxCandidates = 64, deadlineMs = 200 } = opts
  const fsImpl = opts.fs ?? fs
  const fsp = fsImpl.promises
  const clock = opts.clock ?? Date.now
  const t0 = clock()
  const late = () => clock() - t0 > deadlineMs
  const capped = { entries: false, candidates: false, time: false }
  const files = []
  const seen = new Set()
  const sessions = path.join(root, 'sessions')
  for (let i = 0; i < days; i++) {
    if (late()) {
      capped.time = true
      break
    }
    const d = new Date(now - i * DAY)
    const sub = path.join(sessions, String(d.getFullYear()), pad(d.getMonth() + 1), pad(d.getDate()))
    if (seen.has(sub)) continue
    seen.add(sub)
    const chk = await checkTrustedPathAsync(sub, root, fsImpl)
    if (!chk.ok || !chk.leaf || !chk.leaf.isDirectory()) continue
    const names = []
    let dir
    try {
      dir = await fsp.opendir(sub)
    } catch {
      continue
    }
    try {
      for (let n = 0; ; n++) {
        if (late()) {
          capped.time = true
          break
        }
        const ent = await dir.read()
        if (!ent) break
        if (n >= maxDirEntries) {
          capped.entries = true
          break
        }
        if (ent.isFile() && ROLLOUT_RE.test(ent.name)) names.push(ent.name) // links/junctions are not isFile()
      }
    } catch {
      // unreadable folder: skip
    } finally {
      try {
        await dir.close()
      } catch {
        // ignore
      }
    }
    names.sort().reverse() // names carry their start time: newest first within the day
    for (const name of names) {
      if (files.length >= maxCandidates) {
        capped.candidates = true
        break
      }
      const file = path.join(sub, name)
      try {
        const st = await fsp.lstat(file)
        if (st.isFile()) files.push({ file, mtimeMs: st.mtimeMs, size: st.size, ino: st.ino, dev: st.dev })
      } catch {
        // vanished
      }
    }
    if (capped.time || capped.candidates) break
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return { files: files.slice(0, maxFiles), capped }
}

const empty = () => ({ '5h': null, '7d': null })
const remember = (cache, key, value) => {
  if (!cache) return
  cache.set(key, value)
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value)
}

/** 64-bit FNV-1a of the account id, salted per module instance: a private cache key, never shown. */
const SALT = `${process.pid}:${Math.random()}`
function generationOf(account) {
  let h = 0xcbf29ce484222325n
  const text = `${SALT}\u0000${account}`
  for (let i = 0; i < text.length; i++) {
    h ^= BigInt(text.charCodeAt(i))
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn
  }
  return h.toString(16).padStart(16, '0')
}

/**
 * @param {{env?: object, root?: string, now: number, days?: number, maxFiles?: number, maxBytesPerFile?: number,
 *   budgetBytes?: number, chunkBytes?: number, cache?: Map<string, unknown>, accountPin?: string, fs?: typeof fs}} opts
 */
export async function readCodexUsage(opts) {
  const { env = process.env, now, days = 8, maxFiles = 12, maxBytesPerFile = 4 * 1024 * 1024, budgetBytes = 16 * 1024 * 1024, chunkBytes, cache, accountPin } = opts
  const fsImpl = opts.fs ?? fs
  const root = opts.root ?? defaultCodexLocation(env).root
  const base = { provider: 'codex', filesRead: 0, bytesRead: 0, raws: empty(), windows: normalizeWindows(null, now) }
  if (!root) return { ...base, error: 'unapproved_root' }
  const lex = isPinnedVolumePath(root) ? { ok: true } : isLocalAbsolutePath(root)
  if (!lex.ok) return { ...base, error: lex.code }
  const chk = await checkTrustedPathAsync(path.join(root, 'sessions'), root, fsImpl)
  if (!chk.ok) return { ...base, error: chk.code }
  if (!chk.leaf || !chk.leaf.isDirectory()) return { ...base, error: 'missing' }

  const { files } = await listRecentRollouts(root, now, { ...opts, days, maxFiles, fs: fsImpl })
  if (!files.length) return { ...base, error: 'no_files' }

  const filter = { mode: accountPin ? 'pinned' : 'newest', skipped_other: 0, unverified: 0 }
  let pin = accountPin ?? null
  const accepted = []
  for (const f of files) {
    const idKey = `acct|${f.file}|${f.dev}|${f.ino}`
    let acct = cache?.get(idKey)
    if (acct === undefined) {
      acct = await readSessionAccount(f.file, root, fsImpl)
      // Missing data may be an incomplete header or a transient read failure.
      if (acct !== null) remember(cache, idKey, acct)
    }
    if (acct === null) {
      filter.unverified++
      continue
    }
    if (pin === null) pin = acct
    if (acct !== pin) {
      filter.skipped_other++
      continue
    }
    accepted.push(f)
  }
  if (pin === null || !accepted.length) return { ...base, error: 'account_unverified', account_filter: filter }

  const best = empty()
  let filesRead = 0
  let bytesRead = 0
  for (const f of accepted) {
    const key = `tail|${f.file}|${f.dev}|${f.ino}|${f.size}|${f.mtimeMs}`
    let windows = cache?.get(key)
    if (windows === undefined) {
      const left = budgetBytes - bytesRead
      if (left <= 0) break
      const r = await readCodexTail(f.file, { root, maxBytes: Math.min(maxBytesPerFile, left), chunkBytes, now, fs: fsImpl })
      filesRead++
      bytesRead += r.bytesRead
      windows = r.windows
      if (!r.error) remember(cache, key, windows)
    }
    for (const k of KEYS) {
      const c = windows[k]
      if (c && (!best[k] || c.captured_at > best[k].captured_at)) best[k] = c
    }
  }
  const result = {
    provider: 'codex',
    filesRead,
    bytesRead,
    account_filter: filter,
    ...(best['5h'] || best['7d'] ? {} : { error: 'no_rate_limits' }),
    raws: best,
    windows: normalizeWindows(best, now)
  }
  Object.defineProperty(result, ACCOUNT_GENERATION, { value: generationOf(pin), enumerable: false })
  return result
}
