// TC-F01..F11: trusted-root read/write boundary (Blocker 1): local volume only, no reparse point anywhere
// from the trusted root down, identity of the opened handle, failures isolated per provider.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { isLocalAbsolutePath, checkTrustedPath, openVerified, readJsonSafe, writeJsonAtomic, watchJson, checkTrustedPathAsync, openVerifiedAsync } from '../core/atomic-file.mjs'
import { readDeckState } from '../core/state.mjs'
import { readClaudeUsage, CLAUDE_MIRROR_FILE } from '../core/claude.mjs'
import { readAgyUsage } from '../core/agy.mjs'
import { readCodexUsage } from '../core/codex.mjs'
import { readAllUsage } from '../core/usage-sources.mjs'
import { tempDir, rmrf, spyFs, until, fixtureVolumePath, MIN, HOUR, DAY } from './helpers.mjs'

const win = process.platform === 'win32'
const UNSAFE = [
  ['\\\\server\\share\\deck', 'unc_path'],
  ['//server/share/deck', 'unc_path'],
  ['\\\\?\\UNC\\server\\share\\deck', 'unc_path'],
  ['\\\\?\\C:\\deck', 'unc_path'],
  ['\\\\.\\C:\\deck', 'unc_path'],
  ['\\\\.\\pipe\\deck', 'unc_path'],
  ['C:deck', 'not_absolute'],
  ['deck\\sub', 'not_absolute'],
  ['', 'invalid_path'],
  ['C:\\a\0b', 'invalid_path']
]

test('TC-F01 lexical rule: UNC, \\\\?\\ and \\\\.\\ device paths, drive-relative, relative, empty and NUL paths are refused', { skip: !win }, async () => {
  for (const [p, code] of UNSAFE) {
    const r = isLocalAbsolutePath(p)
    assert.equal(r.ok, false, p)
    assert.equal(r.code, code, p)
  }
  assert.deepEqual(isLocalAbsolutePath('C:\\Users\\someone\\AppData\\Local\\AIStatusDeck'), { ok: true })
  assert.deepEqual(isLocalAbsolutePath('D:/work/deck'), { ok: true })
  assert.equal(isLocalAbsolutePath(42).ok, false)
})

test('TC-F02 unsafe roots or targets are refused before any file-system call (no SMB/DNS traffic)', { skip: !win }, async () => {
  for (const [p] of UNSAFE) {
    const spy = spyFs()
    assert.equal(checkTrustedPath(path.join('C:\\x', 'f.json'), p, spy).ok, false, `root ${JSON.stringify(p)}`)
    assert.equal(checkTrustedPath(p, 'C:\\x', spy).ok, false, `target ${JSON.stringify(p)}`)
    assert.equal(readJsonSafe(`${p}\\state.json`, { root: p, fs: spy }).ok, false)
    assert.equal(writeJsonAtomic(`${p}\\state.json`, { a: 1 }, { root: p, fs: spy }).ok, false)
    assert.deepEqual(spy.calls, [], `fs touched for ${JSON.stringify(p)}`)
  }
})

test('TC-F03 (changed) a mapped or remote drive is refused: other letters before any I/O, a remapped system letter by its UNC real path', async () => {
  // A mapped drive letter that is not the Windows system drive never reaches the file system (TC-Z18).
  const sys = process.platform === 'win32' ? String(process.env.SystemRoot)[0].toUpperCase() : 'Z'
  if (process.platform === 'win32') {
    const other = sys === 'Z' ? 'Y' : 'Z'
    const none = []
    const touch = { ...fs, lstatSync: (p) => none.push(p), realpathSync: Object.assign((p) => none.push(p), { native: (p) => none.push(p) }) }
    assert.equal(checkTrustedPath(`${other}:\\deck\\state.json`, `${other}:\\deck`, touch).code, 'drive_not_fixed')
    assert.deepEqual(none, [])
  }
  // The system letter remapped to a share answers lstat like a local folder; only its real path gives it away.
  const seen = []
  const lstat = (p, o) => {
    seen.push(p)
    if (seen.length > 3) throw new Error('nothing below the root may be touched on a remote volume')
    return fs.lstatSync(process.cwd(), o)
  }
  const fake = { ...fs, realpathSync: Object.assign((p) => p, { native: (p) => `\\\\nas\\share${p.slice(2)}` }), lstatSync: lstat }
  const r = checkTrustedPath(`${sys}:\\deck\\state.json`, `${sys}:\\deck`, fake)
  assert.equal(r.ok, false)
  assert.equal(r.code, 'remote_volume')
  seen.length = 0
  assert.equal(readJsonSafe(`${sys}:\\deck\\state.json`, { root: `${sys}:\\deck`, fs: fake }).code, 'remote_volume')
})

test('TC-F04 reparse points anywhere from the trusted root down (not only the parent) are refused', async (t) => {
  const dir = tempDir('trust-')
  try {
    const real = path.join(dir, 'real')
    fs.mkdirSync(path.join(real, 'sub', 'deep'), { recursive: true })
    const file = path.join(real, 'sub', 'deep', 'state.json')
    fs.writeFileSync(file, JSON.stringify({ schema: 1, kind: 'ai-status-deck/state', heartbeat_at: new Date().toISOString(), projects: [] }))
    const j = path.join(dir, 'J')
    try {
      fs.symlinkSync(real, j, 'junction')
    } catch (e) {
      return t.skip(`cannot create junction: ${e.code}`)
    }
    const viaJ = path.join(j, 'sub', 'deep', 'state.json')
    // junction two levels above the file's parent, root above the junction
    assert.equal(readJsonSafe(viaJ, { root: dir }).code, 'reparse_point')
    // the trusted root itself reached through a junction
    assert.equal(readJsonSafe(viaJ, { root: path.join(j, 'sub') }).code, 'reparse_point')
    // default root (the file's folder) is still checked up to the volume root
    assert.equal(readJsonSafe(viaJ).code, 'reparse_point')
    assert.equal(readDeckState(viaJ, Date.now(), { root: dir }).reason, 'reparse_point')
    assert.equal(writeJsonAtomic(viaJ, { a: 1 }, { root: dir }).code, 'reparse_point')
    // the same file through its real path is fine
    assert.equal(readJsonSafe(file, { root: dir }).ok, true)
    // Claude mirror and agy snapshot readers use the same boundary
    fs.writeFileSync(path.join(real, 'sub', CLAUDE_MIRROR_FILE), '{}')
    assert.equal(readClaudeUsage(path.join(j, 'sub', CLAUDE_MIRROR_FILE), Date.now(), { root: dir }).error, 'reparse_point')
    assert.equal(readAgyUsage(path.join(j, 'sub', 'quota-snapshot.json'), Date.now(), { root: dir }).error, 'reparse_point')
  } finally {
    rmrf(dir)
  }
})

test('TC-F05 openVerified checks the opened handle: same file as checked, regular file, size cap', async () => {
  const dir = tempDir('trust-')
  try {
    const f = path.join(dir, 'a.json')
    fs.writeFileSync(f, '{"x":1}')
    const ok = openVerified(f, dir, { maxSize: 1024 })
    assert.equal(ok.ok, true)
    assert.equal(ok.stat.size, 7)
    fs.closeSync(ok.fd)

    const swapped = {
      ...fs,
      fstatSync(fd, o) {
        const st = fs.fstatSync(fd, o)
        return Object.assign(Object.create(Object.getPrototypeOf(st)), st, { ino: typeof st.ino === 'bigint' ? st.ino + 1n : st.ino + 1 })
      }
    }
    const r = openVerified(f, dir, { fs: swapped })
    assert.equal(r.ok, false)
    assert.equal(r.code, 'changed', 'file swapped between check and open')

    assert.equal(openVerified(dir, path.dirname(dir)).code, 'not_file')
    assert.equal(openVerified(f, dir, { maxSize: 3 }).code, 'too_large')
    assert.equal(openVerified(path.join(dir, 'none.json'), dir).code, 'missing')
    assert.equal(openVerified(f, path.join(dir, 'elsewhere')).code, 'outside_root')
  } finally {
    rmrf(dir)
  }
})

test('TC-F06 env paths on UNC shares are refused per provider; one failing provider never hides the others', { skip: !win }, async () => {
  const dir = tempDir('trust-')
  try {
    const now = Date.UTC(2026, 11, 3, 3, 0, 0)
    const sec = (ms) => Math.floor(ms / 1000)
    const deck = path.join(dir, 'AIStatusDeck')
    fs.mkdirSync(deck)
    const iso = new Date(now - MIN).toISOString()
    fs.writeFileSync(
      path.join(deck, CLAUDE_MIRROR_FILE),
      JSON.stringify({ schema: 1, source: 'claude-statusline', written_at: iso, windows: { '5h': { used_pct: 10, resets_at: sec(now + HOUR), captured_at: iso }, '7d': { used_pct: 20, resets_at: sec(now + DAY), captured_at: iso } } })
    )
    const env = { AI_STATUS_DECK_DIR: deck, CODEX_HOME: '\\\\srv\\c\\.codex', AGY_USAGE_MIRROR_DIR: '\\\\srv\\g', USERPROFILE: dir, LOCALAPPDATA: dir, SystemRoot: process.env.SystemRoot }
    env.AI_STATUS_DECK_LOCAL_ROOTS = JSON.stringify({ schema: 1, deck: fixtureVolumePath(deck), codex: env.CODEX_HOME, gemini: env.AGY_USAGE_MIRROR_DIR })
    const all = (await readAllUsage({ env, now }))
    assert.equal(all.claude.error, undefined)
    assert.equal(all.claude.windows['5h'].state, 'ok')
    assert.equal(all.codex.error, 'unapproved_root')
    assert.equal(all.gemini.error, 'unapproved_root')
    assert.equal(all.codex.windows['5h'].state, 'none')

    const thrower = {
      claude: () => {
        throw new Error('boom')
      }
    }
    const iso2 = (await readAllUsage({ env, now, providers: { ...thrower } }))
    assert.equal(iso2.claude.error, 'exception')
    assert.equal(iso2.claude.windows['7d'].state, 'none')
    assert.equal(iso2.codex.error, 'unapproved_root', 'others still evaluated')

    assert.equal((await readCodexUsage({ env: { CODEX_HOME: '\\\\srv\\c' }, now })).error, 'unapproved_root')
  } finally {
    rmrf(dir)
  }
})

test('TC-F07 readAllUsage reads only the providers that have a visible key', async () => {
  const seen = []
  const mk = (name) => () => {
    seen.push(name)
    return { provider: name, raws: { '5h': null, '7d': null } }
  }
  const all = (await readAllUsage({ env: {}, now: Date.now(), providers: { claude: mk('claude'), codex: mk('codex'), gemini: mk('gemini') }, only: new Set(['codex']) }))
  assert.deepEqual(seen, ['codex'])
  assert.deepEqual(Object.keys(all), ['codex'])
})

/** Real fs that records every call in order (name + path). */
function recordingFs() {
  const calls = []
  const rec = (name, fn) => {
    const w = (...a) => {
      calls.push([name, String(a[0])])
      return fn(...a)
    }
    return w
  }
  const realpathSync = rec('realpathSync', fs.realpathSync)
  realpathSync.native = rec('realpathSync.native', fs.realpathSync.native)
  const watch = rec('watch', fs.watch)
  return { fs: { ...fs, realpathSync, lstatSync: rec('lstatSync', fs.lstatSync), watch, openSync: rec('openSync', fs.openSync) }, calls }
}

test('TC-F08 watchJson re-checks the trusted root before every fs.watch: junction or remote folders are never watched', async (t) => {
  const dir = tempDir('trust-')
  const watchers = []
  try {
    const real = path.join(dir, 'real')
    fs.mkdirSync(real)
    const j = path.join(dir, 'J')
    try {
      fs.symlinkSync(real, j, 'junction')
    } catch (e) {
      return t.skip(`cannot create junction: ${e.code}`)
    }
    const r = recordingFs()
    const seen = []
    watchers.push(watchJson(path.join(j, 'state.json'), (x) => seen.push(x.ok ? 'ok' : x.code), { root: dir, fs: r.fs, pollMs: 50, debounceMs: 10 }))
    assert.ok(await until(() => seen.includes('reparse_point'), 2000), `saw ${seen}`)
    await new Promise((res) => setTimeout(res, 150)) // several polls = several re-registration attempts
    assert.deepEqual(r.calls.filter(([n]) => n === 'watch'), [], 'fs.watch never opened the junction')

    const remote = { ...fs, realpathSync: Object.assign((p) => p, { native: (p) => `\\\\nas\\share${p.slice(2)}` }), watch: () => assert.fail('remote folder watched') }
    const seen2 = []
    watchers.push(watchJson(path.join(real, 'state.json'), (x) => seen2.push(x.ok ? 'ok' : x.code), { root: real, fs: remote, pollMs: 50, debounceMs: 10 }))
    assert.ok(await until(() => seen2.includes('remote_volume'), 2000), `saw ${seen2}`)

    // a good folder is watched, and only after its check passed
    const r3 = recordingFs()
    watchers.push(watchJson(path.join(real, 'state.json'), () => {}, { root: real, fs: r3.fs, pollMs: 50, debounceMs: 10 }))
    assert.ok(await until(() => r3.calls.some(([n]) => n === 'watch'), 2000))
    const firstWatch = r3.calls.findIndex(([n]) => n === 'watch')
    assert.ok(r3.calls.slice(0, firstWatch).some(([n]) => n === 'realpathSync.native'), 'checked before watching')
  } finally {
    for (const w of watchers) w.close()
    rmrf(dir)
  }
})

test('TC-F09 first access order: every ancestor from the drive root is lstat-ed before realpath opens anything', () => {
  const dir = tempDir('trust-')
  try {
    const f = path.join(dir, 'a.json')
    fs.writeFileSync(f, '{}')
    const r = recordingFs()
    assert.equal(checkTrustedPath(f, dir, r.fs).ok, true)
    const firstReal = r.calls.findIndex(([n]) => n.startsWith('realpathSync'))
    assert.ok(firstReal > 0, 'realpath is called')
    const before = r.calls.slice(0, firstReal)
    assert.ok(before.every(([n]) => n === 'lstatSync'), `only lstat before realpath: ${JSON.stringify(before)}`)
    const expected = []
    let cur = path.parse(dir).root
    // Establish the system volume before the first target-drive access (TC-Z28).
    if (process.platform === 'win32') expected.push(process.env.SystemRoot)
    expected.push(cur)
    for (const part of path.relative(cur, dir).split(path.sep)) expected.push((cur = path.join(cur, part)))
    assert.deepEqual(before.map(([, p]) => p.toLowerCase()), expected.map((p) => p.toLowerCase()), 'SystemRoot first, then the target drive root and each ancestor')
  } finally {
    rmrf(dir)
  }
})

test('TC-F10 a file without a file id (ino 0) is refused as file_id_unavailable, never treated as the same file', async () => {
  const dir = tempDir('trust-')
  try {
    const f = path.join(dir, 'a.json')
    fs.writeFileSync(f, '{"schema":1}')
    const zero = (st) => Object.assign(Object.create(Object.getPrototypeOf(st)), st, { ino: typeof st.ino === 'bigint' ? 0n : 0 })
    const noId = { ...fs, lstatSync: (p, o) => zero(fs.lstatSync(p, o)), fstatSync: (fd, o) => zero(fs.fstatSync(fd, o)) }
    assert.equal(openVerified(f, dir, { fs: noId }).code, 'file_id_unavailable')
    assert.equal(readJsonSafe(f, { root: dir, fs: noId }).code, 'file_id_unavailable')
    const noIdAsync = {
      ...fs,
      lstatSync: noId.lstatSync,
      promises: {
        ...fs.promises,
        lstat: async (p, o) => zero(await fs.promises.lstat(p, o)),
        open: async (p, fl) => {
          const h = await fs.promises.open(p, fl)
          return new Proxy(h, { get: (t, k) => (k === 'stat' ? async (o) => zero(await t.stat(o)) : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) })
        }
      }
    }
    assert.equal((await openVerifiedAsync(f, dir, { fs: noIdAsync })).code, 'file_id_unavailable')
  } finally {
    rmrf(dir)
  }
})

test('TC-F11 async boundary (used by the Codex reader) gives the same verdicts as the sync one', async (t) => {
  const dir = tempDir('trust-')
  try {
    const real = path.join(dir, 'real', 'sub')
    fs.mkdirSync(real, { recursive: true })
    const f = path.join(real, 'a.json')
    fs.writeFileSync(f, '{}')
    assert.equal((await checkTrustedPathAsync(f, dir)).ok, true)
    const h = await openVerifiedAsync(f, dir, { maxSize: 10 })
    assert.equal(h.ok, true)
    await h.handle.close()
    assert.equal((await openVerifiedAsync(f, dir, { maxSize: 1 })).code, 'too_large')
    if (win) {
      const spy = spyFs()
      assert.equal((await checkTrustedPathAsync('\\\\srv\\s\\a.json', '\\\\srv\\s', spy)).code, 'unc_path')
      assert.deepEqual(spy.calls, [])
    }
    const j = path.join(dir, 'J')
    try {
      fs.symlinkSync(path.join(dir, 'real'), j, 'junction')
    } catch (e) {
      return t.skip(`cannot create junction: ${e.code}`)
    }
    assert.equal((await checkTrustedPathAsync(path.join(j, 'sub', 'a.json'), dir)).code, 'reparse_point')
    assert.equal((await openVerifiedAsync(path.join(j, 'sub', 'a.json'), path.join(j, 'sub'))).code, 'reparse_point')
  } finally {
    rmrf(dir)
  }
})
test('TC-F12 defaults refuse unapproved Windows roots before reads and watcher registration', { skip: !win }, async (t) => {
  const env = { AI_STATUS_DECK_DIR: 'D:\\unapproved-deck', CODEX_HOME: 'D:\\unapproved-codex', AGY_USAGE_MIRROR_DIR: 'D:\\unapproved-agy' }
  const calls = []
  const denied = () => { calls.push('fs'); throw new Error('unexpected file-system call') }
  t.mock.method(fs, 'lstatSync', denied)
  for (const method of ['lstat', 'realpath', 'open', 'opendir', 'readFile']) t.mock.method(fs.promises, method, denied)
  const results = await readAllUsage({ env, now: Date.now() })
  assert.deepEqual(Object.values(results).map((r) => r.error), Array(3).fill('unapproved_root'))
  const w = watchJson('D:\\unapproved-deck\\state.json', () => {}, {
    localOnly: true,
    fs: { lstatSync: denied, watch: denied },
    pollMs: 10
  })
  try {
    await new Promise((r) => setTimeout(r, 25))
    assert.deepEqual(calls, [])
  } finally {
    w.close()
  }
})
