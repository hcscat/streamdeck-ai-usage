// Trusted-root boundary for local usage files (read side) and the deck folder creation. Node built-ins only.
//
// Boundary (every reader and writer). No child process and no network: Node built-ins only, so Windows
// drive types and DACLs cannot be read here. Zero-config trusts the default %LOCALAPPDATA% profile ACL
// (current user, SYSTEM, Administrators); tools/init-deck-dir.ps1 is the optional hardening step.
//   1. Lexical, before any I/O: the path must be a local drive path (C:\...). UNC shares, \\?\ and \\.\
//      device paths, drive-relative and relative paths are refused, so no SMB/DNS traffic can start.
//      The drive letter must be the Windows system drive (systemDrive: SystemDrive/SystemRoot/windir
//      values that exist must agree), the boot volume, which is a fixed local
//      disk. Every other letter (network, mapped, subst, removable, even a fixed D:) is refused here
//      as drive_not_fixed, before the first lstat/realpath/mkdir/watch. Volume GUID roots (advanced A,
//      the installer checked DriveType Fixed) are exempt.
//   2. Obtain the volume serial of SystemRoot or windir before accessing the target drive, then check
//      that the drive root has that serial. Every ancestor from the drive root down to the trusted root
//      is lstat-ed (lstat never follows a reparse point); then the root's real path must equal its spelling (no mapped
//      network drive: it resolves to \\server\share and is refused).
//   3. Every component from the root down to the target is lstat-ed: no junction or symlink.
//   4. The file is opened and checked on the handle: regular file, same identity (volume + file id,
//      bigint; a missing file id is refused) as the entry checked in step 3, same volume, size cap.
//   Residual race: a path component swapped between steps 3 and 4 is caught by the identity check for
//   the file itself; directory swaps rely on the premise in docs/PLAN.md (user-only DACL on every root).
//
// Folder: ensureTrustedDir (Stream Deck plugin via core/deck-dir.mjs, Claude keys only) creates at most
//         the last component, only for the zero-config deck root <LOCALAPPDATA>\AIStatusDeck or an
//         approved volume GUID root, after its parent passed the boundary check, and re-checks the new
//         folder (reparse point, same volume as the parent).
// Roots:  approvedLocalRoot uses AI_STATUS_DECK_LOCAL_ROOTS when it is set (fail-closed when broken) and
//         the zero-config defaults below LOCALAPPDATA / USERPROFILE only when it is unset or blank. The
//         deck always requires a valid <LOCALAPPDATA>\AIStatusDeck location: the Claude statusLine
//         mirror and the plugin must use the same folder, so an explicit deck elsewhere is refused
//         (deckRootProblem).
// Reader: bounded read on the verified handle, schema/kind validation.
import fs from 'node:fs'
import path from 'node:path'

export const DEFAULT_MAX_BYTES = 256 * 1024
const MAX_PATH_CHARS = 1024
const win = process.platform === 'win32'

const samePath = (a, b) => (win ? a.toLowerCase() === b.toLowerCase() : a === b)
const fail = (code) => ({ ok: false, code })
const errCode = (e) => (e && typeof e.code === 'string' && /^[A-Z_]{2,20}$/.test(e.code) ? e.code : 'io')

/** Lexical Windows system drive and volume evidence path, also embedded in the Claude patch. */
export function windowsSystemLocation(env) {
  let letter = null
  let systemRoot = null
  let windowsDir = null
  for (const [key, value] of Object.entries(env ?? {})) {
    const name = key.toLowerCase()
    if (name !== 'systemdrive' && name !== 'systemroot' && name !== 'windir') continue
    if (value === undefined || value === '') continue
    if (typeof value !== 'string' || value.length > 260) return null
    const re = name === 'systemdrive' ? /^([A-Za-z]):$/ : /^([A-Za-z]):\\(?:[^\\/:*?"<>|\x00-\x1f]+\\)*[^\\/:*?"<>|\x00-\x1f]+\\?$/
    const match = re.exec(value)
    if (!match || value.split('\\').some((part) => part === '.' || part === '..')) return null
    const drive = match[1].toUpperCase()
    if (letter !== null && letter !== drive) return null
    letter = drive
    if (name === 'systemroot') systemRoot = value.replace(/\\$/, '')
    if (name === 'windir') windowsDir = value.replace(/\\$/, '')
  }
  return letter === null ? null : { letter, root: systemRoot ?? windowsDir }
}

/** The system drive letter ('C'), or null when the environment is missing or contradictory. */
export function systemDrive(env = process.env) {
  return windowsSystemLocation(env)?.letter ?? null
}

/** Lexical fixed-drive gate for a drive-letter path: null when it may be touched, else the refusal. */
function driveVerdict(p, system) {
  if (!win) return null
  if (system === null) return fail('system_drive_unknown')
  if (p[0].toUpperCase() !== system.letter) return fail('drive_not_fixed')
  return system.root === null ? fail('system_drive_unknown') : null
}

/** The nonzero Windows volume serial of an ordinary directory, also used by the Claude patch. */
export function directoryVolume(st) {
  if (st.isSymbolicLink() || !st.isDirectory() || !Number.isInteger(st.dev) || st.dev === 0) return null
  return st.dev
}

/** Only the local volume GUID namespace is allowed for a deployed Windows reader. */
export function isPinnedVolumePath(value) {
  if (process.platform !== 'win32' || typeof value !== 'string' || value.length > 1024) return false
  const prefix = /^\\\\\?\\Volume\{[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\}\\/i.exec(value)
  const unsafe = /[\/:\x00-\x1f*?"<>|]|[ .]$|^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i
  return Boolean(prefix && value.slice(prefix[0].length).split('\\').every((part) => part && !unsafe.test(part)))
}

/**
 * Zero-config roots: [base variable, ...segments]. Same defaults as tools/init-deck-dir.ps1 (TC-Z16).
 * CODEX_HOME, AGY_USAGE_MIRROR_DIR and AI_STATUS_DECK_DIR are not read: other locations need the
 * explicit AI_STATUS_DECK_LOCAL_ROOTS (advanced option).
 */
export const DEFAULT_LOCAL_ROOTS = Object.freeze({
  deck: Object.freeze(['LOCALAPPDATA', 'AIStatusDeck']),
  claude: Object.freeze(['USERPROFILE', '.claude']),
  codex: Object.freeze(['USERPROFILE', '.codex']),
  gemini: Object.freeze(['USERPROFILE', '.gemini', 'antigravity-cli', 'quota-mirror'])
})

/**
 * The zero-config root of `role`, or null. Lexical only (no I/O): the base variable must be a local
 * drive path without `.`/`..` segments and not a drive root. Every later read, write and watch still
 * runs checkTrustedPath on the result (local volume, no reparse point from the drive root down).
 */
export function defaultLocalRoot(role, env = process.env) {
  if (!Object.prototype.hasOwnProperty.call(DEFAULT_LOCAL_ROOTS, role)) return null
  const [name, ...segments] = DEFAULT_LOCAL_ROOTS[role]
  const base = env?.[name]
  if (typeof base !== 'string' || !isLocalAbsolutePath(base).ok) return null
  if (base.split(/[\\/]/).some((part) => part === '.' || part === '..')) return null
  const resolved = path.resolve(base)
  if (path.parse(resolved).root === resolved) return null
  return path.join(resolved, ...segments)
}

/** The configuration is "unset" only when the variable is absent or blank; any other value is checked. */
const unsetConfig = (text) => text === undefined || (typeof text === 'string' && text.trim() === '')

/** The explicit root of `role` from a set AI_STATUS_DECK_LOCAL_ROOTS, or null when broken or missing. */
function explicitRoot(text, role) {
  if (typeof text !== 'string' || text.length > 8192) return null
  const config = JSON.parse(text)
  if (config?.schema !== 1) return null
  const root = config[role]
  if (win) return isPinnedVolumePath(root) ? root : null
  return isLocalAbsolutePath(root).ok && path.resolve(root) === root ? root : null
}

/** Windows spellings and bigint directory stats must identify the same physical deck. */
export function sameWindowsDeckDirectory(expectedPath, actualPath, expected, actual) {
  return expectedPath.toLowerCase() === actualPath.toLowerCase() &&
    expected.isDirectory() && !expected.isSymbolicLink() &&
    actual.isDirectory() && !actual.isSymbolicLink() &&
    expected.dev !== 0n && expected.dev === actual.dev &&
    expected.ino !== 0n && expected.ino === actual.ino
}

function verifiedDeckAlias(expected, actual, env) {
  const left = checkTrustedPath(expected, expected, fs, { env })
  const right = checkTrustedPath(actual, actual, fs, { env })
  if (!left.ok || !right.ok) return false
  return sameWindowsDeckDirectory(expected, fs.realpathSync.native(actual),
    fs.lstatSync(expected, { bigint: true }), fs.lstatSync(actual, { bigint: true }))
}

/** True when an explicit deck designates the verified <LOCALAPPDATA>\AIStatusDeck. */
function deckIsDefault(explicit, env) {
  const def = defaultLocalRoot('deck', env)
  if (def === null) return false
  if (!win) return samePath(path.resolve(explicit), def)
  if (!samePath(explicit.slice(path.parse(explicit).root.length), def.slice(path.parse(def).root.length))) return false
  try {
    const check = checkTrustedPath(def, def, fs, { env })
    if (check.ok) return verifiedDeckAlias(def, explicit, env)
    // The plugin can create the final component. Prove the parents match and both names are absent.
    return check.code === 'missing' && verifiedDeckAlias(path.dirname(def), path.dirname(explicit), env) &&
      checkTrustedPath(explicit, explicit, fs, { env }).code === 'missing'
  } catch {
    return false
  }
}

/**
 * Why the deck root is refused although AI_STATUS_DECK_LOCAL_ROOTS names one: 'deck_not_default' when the
 * explicit deck is not <LOCALAPPDATA>\AIStatusDeck (the plugin and the zero-config Claude statusLine
 * mirror would look at different folders). null otherwise (including unset and broken values).
 */
export function deckRootProblem(env = process.env) {
  try {
    const text = env.AI_STATUS_DECK_LOCAL_ROOTS
    if (unsetConfig(text)) return null
    const root = explicitRoot(text, 'deck')
    return root !== null && !deckIsDefault(root, env) ? 'deck_not_default' : null
  } catch {
    return null
  }
}

/**
 * A launch-time configuration prepared by the fixed-volume preflight, or the zero-config default when
 * AI_STATUS_DECK_LOCAL_ROOTS is unset/blank. A set but broken value is fail-closed (null, no fallback).
 * The deck role is the same folder for the mirror and every reader: an explicit deck must be
 * the verified alias of <LOCALAPPDATA>\AIStatusDeck (deckRootProblem).
 */
export function approvedLocalRoot(role, env = process.env) {
  try {
    const text = env.AI_STATUS_DECK_LOCAL_ROOTS
    if (unsetConfig(text)) return defaultLocalRoot(role, env)
    const root = explicitRoot(text, role)
    if (root !== null && role === 'deck' && !deckIsDefault(root, env)) return null
    return root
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
 *   0. none at all unless the lexical checks pass, including the system-drive gate (drive_not_fixed,
 *      system_drive_unknown) for drive-letter paths;
 *   1. obtain the SystemRoot/windir volume serial, then lstat the drive root and compare the serial.
 *      Continue with every ancestor down to the root, refusing junctions before anything follows them;
 *   2. realpath of the root (must equal its spelling; a mapped network drive resolves to \\server\share);
 *   3. lstat of every component below the root.
 * @param {{env?: Record<string, string | undefined>}} [opts] environment for the system-drive gate
 * @returns {{ok: true, leaf: fs.Stats|null, rootStat: fs.Stats} | {ok: false, code: string}}
 */
export function checkTrustedPath(target, root, fsImpl = fs, opts = {}) {
  const plan = planCheck(target, root)
  if (plan.error) return plan.error
  let sysDev = null
  if (win && !plan.pinned) {
    const system = windowsSystemLocation(opts.env ?? process.env)
    const gate = driveVerdict(plan.base, system)
    if (gate) return gate
    try {
      sysDev = directoryVolume(fsImpl.lstatSync(system.root))
    } catch {
      return fail('system_drive_unknown')
    }
    if (sysDev === null) return fail('system_drive_unknown')
  }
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
      if (rootStat === null && sysDev !== null && st.dev !== sysDev) return fail('drive_not_fixed')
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
export async function checkTrustedPathAsync(target, root, fsImpl = fs, opts = {}) {
  const plan = planCheck(target, root)
  if (plan.error) return plan.error
  let sysDev = null
  if (win && !plan.pinned) {
    const system = windowsSystemLocation(opts.env ?? process.env)
    const gate = driveVerdict(plan.base, system)
    if (gate) return gate
    try {
      sysDev = directoryVolume(await fsImpl.promises.lstat(system.root))
    } catch {
      return fail('system_drive_unknown')
    }
    if (sysDev === null) return fail('system_drive_unknown')
  }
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
      if (rootStat === null && sysDev !== null && st.dev !== sysDev) return fail('drive_not_fixed')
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
 * Makes sure the trusted root folder `dir` exists (the deck folder for Claude keys). An existing folder is
 * only checked. A missing one is created only when it is the zero-config deck root
 * (<LOCALAPPDATA>\AIStatusDeck for `opts.env`) or an approved volume GUID root, with one non-recursive
 * mkdir of the last component, only when the parent already exists and passes checkTrustedPath; the new
 * folder is checked again (no reparse point, same volume as the parent) before success is reported.
 * The DACL is not read (no child process): the default %LOCALAPPDATA% profile ACL is trusted, and
 * tools/init-deck-dir.ps1 is the optional hardening step. Never throws.
 * @param {{env?: Record<string, string | undefined>}} [opts]
 * @returns {{ok: true, created: boolean} | {ok: false, code: string}}
 */
export function ensureTrustedDir(dir, fsImpl = fs, opts = {}) {
  const env = opts.env ?? process.env
  const deckDefault = defaultLocalRoot('deck', env)
  const pinned = isPinnedVolumePath(dir)
  if (pinned && deckDefault === null) return fail('create_not_default_root')
  const check = (p) => checkTrustedPath(p, p, fsImpl, { env })
  const first = check(dir)
  if (first.ok) return first.leaf && first.leaf.isDirectory() ? { ok: true, created: false } : fail('not_dir')
  if (first.code !== 'missing') return first
  const full = path.resolve(dir)
  if (!pinned && (deckDefault === null || !samePath(full, deckDefault))) return fail('create_not_default_root')
  const parent = path.dirname(full)
  if (samePath(parent, full)) return fail('create_no_parent')
  const up = check(parent)
  if (!up.ok) return fail(`create_parent_${up.code}`)
  if (!up.leaf || !up.leaf.isDirectory()) return fail('create_parent_not_dir')
  let created = true
  try {
    fsImpl.mkdirSync(dir)
  } catch (e) {
    if (e?.code !== 'EEXIST') return fail(`create_${errCode(e)}`)
    created = false // raced: whatever is there now must pass the same check
  }
  const again = check(dir)
  if (!again.ok) return fail(`create_verify_${again.code}`)
  if (!again.leaf || !again.leaf.isDirectory()) return fail('create_verify_not_dir')
  if (again.leaf.dev !== up.leaf.dev) return fail('create_verify_volume')
  return { ok: true, created }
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
 * @param {{fs?: typeof fs, maxSize?: number, env?: Record<string, string | undefined>}} [opts]
 * @returns {{ok: true, fd: number, stat: fs.Stats} | {ok: false, code: string}}
 */
export function openVerified(target, root, opts = {}) {
  const fsImpl = opts.fs ?? fs
  const chk = checkTrustedPath(target, root, fsImpl, { env: opts.env })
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
  const chk = await checkTrustedPathAsync(target, root, fsImpl, { env: opts.env })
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
 * @param {{maxBytes?: number, schema?: number, kind?: string, root?: string, fs?: typeof fs, env?: Record<string, string | undefined>}} [opts]
 */
export function readJsonSafe(file, opts = {}) {
  const fsx = opts.fs ?? fs
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES
  const root = opts.root ?? (typeof file === 'string' ? path.dirname(file) : '')
  const h = openVerified(file, root, { fs: fsx, maxSize: maxBytes, env: opts.env })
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
