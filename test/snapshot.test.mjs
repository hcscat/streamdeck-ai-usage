// TC-S01..S12: Windows-safe atomic snapshot writer/reader, watcher, heartbeat expiry, row validation.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { writeJsonAtomic, readJsonSafe, watchJson } from '../core/atomic-file.mjs'
import { readDeckState, interpretDeckState, validateProjects, HEARTBEAT_MS, EXPIRE_MS } from '../core/state.mjs'
import { tempDir, rmrf, until, ROOT, assertNoPathValues } from './helpers.mjs'

const STATE = (over = {}) => ({ schema: 1, kind: 'ai-status-deck/state', heartbeat_at: new Date().toISOString(), projects: [], ...over })
const SCHEMA = { schema: 1, kind: 'ai-status-deck/state' }

test('TC-S01 write -> read round trip; no temp files left; overwrite keeps a valid file', () => {
  const dir = tempDir('snap-')
  try {
    const f = path.join(dir, 'state.json')
    assert.deepEqual(writeJsonAtomic(f, STATE({ n: 1 })), { ok: true })
    assert.deepEqual(writeJsonAtomic(f, STATE({ n: 2 })), { ok: true })
    const r = readJsonSafe(f, { ...SCHEMA, root: dir })
    assert.equal(r.ok, true)
    assert.equal(r.value.n, 2)
    assert.deepEqual(fs.readdirSync(dir), ['state.json'])
  } finally {
    rmrf(dir)
  }
})

test('TC-S02 rename retries on EPERM/EBUSY, then gives up keeping the previous valid file', () => {
  const dir = tempDir('snap-')
  try {
    const f = path.join(dir, 'state.json')
    writeJsonAtomic(f, STATE({ n: 1 }))
    let fails = 2
    const flaky = {
      ...fs,
      renameSync(a, b) {
        if (fails-- > 0) throw Object.assign(new Error('busy'), { code: fails % 2 ? 'EBUSY' : 'EPERM' })
        return fs.renameSync(a, b)
      }
    }
    assert.deepEqual(writeJsonAtomic(f, STATE({ n: 2 }), { fs: flaky, retryDelayMs: 1 }), { ok: true })
    assert.equal(readJsonSafe(f, SCHEMA).value.n, 2)

    const broken = { ...fs, renameSync() { throw Object.assign(new Error('perm'), { code: 'EPERM' }) } }
    const r = writeJsonAtomic(f, STATE({ n: 3 }), { fs: broken, retries: 3, retryDelayMs: 1 })
    assert.equal(r.ok, false)
    assert.equal(r.code, 'EPERM')
    assert.equal(readJsonSafe(f, SCHEMA).value.n, 2, 'previous valid file preserved')
    assert.deepEqual(fs.readdirSync(dir), ['state.json'], 'temp file removed')

    const other = { ...fs, renameSync() { throw Object.assign(new Error('nope'), { code: 'ENOSPC' }) } }
    let calls = 0
    const counted = { ...other, renameSync(...a) { calls++; return other.renameSync(...a) } }
    assert.equal(writeJsonAtomic(f, STATE(), { fs: counted, retryDelayMs: 1 }).ok, false)
    assert.equal(calls, 1, 'non-transient errors are not retried')
  } finally {
    rmrf(dir)
  }
})

test('TC-S03 reader rejects oversized (checked on the open handle), corrupt, wrong schema/kind, missing', () => {
  const dir = tempDir('snap-')
  try {
    const f = path.join(dir, 'state.json')
    fs.writeFileSync(f, JSON.stringify(STATE({ pad: 'x'.repeat(5000) })))
    assert.equal(readJsonSafe(f, { ...SCHEMA, maxBytes: 1024 }).code, 'too_large')
    fs.writeFileSync(f, '{"schema":1,')
    assert.equal(readJsonSafe(f, SCHEMA).code, 'invalid_json')
    fs.writeFileSync(f, JSON.stringify(STATE({ schema: 2 })))
    assert.equal(readJsonSafe(f, SCHEMA).code, 'schema_mismatch')
    fs.writeFileSync(f, JSON.stringify(STATE({ kind: 'other' })))
    assert.equal(readJsonSafe(f, SCHEMA).code, 'schema_mismatch')
    fs.writeFileSync(f, '[]')
    assert.equal(readJsonSafe(f, SCHEMA).code, 'schema_mismatch')
    assert.equal(readJsonSafe(path.join(dir, 'missing.json'), SCHEMA).code, 'missing')
    assert.equal(writeJsonAtomic(f, { big: 'y'.repeat(3000) }, { maxBytes: 1000 }).code, 'too_large')
  } finally {
    rmrf(dir)
  }
})

test('TC-S04 reader refuses junctions / symlinks anywhere under the root (reparse points)', (t) => {
  const dir = tempDir('snap-')
  try {
    const real = path.join(dir, 'real')
    fs.mkdirSync(real)
    writeJsonAtomic(path.join(real, 'state.json'), STATE())
    const junction = path.join(dir, 'via-junction')
    try {
      fs.symlinkSync(real, junction, 'junction')
    } catch (e) {
      return t.skip(`cannot create junction: ${e.code}`)
    }
    const r = readJsonSafe(path.join(junction, 'state.json'), { ...SCHEMA, root: dir })
    assert.equal(r.ok, false)
    assert.equal(r.code, 'reparse_point')
    assert.equal(readJsonSafe(path.join(real, 'state.json'), { ...SCHEMA, root: dir }).ok, true)
    try {
      fs.symlinkSync(path.join(real, 'state.json'), path.join(real, 'link.json'), 'file')
      assert.equal(readJsonSafe(path.join(real, 'link.json'), { ...SCHEMA, root: dir }).code, 'reparse_point')
    } catch (e) {
      if (e.code !== 'EPERM') throw e
      t.diagnostic('file symlink needs Developer Mode/admin: junction case still verified')
    }
    assert.equal(writeJsonAtomic(path.join(junction, 'state.json'), STATE(), { root: dir }).code, 'reparse_point')
  } finally {
    rmrf(dir)
  }
})

test('TC-S05 watcher: debounced change events, serial reads, poll fallback, survives dir re-creation', async () => {
  const dir = tempDir('snap-')
  const f = path.join(dir, 'deck', 'state.json')
  const seen = []
  let reads = 0
  let concurrent = 0
  let maxConcurrent = 0
  const w = watchJson(
    f,
    (r) => seen.push(r.ok ? r.value.n : r.code),
    {
      debounceMs: 40,
      pollMs: 150,
      read: async (file) => {
        reads++
        concurrent++
        maxConcurrent = Math.max(maxConcurrent, concurrent)
        await new Promise((r) => setTimeout(r, 15))
        concurrent--
        return readJsonSafe(file, SCHEMA)
      }
    }
  )
  try {
    assert.ok(await until(() => seen.includes('missing'), 2000), 'reports missing dir first')
    fs.mkdirSync(path.dirname(f))
    for (let i = 1; i <= 8; i++) writeJsonAtomic(f, STATE({ n: i }))
    assert.ok(await until(() => seen.at(-1) === 8, 3000), `saw ${seen}`)
    const burstReads = reads
    assert.ok(seen.filter((x) => typeof x === 'number').length < 8, 'burst coalesced by debounce')
    assert.equal(maxConcurrent, 1, 'reads are serialized')

    rmrf(path.dirname(f))
    assert.ok(await until(() => seen.at(-1) === 'missing', 3000))
    fs.mkdirSync(path.dirname(f))
    writeJsonAtomic(f, STATE({ n: 42 }))
    assert.ok(await until(() => seen.at(-1) === 42, 3000), 'recovers after directory is recreated')
    assert.ok(reads >= burstReads)
  } finally {
    w.close()
    rmrf(dir)
  }
})

test('TC-S06 concurrent writers never expose a partial file to readers', async () => {
  const dir = tempDir('snap-')
  try {
    const f = path.join(dir, 'state.json')
    writeJsonAtomic(f, STATE({ n: 0, pad: 'z'.repeat(20000) }))
    let bad = 0
    let ok = 0
    const end = Date.now() + 700
    const writer = (async () => {
      let i = 0
      while (Date.now() < end) {
        writeJsonAtomic(f, STATE({ n: ++i, pad: 'z'.repeat(20000) }), { retryDelayMs: 1 })
        await new Promise((r) => setImmediate(r))
      }
    })()
    while (Date.now() < end) {
      const r = readJsonSafe(f, SCHEMA)
      if (r.ok) ok++
      else if (r.code !== 'missing' && r.code !== 'io') bad++
      await new Promise((r) => setImmediate(r))
    }
    await writer
    assert.equal(bad, 0, 'no torn reads')
    assert.ok(ok > 10)
    assert.ok(fs.readdirSync(dir).every((n) => n === 'state.json'), 'no temp files left')
  } finally {
    rmrf(dir)
  }
})

test('TC-S07 heartbeat: fresh within 45 s, disconnected after; missing file -> not connected', () => {
  const dir = tempDir('snap-')
  try {
    assert.equal(HEARTBEAT_MS, 15_000)
    assert.equal(EXPIRE_MS, 45_000)
    const f = path.join(dir, 'state.json')
    const now = Date.now()
    writeJsonAtomic(f, STATE({ heartbeat_at: new Date(now - 44_000).toISOString() }))
    assert.equal(readDeckState(f, now).connected, true)
    writeJsonAtomic(f, STATE({ heartbeat_at: new Date(now - 46_000).toISOString() }))
    const d = readDeckState(f, now)
    assert.equal(d.connected, false)
    assert.equal(d.reason, 'heartbeat_expired')
    assert.ok(Array.isArray(d.state.projects), 'last projects kept for dimmed display')
    writeJsonAtomic(f, STATE({ heartbeat_at: new Date(now + 10 * 60_000).toISOString() }))
    assert.equal(readDeckState(f, now).reason, 'clock_backwards')
    assert.equal(readDeckState(path.join(dir, 'none.json'), now).reason, 'missing')
  } finally {
    rmrf(dir)
  }
})

const sha256 = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')

test('TC-S08 bridge copy of atomic-file.mjs is generated from core by tools/sync-bridge-copy.mjs (SHA-256 equal)', () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'sync-bridge-copy.mjs'), '--check'], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.equal(sha256(path.join(ROOT, 'core', 'atomic-file.mjs')), sha256(path.join(ROOT, 'bridge', 'src', 'atomic-file.mjs')))
  assert.match(fs.readFileSync(path.join(ROOT, 'bridge', 'src', 'atomic-file.mjs'), 'utf8'), /GENERATED from core\/atomic-file\.mjs|Single source: core\/atomic-file\.mjs/)
})

test('TC-S09 writer loops until every byte is written; a zero-byte write fails and leaves no temp file', () => {
  const dir = tempDir('snap-')
  try {
    const f = path.join(dir, 'state.json')
    let writes = 0
    const dribble = {
      ...fs,
      writeSync(fd, buf, off = 0, len = buf.length - off, pos) {
        writes++
        return fs.writeSync(fd, buf, off, Math.min(len, 7), pos)
      }
    }
    const value = STATE({ pad: 'p'.repeat(100) })
    assert.deepEqual(writeJsonAtomic(f, value, { fs: dribble }), { ok: true })
    assert.ok(writes > 10, `${writes} partial writes`)
    assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), value)

    const stuck = { ...fs, writeSync: () => 0 }
    const r = writeJsonAtomic(f, STATE({ n: 9 }), { fs: stuck })
    assert.equal(r.ok, false)
    assert.equal(r.code, 'short_write')
    assert.deepEqual(fs.readdirSync(dir), ['state.json'], 'temp removed, previous file kept')
    assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), value)
  } finally {
    rmrf(dir)
  }
})

test('TC-S10 cleanup only removes a temp file this writer created (EEXIST on wx never deletes a foreign file)', () => {
  const dir = tempDir('snap-')
  try {
    const f = path.join(dir, 'state.json')
    const removed = []
    const clash = {
      ...fs,
      openSync(p, flags) {
        if (flags === 'wx') throw Object.assign(new Error('exists'), { code: 'EEXIST' })
        return fs.openSync(p, flags)
      },
      rmSync(p, o) {
        removed.push(p)
        return fs.rmSync(p, o)
      },
      unlinkSync(p) {
        removed.push(p)
        return fs.unlinkSync(p)
      }
    }
    const r = writeJsonAtomic(f, STATE(), { fs: clash })
    assert.equal(r.ok, false)
    assert.equal(r.code, 'EEXIST')
    assert.deepEqual(removed, [], 'nothing deleted')
  } finally {
    rmrf(dir)
  }
})

test('TC-S11 writer never creates the output folder (initialisation is an explicit install step)', () => {
  const dir = tempDir('snap-')
  try {
    const f = path.join(dir, 'AIStatusDeck', 'state.json')
    const r = writeJsonAtomic(f, STATE(), { root: path.join(dir, 'AIStatusDeck') })
    assert.equal(r.ok, false)
    assert.equal(r.code, 'missing')
    assert.equal(fs.existsSync(path.join(dir, 'AIStatusDeck')), false)
  } finally {
    rmrf(dir)
  }
})

test('TC-S12 state.json rows are validated one by one: bad rows dropped and counted, good rows kept', () => {
  const good = {
    key: 'local::ws_0123456789abcdef',
    host_id: 'local',
    kind: 'worktree',
    name: 'web',
    project: 'repo',
    deck_state: 'working',
    orca_state: 'working',
    unread: false,
    counts: { working: 1, attention: 0, done: 0 },
    agent_kinds: ['claude'],
    attention_since: null,
    last_activity_at: 1796260000000,
    agents_source: 'agents.list',
    extra_field: 'dropped'
  }
  const bad = [
    null,
    'x',
    { ...good, key: 'local::C:\\Users\\x' },
    { ...good, key: 42 },
    { ...good, deck_state: 'exploded' },
    { ...good, counts: { working: -1, attention: 0, done: 0 } },
    { ...good, counts: { working: 1.5, attention: 0, done: 0 } },
    { ...good, name: 'x'.repeat(200) },
    { ...good, name: 'C:\\Users\\someone\\repo' },
    { ...good, name: '\\\\server\\share' },
    { ...good, name: 'a\u0007b' },
    { ...good, unread: 'yes' },
    { ...good, agent_kinds: ['claude', 7] },
    { ...good, attention_since: 'soon' },
    { ...good, host_id: 'runtime:example-remote' }
  ]
  const v = validateProjects([good, ...bad, { ...good, key: 'local::ws_fedcba9876543210', deck_state: 'unknown', orca_state: null, agents_source: 'none' }])
  assert.equal(v.projects.length, 2)
  assert.equal(v.invalid, bad.length)
  assert.equal(v.projects[0].extra_field, undefined, 'unknown fields stripped')
  assertNoPathValues(assert, v.projects)
  const many = Array.from({ length: 80 }, (_, i) => ({ ...good, key: `local::ws_${i.toString(16).padStart(16, '0')}` }))
  const capped = validateProjects(many)
  assert.equal(capped.projects.length, 64)
  assert.equal(capped.truncated, true)

  const d = interpretDeckState({ ok: true, value: { schema: 1, kind: 'ai-status-deck/state', heartbeat_at: new Date().toISOString(), projects: [good, null] } }, Date.now())
  assert.equal(d.connected, true)
  assert.equal(d.state.projects.length, 1)
  assert.equal(d.invalidRows, 1)
  assert.equal(interpretDeckState({ ok: true, value: { schema: 1, kind: 'ai-status-deck/state', heartbeat_at: new Date().toISOString(), projects: 'nope' } }, Date.now()).reason, 'schema_mismatch')
})
