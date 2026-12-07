// AI Status Deck: Claude Code usage mirror, loaded by ~/.claude/statusline-command.js with a dynamic
// import() AFTER the screen line is written and the ThinkLine/Orca forwards have finished. The
// caller races it against DECK_MIRROR_BUDGET_MS and exits regardless.
//
// Copies ONLY rate_limits.{five_hour,seven_day}.{used_percentage,resets_at} into
// claude-usage.json in the preflight-approved deck directory, each window with its
// own capture time. session_id, transcript_path, cwd, model, cost and spend_limit are never written.
//
// Never throws, never prints, no network, no child processes, and no synchronous file-system call at
// all (fs.promises only), so nothing here can hold the caller's event loop past its budget.
// Boundary: the folder must already exist (created by the Orca bridge or the install step, never here),
// be a local drive path on the Windows system drive (SystemDrive/SystemRoot/windir values that exist
// must agree; any other letter is refused before the first I/O), every ancestor from the drive root
// must be a real folder (lstat first; the drive root on the volume of SystemRoot; then realpath: a mapped
// network drive resolves to \\server\share and is refused). The DACL is not read (no child process):
// the default %LOCALAPPDATA% profile ACL is trusted, tools/init-deck-dir.ps1 is the optional hardening.
// The previous file is read on the same open handle, size-capped, identity-checked (bigint file id) and rebuilt field by field.
//
// Cut-off runs: if the process exits mid-write, the previous snapshot is intact (rename is atomic)
// and only this mirror's own temp file may remain; any run sweeps such temp files older than 10 min.
import fsDefault from 'node:fs'
import path from 'node:path'

export const FILE_NAME = 'claude-usage.json'
export const DEFAULT_BUDGET_MS = 150
const MAX_INPUT = 1024 * 1024
const MAX_PREVIOUS = 16 * 1024
const REWRITE_AFTER_MS = 60 * 1000
const STALE_TEMP_MS = 10 * 60 * 1000
const WINDOWS = { '5h': 'five_hour', '7d': 'seven_day' }
const TRANSIENT = new Set(['EPERM', 'EBUSY', 'EACCES'])
const TEMP_RE = /^\.claude-usage\.json\.\d+\.[a-z0-9]+\.tmp$/

class BudgetExceeded extends Error {}

const finite = (v) => typeof v === 'number' && Number.isFinite(v)

/** Lexical check before any I/O: local drive paths only. */
const pinnedVolume = /^\\\\\?\\Volume\{[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\}\\/i
const SYSTEM_PATH = /^([A-Za-z]):\\(?:[^\\/:*?"<>|\x00-\x1f]+\\)*[^\\/:*?"<>|\x00-\x1f]+\\?$/

/** The Windows system drive letter from the SystemDrive/SystemRoot/windir values that exist, or null. */
function systemDriveOf(env) {
  let letter = null
  for (const key of Object.keys(env || {})) {
    const name = key.toLowerCase()
    if (name !== 'systemdrive' && name !== 'systemroot' && name !== 'windir') continue
    const v = env[key]
    if (v === undefined || v === '') continue
    const m = typeof v === 'string' && v.length <= 260 ? (name === 'systemdrive' ? /^([A-Za-z]):$/ : SYSTEM_PATH).exec(v) : null
    if (!m || v.split('\\').some((part) => part === '.' || part === '..')) return null
    if (letter !== null && letter !== m[1].toUpperCase()) return null
    letter = m[1].toUpperCase()
  }
  return letter
}

/** SystemRoot (or windir) on the system drive, for the volume confirmation. */
function systemRootOf(env, letter) {
  for (const key of Object.keys(env || {})) {
    const name = key.toLowerCase()
    const v = env[key]
    if ((name === 'systemroot' || name === 'windir') && typeof v === 'string' && v && v[0].toUpperCase() === letter) return v.replace(/\\+$/, '')
  }
  return null
}

function lexicallySafe(p, env) {
  if (typeof p !== 'string' || p.length === 0 || p.length > 1024 || p.includes('\0')) return false
  const pinned = process.platform === 'win32' ? pinnedVolume.exec(p) : null
  if (pinned) {
    const unsafe = /[\/:\x00-\x1f*?"<>|]|[ .]$|^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i
    return p.slice(pinned[0].length).split('\\').every((part) => part && !unsafe.test(part))
  }
  if (/^[\\/]{2}/.test(p)) return false
  if (process.platform === 'win32') return /^[A-Za-z]:[\\/]/.test(p) && p[0].toUpperCase() === systemDriveOf(env)
  return path.isAbsolute(p)
}

const samePath = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b)

/** 'ok' | 'unsafe_path' | 'no_folder' */
async function checkFolder(fs, dir, env) {
  if (!lexicallySafe(dir, env)) return 'unsafe_path'
  const base = path.resolve(dir)
  const drive = path.parse(base).root
  let cur = drive
  const pinned = pinnedVolume.test(base)
  let sysDev = null
  if (!pinned && process.platform === 'win32') {
    const sysRoot = systemRootOf(env, systemDriveOf(env))
    if (sysRoot === null) return 'unsafe_path'
    try {
      const sys = await fs.promises.lstat(sysRoot)
      if (sys.isSymbolicLink() || !sys.isDirectory() || !Number.isInteger(sys.dev) || sys.dev === 0) return 'unsafe_path'
      sysDev = sys.dev
    } catch {
      return 'unsafe_path'
    }
  }
  const chain = pinned ? [] : [drive]
  for (const part of path.relative(drive, base).split(path.sep).filter(Boolean)) chain.push((cur = path.join(cur, part)))
  for (const p of chain) {
    let st
    try {
      st = await fs.promises.lstat(p)
    } catch (e) {
      return e && e.code === 'ENOENT' ? 'no_folder' : 'unsafe_path'
    }
    if (st.isSymbolicLink() || !st.isDirectory()) return 'unsafe_path'
    if (p === drive && sysDev !== null && sysDev !== st.dev) return 'unsafe_path'
  }
  if (pinned) return 'ok'
  let real
  try {
    real = await fs.promises.realpath(base)
  } catch (e) {
    return e && e.code === 'ENOENT' ? 'no_folder' : 'unsafe_path'
  }
  if (/^[\\/]{2}/.test(real) || !samePath(real, base)) return 'unsafe_path'
  return 'ok'
}

function pickWindow(w, capturedIso) {
  if (!w || typeof w !== 'object' || !finite(w.used_percentage) || !finite(w.resets_at) || w.resets_at <= 0) return null
  const resetsSec = w.resets_at > 1e12 ? Math.floor(w.resets_at / 1000) : Math.floor(w.resets_at)
  return { used_pct: w.used_percentage, resets_at: resetsSec, captured_at: capturedIso }
}

/** A previous window rebuilt from whitelisted fields only, or null. */
function rebuildWindow(w) {
  if (!w || typeof w !== 'object') return null
  if (!finite(w.used_pct) || !Number.isInteger(w.resets_at) || w.resets_at <= 0 || w.resets_at > 1e11) return null
  if (typeof w.captured_at !== 'string' || !Number.isFinite(Date.parse(w.captured_at))) return null
  return { used_pct: w.used_pct, resets_at: w.resets_at, captured_at: new Date(Date.parse(w.captured_at)).toISOString() }
}

async function readPrevious(fs, file) {
  let h = null
  try {
    // bigint stats: NTFS file ids exceed 2^53; a volume without file ids cannot prove identity
    const before = await fs.promises.lstat(file, { bigint: true })
    if (before.isSymbolicLink() || !before.isFile() || before.size > BigInt(MAX_PREVIOUS) || before.ino === 0n) return null
    h = await fs.promises.open(file, 'r')
    const st = await h.stat({ bigint: true })
    if (!st.isFile() || st.size > BigInt(MAX_PREVIOUS) || st.ino === 0n || st.ino !== before.ino || st.dev !== before.dev) return null
    const buf = Buffer.alloc(MAX_PREVIOUS + 1)
    let n = 0
    for (;;) {
      const r = await h.read(buf, n, buf.length - n, n)
      if (!r.bytesRead) break
      n += r.bytesRead
      if (n > MAX_PREVIOUS) return null
    }
    const prev = JSON.parse(buf.subarray(0, n).toString('utf8').replace(/^\uFEFF/, ''))
    if (!prev || prev.schema !== 1 || prev.source !== 'claude-statusline' || !prev.windows || typeof prev.windows !== 'object') return null
    const windows = {}
    for (const key of Object.keys(WINDOWS)) {
      const w = rebuildWindow(prev.windows[key])
      if (w) windows[key] = w
    }
    const writtenAt = Date.parse(prev.written_at)
    return { windows, writtenAt: Number.isFinite(writtenAt) ? writtenAt : null }
  } catch {
    return null
  } finally {
    if (h) {
      try {
        await h.close()
      } catch {
        // ignore
      }
    }
  }
}

async function writeAtomic(fs, dir, file, text, deadline) {
  let tmp = null
  let h = null
  try {
    const name = path.join(dir, `.${FILE_NAME}.${process.pid}.${Math.random().toString(36).slice(2, 10)}.tmp`)
    h = await fs.promises.open(name, 'wx')
    tmp = name
    const bytes = Buffer.from(text, 'utf8')
    let off = 0
    while (off < bytes.length) {
      const r = await h.write(bytes, off, bytes.length - off)
      if (!r || !(r.bytesWritten > 0)) return 'write_failed'
      off += r.bytesWritten
    }
    await h.close()
    h = null
    for (let attempt = 1; ; attempt++) {
      if (Date.now() > deadline) throw new BudgetExceeded()
      try {
        await fs.promises.rename(tmp, file)
        tmp = null
        if (Date.now() > deadline) throw new BudgetExceeded()
        return 'ok'
      } catch (e) {
        if (e instanceof BudgetExceeded) throw e
        if (!TRANSIENT.has(e && e.code) || attempt >= 3) return 'write_failed'
      }
    }
  } catch (e) {
    if (e instanceof BudgetExceeded) throw e
    return 'write_failed'
  } finally {
    if (h) {
      try {
        await h.close()
      } catch {
        // ignore
      }
    }
    if (tmp) {
      try {
        await fs.promises.rm(tmp, { force: true })
      } catch {
        // ignore
      }
    }
  }
}

/** Removes this mirror's own temp files left by cut-off runs (older than 10 min by the real clock, max 8). */
async function sweepTemps(fs, dir) {
  try {
    const names = (await fs.promises.readdir(dir)).filter((n) => TEMP_RE.test(n)).slice(0, 8)
    for (const n of names) {
      const p = path.join(dir, n)
      const st = await fs.promises.lstat(p)
      if (st.isFile() && Date.now() - st.mtimeMs > STALE_TEMP_MS) await fs.promises.rm(p, { force: true })
    }
  } catch {
    // best effort
  }
}

/**
 * @param {object|string|undefined} input  the parsed statusLine payload (or its JSON text)
 * @param {{dir?: string, now?: number, budgetMs?: number, fs?: typeof fsDefault, env?: Record<string, string | undefined>}} [opts]
 * @returns {Promise<{wrote: boolean, reason: string}>}
 */
export async function mirror(input, opts) {
  try {
    const o = opts || {}
    const fs = o.fs || fsDefault
    const deadline = Date.now() + (finite(o.budgetMs) ? o.budgetMs : DEFAULT_BUDGET_MS)
    let data = input
    if (typeof input === 'string' || input === undefined || input === null) {
      if (typeof input !== 'string' || input.trim() === '') return { wrote: false, reason: 'empty' }
      if (input.length > MAX_INPUT) return { wrote: false, reason: 'too_large' }
      try {
        data = JSON.parse(input.replace(/^\uFEFF/, ''))
      } catch {
        return { wrote: false, reason: 'invalid_json' }
      }
    }
    const rl = data && typeof data === 'object' ? data.rate_limits : null
    if (!rl || typeof rl !== 'object') return { wrote: false, reason: 'no_rate_limits' }

    const now = finite(o.now) ? o.now : Date.now()
    const nowIso = new Date(now).toISOString()
    const fresh = {}
    for (const key of Object.keys(WINDOWS)) {
      const w = pickWindow(rl[WINDOWS[key]], nowIso)
      if (w) fresh[key] = w
    }
    if (!fresh['5h'] && !fresh['7d']) return { wrote: false, reason: 'no_rate_limits' }

    const dir = o.dir
    const folder = await checkFolder(fs, dir, o.env || process.env)
    if (folder !== 'ok') return { wrote: false, reason: folder }
    const base = path.resolve(dir)
    const file = path.join(base, FILE_NAME)
    await sweepTemps(fs, base)

    const prev = await readPrevious(fs, file)
    if (Date.now() > deadline) return { wrote: false, reason: 'budget_exceeded' }

    const windows = {}
    for (const key of Object.keys(WINDOWS)) {
      if (fresh[key]) windows[key] = fresh[key]
      else if (prev && prev.windows[key]) windows[key] = prev.windows[key] // dropped after its reset: keep for "리셋됨"
    }

    if (prev && prev.writtenAt !== null) {
      const values = (ws) => JSON.stringify(Object.keys(WINDOWS).map((k) => (ws[k] ? [ws[k].used_pct, ws[k].resets_at] : null)))
      const age = now - prev.writtenAt
      if (values(prev.windows) === values(windows) && age >= 0 && age < REWRITE_AFTER_MS) return { wrote: false, reason: 'unchanged' }
    }

    const snap = { schema: 1, source: 'claude-statusline', written_at: nowIso, windows }
    const r = await writeAtomic(fs, base, file, JSON.stringify(snap), deadline)
    if (r !== 'ok') return { wrote: false, reason: r }
    return { wrote: true, reason: 'ok' }
  } catch (e) {
    if (e instanceof BudgetExceeded) return { wrote: false, reason: 'budget_exceeded' }
    return { wrote: false, reason: 'error' }
  }
}
