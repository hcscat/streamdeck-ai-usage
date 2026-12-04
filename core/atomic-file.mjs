// Single source: core/atomic-file.mjs. bridge/src/atomic-file.mjs is a byte-identical copy written by
// `node tools/sync-bridge-copy.mjs` and checked by TC-S08 (SHA-256). Edit this file, never the copy.
//
// Windows-safe JSON snapshot channel with a trusted-root boundary. Node built-ins only.
//
// Boundary (every reader and writer):
//   1. Lexical, before any I/O: the path must be a local drive path (C:\...). UNC shares, \\?\ and \\.\
//      device paths, drive-relative and relative paths are refused, so no SMB/DNS traffic can start.
//   2. Every ancestor from the drive root down to the trusted root is lstat-ed first (lstat never
//      follows a reparse point), then the root's real path must equal its spelling (no mapped network
//      drive: it resolves to \\server\share and is refused).
//   3. Every component from the root down to the target is lstat-ed: no junction or symlink.
//   4. The file is opened and checked on the handle: regular file, same identity (volume + file id,
//      bigint; a missing file id is refused) as the entry checked in step 3, same volume, size cap.
//   Residual race: a path component swapped between steps 3 and 4 is caught by the identity check for
//   the file itself; directory swaps rely on the premise in docs/PLAN.md (user-only DACL on every root).
//
// Writer: exclusive temp file ('wx') -> write all bytes -> fsync -> close -> rename, retrying rename
//         on EPERM/EBUSY/EACCES. On failure the temp file this call created is removed and the
//         previous file is left untouched. The writer never creates folders.
// Reader: bounded read on the verified handle, schema/kind validation.
// Watcher: fs.watch on the folder + debounce + serialized reads + polling backup.
import fs from 'node:fs'
import path from 'node:path'

export const DEFAULT_MAX_BYTES = 256 * 1024
const TRANSIENT = new Set(['EPERM', 'EBUSY', 'EACCES'])
const MAX_PATH_CHARS = 1024
const win = process.platform === 'win32'

function sleepSync(ms) {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

const samePath = (a, b) => (win ? a.toLowerCase() === b.toLowerCase() : a === b)
const fail = (code) => ({ ok: false, code })
const errCode = (e) => (e && typeof e.code === 'string' && /^[A-Z_]{2,20}$/.test(e.code) ? e.code : 'io')

/** Only the local volume GUID namespace is allowed for a deployed Windows reader. */
export function isPinnedVolumePath(value) {
  if (process.platform !== 'win32' || typeof value !== 'string' || value.length > 1024) return false
  const prefix = /^\\\\\?\\Volume\{[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\}\\/i.exec(value)
  const unsafe = /[\/:\x00-\x1f*?"<>|]|[ .]$|^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i
  return Boolean(prefix && value.slice(prefix[0].length).split('\\').every((part) => part && !unsafe.test(part)))
}

/** A launch-time configuration prepared by the fixed-volume preflight. Legacy path overrides are not read. */
export function approvedLocalRoot(role, env = process.env) {
  try {
    const text = env.AI_STATUS_DECK_LOCAL_ROOTS
    if (typeof text !== 'string' || text.length > 8192) return null
    const config = JSON.parse(text)
    if (config?.schema !== 1) return null
    const root = config[role]
    if (win) return isPinnedVolumePath(root) ? root : null
    return isLocalAbsolutePath(root).ok && path.resolve(root) === root ? root : null
  } catch {
    return null
  }
}

/**
 * Lexical check, no I/O. Windows: `X:\...` or `X:/...` only.
 * @returns {{ok: true} | {ok: false, code: 'invalid_path'|'unc_path'|'not_absolute'}}
 */
export function isLocalAbsolutePath(p) {
  if (typeof p !== 'string' || p.length === 0 || p.length > MAX_PATH_CHARS || p.includes('\0')) return fail('invalid_path')
  if (/^[\\/]{2}/.test(p)) return fail('unc_path') // \\server\share, //server/share, \\?\..., \\.\...
  if (win) {
    if (!/^[A-Za-z]:[\\/]/.test(p)) return fail('not_absolute') // C:foo (drive-relative), foo\bar, \foo
  } else if (!path.isAbsolute(p)) return fail('not_absolute')
  return { ok: true }
}

/**
 * Pure plan of a boundary check: the lexical verdict, then the paths to visit.
 * `ancestors` runs from the drive root down to the trusted root (inclusive); `below` from the first
 * component under the root down to the target.
 */
function planCheck(target, root) {
  const pinned = isPinnedVolumePath(root)
  for (const p of [root, target]) {
    if (pinned && isPinnedVolumePath(p)) continue
    const lex = isLocalAbsolutePath(p)
    if (!lex.ok) return { error: lex }
  }
  const base = path.resolve(root)
  const full = path.resolve(target)
  const relative = path.relative(base, full)
  if (relative.startsWith('..') || path.isAbsolute(relative)) return { error: fail('outside_root') }
  const drive = path.parse(base).root
  // The volume device itself may return EISDIR; by construction it is not a drive-letter alias.
  const ancestors = pinned ? [] : [drive]
  let cur = drive
  for (const part of path.relative(drive, base).split(path.sep).filter(Boolean)) ancestors.push((cur = path.join(cur, part)))
  const below = []
  cur = base
  for (const part of relative ? relative.split(path.sep) : []) below.push((cur = path.join(cur, part)))
  return { base, ancestors, below, pinned }
}

/** Verdict on the root's real path (after every ancestor was lstat-ed). */
function realVerdict(real, base) {
  if (/^[\\/]{2}/.test(real)) return fail('remote_volume')
  if (!samePath(real, base)) return fail('reparse_point')
  return null
}

/**
 * Verifies `target` (existing or not) below the trusted `root`. Order of file-system access:
 *   1. lstat of every ancestor, from the drive root down to the root (lstat opens a reparse point
 *      itself, it never follows it), so a junction above the root is refused before anything follows it;
 *   2. realpath of the root (must equal its spelling; a mapped network drive resolves to \\server\share);
 *   3. lstat of every component below the root.
 * @returns {{ok: true, leaf: fs.Stats|null, rootStat: fs.Stats} | {ok: false, code: string}}
 */
export function checkTrustedPath(target, root, fsImpl = fs) {
  const plan = planCheck(target, root)
  if (plan.error) return plan.error
  try {
    let rootStat = null
    for (const a of plan.ancestors) {
      let st
      try {
        st = fsImpl.lstatSync(a)
      } catch (e) {
        return fail(e?.code === 'ENOENT' ? 'missing' : errCode(e))
      }
      if (st.isSymbolicLink()) return fail('reparse_point')
      if (!st.isDirectory()) return fail('not_dir')
      rootStat = st
    }
    if (!plan.pinned) {
      const bad = realVerdict(fsImpl.realpathSync.native(plan.base), plan.base)
      if (bad) return bad
    }
    let leaf = rootStat
    for (const p of plan.below) {
      let st
      try {
        st = fsImpl.lstatSync(p)
      } catch (e) {
        if (e?.code === 'ENOENT') return { ok: true, leaf: null, rootStat }
        return fail(errCode(e))
      }
      if (st.isSymbolicLink()) return fail('reparse_point')
      leaf = st
    }
    return { ok: true, leaf, rootStat }
  } catch (e) {
    return fail(errCode(e))
  }
}

/** Same as checkTrustedPath with fs.promises (no blocking call); used by the Codex reader. */
export async function checkTrustedPathAsync(target, root, fsImpl = fs) {
  const plan = planCheck(target, root)
  if (plan.error) return plan.error
  try {
    const fsp = fsImpl.promises
    let rootStat = null
    for (const a of plan.ancestors) {
      let st
      try {
        st = await fsp.lstat(a)
      } catch (e) {
        return fail(e?.code === 'ENOENT' ? 'missing' : errCode(e))
      }
      if (st.isSymbolicLink()) return fail('reparse_point')
      if (!st.isDirectory()) return fail('not_dir')
      rootStat = st
    }
    if (!plan.pinned) {
      const bad = realVerdict(await fsp.realpath(plan.base), plan.base)
      if (bad) return bad
    }
    let leaf = rootStat
    for (const p of plan.below) {
      let st
      try {
        st = await fsp.lstat(p)
      } catch (e) {
        if (e?.code === 'ENOENT') return { ok: true, leaf: null, rootStat }
        return fail(errCode(e))
      }
      if (st.isSymbolicLink()) return fail('reparse_point')
      leaf = st
    }
    return { ok: true, leaf, rootStat }
  } catch (e) {
    return fail(errCode(e))
  }
}

/**
 * Same file by volume serial + file id (bigint stats: NTFS file ids exceed 2^53). A volume that
 * reports no file id (0) cannot prove identity, so the caller refuses it (`file_id_unavailable`).
 */
function identityVerdict(onDisk, opened) {
  if (onDisk.ino === 0n || opened.ino === 0n) return fail('file_id_unavailable')
  if (onDisk.ino !== opened.ino || onDisk.dev !== opened.dev) return fail('changed')
  return null
}

/**
 * Opens a regular file below `root` after checkTrustedPath and re-checks the open handle.
 * The caller owns `fd` and must close it.
 * @param {{fs?: typeof fs, maxSize?: number}} [opts]
 * @returns {{ok: true, fd: number, stat: fs.Stats} | {ok: false, code: string}}
 */
export function openVerified(target, root, opts = {}) {
  const fsImpl = opts.fs ?? fs
  const chk = checkTrustedPath(target, root, fsImpl)
  if (!chk.ok) return chk
  if (!chk.leaf) return fail('missing')
  if (!chk.leaf.isFile()) return fail('not_file')
  let leafId
  try {
    leafId = fsImpl.lstatSync(target, { bigint: true })
  } catch (e) {
    return fail(e?.code === 'ENOENT' ? 'missing' : errCode(e))
  }
  if (leafId.isSymbolicLink()) return fail('reparse_point')
  let fd
  try {
    fd = fsImpl.openSync(target, 'r')
  } catch (e) {
    return fail(e?.code === 'ENOENT' ? 'missing' : errCode(e))
  }
  let keep = false
  try {
    const id = fsImpl.fstatSync(fd, { bigint: true })
    if (!id.isFile()) return fail('not_file')
    const bad = identityVerdict(leafId, id)
    if (bad) return bad
    const st = fsImpl.fstatSync(fd)
    if (chk.rootStat.dev && st.dev !== chk.rootStat.dev) return fail('outside_root')
    if (opts.maxSize !== undefined && st.size > opts.maxSize) return fail('too_large')
    keep = true
    return { ok: true, fd, stat: st }
  } catch (e) {
    return fail(errCode(e))
  } finally {
    if (!keep) {
      try {
        fsImpl.closeSync(fd)
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Async openVerified: resolves `{ ok: true, handle: FileHandle, stat }` (caller closes the handle).
 * @param {{fs?: typeof fs, maxSize?: number}} [opts]
 */
export async function openVerifiedAsync(target, root, opts = {}) {
  const fsImpl = opts.fs ?? fs
  const fsp = fsImpl.promises
  const chk = await checkTrustedPathAsync(target, root, fsImpl)
  if (!chk.ok) return chk
  if (!chk.leaf) return fail('missing')
  if (!chk.leaf.isFile()) return fail('not_file')
  let leafId
  try {
    leafId = await fsp.lstat(target, { bigint: true })
  } catch (e) {
    return fail(e?.code === 'ENOENT' ? 'missing' : errCode(e))
  }
  if (leafId.isSymbolicLink()) return fail('reparse_point')
  let handle
  try {
    handle = await fsp.open(target, 'r')
  } catch (e) {
    return fail(e?.code === 'ENOENT' ? 'missing' : errCode(e))
  }
  let keep = false
  try {
    const id = await handle.stat({ bigint: true })
    if (!id.isFile()) return fail('not_file')
    const bad = identityVerdict(leafId, id)
    if (bad) return bad
    const st = await handle.stat()
    if (chk.rootStat.dev && st.dev !== chk.rootStat.dev) return fail('outside_root')
    if (opts.maxSize !== undefined && st.size > opts.maxSize) return fail('too_large')
    keep = true
    return { ok: true, handle, stat: st }
  } catch (e) {
    return fail(errCode(e))
  } finally {
    if (!keep) {
      try {
        await handle.close()
      } catch {
        // ignore
      }
    }
  }
}

/** Reads at most `maxBytes` from an open handle; `{ ok:false, code:'too_large' }` past the cap. */
export function readHandle(fd, maxBytes, fsImpl = fs) {
  const buf = Buffer.alloc(maxBytes + 1)
  let n = 0
  for (;;) {
    const r = fsImpl.readSync(fd, buf, n, buf.length - n, n)
    if (r <= 0) break
    n += r
    if (n > maxBytes) return fail('too_large')
  }
  return { ok: true, buf: buf.subarray(0, n) }
}

/**
 * @param {string} file
 * @param {unknown} value
 * @param {{fs?: typeof fs, retries?: number, retryDelayMs?: number, maxBytes?: number, root?: string, random?: () => string}} [opts]
 * @returns {{ok: true} | {ok: false, code: string}}
 */
export function writeJsonAtomic(file, value, opts = {}) {
  const fsx = opts.fs ?? fs
  const retries = Math.max(1, opts.retries ?? 5)
  const delay = opts.retryDelayMs ?? 25
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES
  const root = opts.root ?? (typeof file === 'string' ? path.dirname(file) : '')
  const chk = checkTrustedPath(file, root, fsx)
  if (!chk.ok) return chk
  if (chk.leaf && !chk.leaf.isFile()) return fail('not_file')
  const dir = path.dirname(file)
  const dirChk = checkTrustedPath(dir, root, fsx)
  if (!dirChk.ok) return dirChk
  if (!dirChk.leaf) return fail('missing')
  if (!dirChk.leaf.isDirectory()) return fail('not_dir')
  let tmp = null // set only once this call has created the temp file
  try {
    const bytes = Buffer.from(JSON.stringify(value), 'utf8')
    if (bytes.length > maxBytes) return fail('too_large')
    const rand = (opts.random ?? (() => Math.random().toString(36).slice(2, 10)))()
    const name = path.join(dir, `.${path.basename(file)}.${process.pid}.${rand}.tmp`)
    const fd = fsx.openSync(name, 'wx')
    tmp = name
    try {
      let off = 0
      while (off < bytes.length) {
        const n = fsx.writeSync(fd, bytes, off, bytes.length - off)
        if (!(n > 0)) return fail('short_write')
        off += n
      }
      try {
        fsx.fsyncSync(fd)
      } catch {
        // fsync is best effort (some filesystems refuse it)
      }
    } finally {
      fsx.closeSync(fd)
    }
    for (let attempt = 1; ; attempt++) {
      try {
        fsx.renameSync(tmp, file)
        tmp = null
        return { ok: true }
      } catch (e) {
        if (!TRANSIENT.has(e?.code) || attempt >= retries) return fail(errCode(e))
        sleepSync(delay * attempt)
      }
    }
  } catch (e) {
    return fail(errCode(e))
  } finally {
    if (tmp) {
      try {
        fsx.rmSync(tmp, { force: true })
      } catch {
        // best effort
      }
    }
  }
}

/**
 * @param {string} file
 * @param {{maxBytes?: number, schema?: number, kind?: string, root?: string, fs?: typeof fs}} [opts]
 */
export function readJsonSafe(file, opts = {}) {
  const fsx = opts.fs ?? fs
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES
  const root = opts.root ?? (typeof file === 'string' ? path.dirname(file) : '')
  const h = openVerified(file, root, { fs: fsx, maxSize: maxBytes })
  if (!h.ok) return h
  let text
  try {
    const r = readHandle(h.fd, maxBytes, fsx)
    if (!r.ok) return r
    text = r.buf.toString('utf8').replace(/^\uFEFF/, '')
  } catch (e) {
    return fail(errCode(e))
  } finally {
    try {
      fsx.closeSync(h.fd)
    } catch {
      // ignore
    }
  }
  let value
  try {
    value = JSON.parse(text)
  } catch {
    return fail('invalid_json')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('schema_mismatch')
  if (opts.schema !== undefined && value.schema !== opts.schema) return fail('schema_mismatch')
  if (opts.kind !== undefined && value.kind !== opts.kind) return fail('schema_mismatch')
  return { ok: true, value, mtimeMs: h.stat.mtimeMs, size: h.stat.size }
}

/** Bounded JSON read for providers polled on the UI event loop. */
export async function readJsonSafeAsync(file, { maxBytes = DEFAULT_MAX_BYTES, schema, root } = {}) {
  const h = await openVerifiedAsync(file, root, { maxSize: maxBytes })
  if (!h.ok) return h
  try {
    const buf = Buffer.alloc(maxBytes + 1)
    let size = 0
    while (size < buf.length) {
      const { bytesRead } = await h.handle.read(buf, size, buf.length - size, size)
      if (!bytesRead) break
      size += bytesRead
    }
    if (size > maxBytes) return fail('too_large')
    let value
    try {
      value = JSON.parse(buf.toString('utf8', 0, size).replace(/^\uFEFF/, ''))
    } catch {
      return fail('invalid_json')
    }
    if (!value || typeof value !== 'object' || Array.isArray(value) || (schema !== undefined && value.schema !== schema)) {
      return fail('schema_mismatch')
    }
    return { ok: true, value }
  } catch (e) {
    return fail(errCode(e))
  } finally {
    await h.handle.close().catch(() => {})
  }
}

/**
 * Calls `onChange(result)` with the read result whenever it differs from the last one
 * (content for ok results, the error code otherwise). Returns `{ close }`.
 * @param {string} file
 * @param {(r: ReturnType<typeof readJsonSafe>) => void} onChange
 * The folder is watched only after it passed checkTrustedPath (local volume, no reparse point from the
 * drive root down); the check is repeated before every (re-)registration.
 * @param {{debounceMs?: number, pollMs?: number, read?: (file: string) => unknown, readOptions?: object,
 *   root?: string, localOnly?: boolean, fs?: typeof fs}} [opts]
 */
export function watchJson(file, onChange, opts = {}) {
  const debounceMs = opts.debounceMs ?? 150
  const pollMs = opts.pollMs ?? 5000
  const fsx = opts.fs ?? fs
  const dir = path.dirname(file)
  const root = opts.root ?? opts.readOptions?.root ?? dir
  if (opts.localOnly && win && (!isPinnedVolumePath(file) || !isPinnedVolumePath(root))) {
    onChange(fail('unapproved_root'))
    return { close() {} }
  }
  const read = opts.read ?? ((f) => readJsonSafe(f, { ...opts.readOptions, root, fs: fsx }))
  const name = path.basename(file)
  let closed = false
  let watcher = null
  let debounce = null
  let running = false
  let again = false
  let last

  const dropWatcher = () => {
    if (!watcher) return
    try {
      watcher.close()
    } catch {
      // ignore
    }
    watcher = null
  }

  const ensureWatcher = () => {
    if (watcher || closed) return
    const chk = checkTrustedPath(dir, root, fsx)
    if (!chk.ok || !chk.leaf || !chk.leaf.isDirectory()) return // refused or missing: the poll retries
    try {
      const w = fsx.watch(dir, { persistent: false }, (_event, fname) => {
        if (!fname || fname.toString() === name) schedule()
      })
      w.on('error', () => {
        if (watcher === w) dropWatcher()
        schedule()
      })
      watcher = w
    } catch {
      watcher = null // directory missing: the poll retries
    }
  }

  const run = async () => {
    if (closed) return
    if (running) {
      again = true
      return
    }
    running = true
    try {
      do {
        again = false
        let r
        try {
          r = await read(file)
        } catch (e) {
          r = fail(errCode(e))
        }
        if (closed) return
        if (!r.ok && r.code === 'missing') dropWatcher()
        const sig = r.ok ? `ok:${JSON.stringify(r.value)}` : `err:${r.code}`
        if (sig !== last) {
          last = sig
          try {
            onChange(r)
          } catch {
            // a listener error must not stop the watcher
          }
        }
      } while (again && !closed)
    } finally {
      running = false
    }
    ensureWatcher()
  }

  function schedule() {
    if (closed) return
    clearTimeout(debounce)
    debounce = setTimeout(run, debounceMs)
  }

  const poll = setInterval(() => {
    ensureWatcher()
    run()
  }, pollMs)
  ensureWatcher()
  run()

  return {
    close() {
      closed = true
      clearTimeout(debounce)
      clearInterval(poll)
      dropWatcher()
    }
  }
}
