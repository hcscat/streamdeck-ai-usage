// TC-Z01..Z27, X15..X19: zero-config default roots (no AI_STATUS_DECK_LOCAL_ROOTS), fail-closed explicit
// configuration, the bridge's single-folder creation (ensureTrustedDir), the process-free fixed-drive gate,
// the single deck location and the zero-config Claude mirror. Temp folders under %TEMP% only (helpers);
// the real %LOCALAPPDATA% and %USERPROFILE% are only read by the read-only LIVE cases (Z17, Z20).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import * as af from '../core/atomic-file.mjs'
import { deckLocation, readDeckState, STATE_FILE, STATE_SCHEMA, STATE_MAX_BYTES } from '../core/state.mjs'
import { defaultCodexLocation } from '../core/codex.mjs'
import { agyLocation } from '../core/agy.mjs'
import { claudeLocation, CLAUDE_MIRROR_FILE } from '../core/claude.mjs'
import { readAllUsage } from '../core/usage-sources.mjs'
import { ROOT, tempDir, rmrf, spyFs, until, fixtureVolumePath, MIN, HOUR, DAY, assertNoPathValues } from './helpers.mjs'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import * as bridgeAf from '../bridge/src/atomic-file.mjs'
import { deckDir as bridgeDeckDir } from '../bridge/src/worker.mjs'
import * as patchMod from '../integrations/claude-statusline/patch.mjs'

const win = process.platform === 'win32'
const ROLES = ['deck', 'claude', 'codex', 'gemini']
const sec = (ms) => Math.floor(ms / 1000)
const root = (role, env) => af.approvedLocalRoot(role, env)
const has = (name) => typeof af[name] === 'function'

function junction(target, link, t) {
  try {
    fs.symlinkSync(target, link, 'junction')
    return true
  } catch (e) {
    t.skip(`cannot create junction: ${e.code}`)
    return false
  }
}

/** process.env with LOCALAPPDATA replaced: `<local>\AIStatusDeck` becomes the zero-config deck root. */
function envFor(local) {
  const env = { ...process.env, LOCALAPPDATA: local }
  delete env.AI_STATUS_DECK_LOCAL_ROOTS
  return env
}

/** Real fs with some methods replaced; records mkdirSync calls. */
function wrapFs(over = {}) {
  const mkdirCalls = []
  const impl = {
    lstatSync: fs.lstatSync,
    realpathSync: fs.realpathSync,
    mkdirSync: (p, opts) => {
      mkdirCalls.push({ p, opts })
      return fs.mkdirSync(p, opts)
    },
    ...over
  }
  return { impl, mkdirCalls }
}

// ---------- default roots ----------

test('TC-Z01 unset or blank AI_STATUS_DECK_LOCAL_ROOTS -> deck = <LOCALAPPDATA>\\AIStatusDeck', { skip: !win }, () => {
  const local = 'C:\\Users\\someone\\AppData\\Local'
  for (const v of [undefined, '', '   ', '\t\n']) {
    const env = { LOCALAPPDATA: local, ...(v === undefined ? {} : { AI_STATUS_DECK_LOCAL_ROOTS: v }) }
    assert.equal(root('deck', env), `${local}\\AIStatusDeck`, `value ${JSON.stringify(v)}`)
    assert.equal(deckLocation(env).dir, `${local}\\AIStatusDeck`)
    assert.equal(deckLocation(env).root, `${local}\\AIStatusDeck`)
  }
  assert.equal(root('deck', { LOCALAPPDATA: `${local}\\` }), `${local}\\AIStatusDeck`, 'trailing separator normalized')
})

test('TC-Z02 claude/codex/gemini default below USERPROFILE; CODEX_HOME, AGY_USAGE_MIRROR_DIR, AI_STATUS_DECK_DIR are not read', { skip: !win }, () => {
  const up = 'C:\\Users\\someone'
  const env = { USERPROFILE: up, LOCALAPPDATA: `${up}\\AppData\\Local`, CODEX_HOME: 'D:\\elsewhere\\codex', AGY_USAGE_MIRROR_DIR: 'D:\\elsewhere\\agy', AI_STATUS_DECK_DIR: 'D:\\elsewhere\\deck' }
  assert.equal(root('claude', env), `${up}\\.claude`)
  assert.equal(root('codex', env), `${up}\\.codex`)
  assert.equal(root('gemini', env), `${up}\\.gemini\\antigravity-cli\\quota-mirror`)
  assert.equal(root('deck', env), `${up}\\AppData\\Local\\AIStatusDeck`)
  assert.equal(defaultCodexLocation(env).root, `${up}\\.codex`)
  assert.equal(defaultCodexLocation(env).sessions, `${up}\\.codex\\sessions`)
  assert.equal(agyLocation(env).file, `${up}\\.gemini\\antigravity-cli\\quota-mirror\\quota-snapshot.json`)
  assert.equal(claudeLocation(env).file, `${up}\\AppData\\Local\\AIStatusDeck\\${CLAUDE_MIRROR_FILE}`)
  assert.equal(root('unknown-role', env), null)
  assert.equal(root('__proto__', env), null)
})

test('TC-Z03 a missing base variable leaves its roles null (isolated environments stay dry)', () => {
  assert.equal(root('deck', { USERPROFILE: 'C:\\Users\\someone' }), null)
  for (const role of ['claude', 'codex', 'gemini']) assert.equal(root(role, { LOCALAPPDATA: 'C:\\Users\\someone\\AppData\\Local' }), null, role)
  for (const role of ROLES) assert.equal(root(role, {}), null, role)
})

test('TC-Z04 a non-empty but broken AI_STATUS_DECK_LOCAL_ROOTS is fail-closed: no fallback to the defaults', { skip: !win }, () => {
  const base = { LOCALAPPDATA: 'C:\\Users\\someone\\AppData\\Local', USERPROFILE: 'C:\\Users\\someone' }
  const broken = [
    '{not json',
    'null',
    '[]',
    '"text"',
    '0',
    JSON.stringify({ schema: 2, deck: '\\\\?\\Volume{01234567-89ab-cdef-0123-456789abcdef}\\d' }),
    JSON.stringify({ schema: 1 }),
    JSON.stringify({ schema: 1, deck: 'C:\\Users\\someone\\AppData\\Local\\AIStatusDeck', codex: 'C:\\Users\\someone\\.codex' }),
    JSON.stringify({ schema: 1, deck: '\\\\srv\\share\\deck', claude: '\\\\srv\\share\\c', codex: '\\\\srv\\share\\x', gemini: '\\\\srv\\share\\g' }),
    JSON.stringify({ schema: 1, deck: '\\\\?\\Volume{01234567-89ab-cdef-0123-456789abcdef}\\' + 'a'.repeat(9000) })
  ]
  for (const text of broken) {
    for (const role of ROLES) assert.equal(root(role, { ...base, AI_STATUS_DECK_LOCAL_ROOTS: text }), null, `${role} <- ${text.slice(0, 60)}`)
  }
  const pinned = '\\\\?\\Volume{01234567-89ab-cdef-0123-456789abcdef}\\test\\codex'
  const env = { ...base, AI_STATUS_DECK_LOCAL_ROOTS: JSON.stringify({ schema: 1, codex: pinned }) }
  assert.equal(root('codex', env), pinned, 'a valid explicit value wins')
  assert.equal(root('gemini', env), null, 'a role missing from an explicit value is not defaulted')
})

test('TC-Z05 unsafe base variables are refused lexically (no file-system call)', { skip: !win }, (t) => {
  const denied = () => {
    throw new Error('unexpected file-system call')
  }
  t.mock.method(fs, 'lstatSync', denied)
  t.mock.method(fs, 'realpathSync', denied)
  const unsafe = [
    '\\\\srv\\share\\Local',
    '//srv/share/Local',
    '\\\\?\\C:\\Users\\x\\Local',
    '\\\\.\\C:\\Users\\x\\Local',
    'AppData\\Local',
    'C:Users\\x',
    '\\Users\\x',
    'C:\\',
    'C:/',
    'C:\\Users\\x\\..\\..\\Windows',
    'C:\\Users\\.\\x',
    'C:\\Users\\x\0y',
    'C:\\' + 'a'.repeat(1100),
    ''
  ]
  for (const v of unsafe) {
    assert.equal(root('deck', { LOCALAPPDATA: v }), null, `LOCALAPPDATA ${JSON.stringify(v.slice(0, 40))}`)
    assert.equal(root('codex', { USERPROFILE: v }), null, `USERPROFILE ${JSON.stringify(v.slice(0, 40))}`)
  }
})

// ---------- runtime boundary on default roots ----------

test('TC-Z06 a default deck root that is (or sits below) a junction is refused at read time', { skip: !win }, (t) => {
  const dir = tempDir('zc-')
  try {
    const real = path.join(dir, 'real')
    fs.mkdirSync(path.join(real, 'AIStatusDeck'), { recursive: true })
    fs.writeFileSync(path.join(real, 'AIStatusDeck', STATE_FILE), JSON.stringify({ ...STATE_SCHEMA, heartbeat_at: new Date().toISOString(), projects: [] }))
    const local = path.join(dir, 'Local')
    fs.mkdirSync(local)
    if (!junction(path.join(real, 'AIStatusDeck'), path.join(local, 'AIStatusDeck'), t)) return
    const env1 = { LOCALAPPDATA: local }
    const d1 = deckLocation(env1)
    assert.ok(d1.dir, 'default root derived')
    assert.equal(readDeckState(path.join(d1.dir, STATE_FILE), Date.now(), { root: d1.root }).reason, 'reparse_point', 'deck folder is a junction')
    const env2 = { LOCALAPPDATA: path.join(dir, 'LocalLink') }
    if (!junction(real, env2.LOCALAPPDATA, t)) return
    const d2 = deckLocation(env2)
    assert.equal(readDeckState(path.join(d2.dir, STATE_FILE), Date.now(), { root: d2.root }).reason, 'reparse_point', 'LOCALAPPDATA itself is a junction')
  } finally {
    rmrf(dir)
  }
})

test('TC-Z07 zero-config end to end: state.json and all three usage sources are read from the default roots', { skip: !win }, async () => {
  const dir = tempDir('zc-')
  try {
    const now = Date.now()
    const iso = new Date(now - MIN).toISOString()
    const local = path.join(dir, 'Local')
    const up = path.join(dir, 'profile')
    const deck = path.join(local, 'AIStatusDeck')
    fs.mkdirSync(deck, { recursive: true })
    fs.writeFileSync(path.join(deck, STATE_FILE), JSON.stringify({ ...STATE_SCHEMA, heartbeat_at: new Date(now - 1000).toISOString(), projects: [] }))
    fs.writeFileSync(
      path.join(deck, CLAUDE_MIRROR_FILE),
      JSON.stringify({ schema: 1, source: 'claude-statusline', written_at: iso, windows: { '5h': { used_pct: 10, resets_at: sec(now + HOUR), captured_at: iso }, '7d': { used_pct: 20, resets_at: sec(now + DAY), captured_at: iso } } })
    )
    const d = new Date(now)
    const day = path.join(up, '.codex', 'sessions', String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'))
    fs.mkdirSync(day, { recursive: true })
    const meta = JSON.stringify({ timestamp: new Date(now - 2 * MIN).toISOString(), type: 'session_meta', payload: { creator_account_id: 'acct-z' } })
    const tok = JSON.stringify({
      timestamp: iso,
      type: 'event_msg',
      payload: { type: 'token_count', rate_limits: { limit_id: 'codex', primary: { used_percent: 30, window_minutes: 300, resets_at: sec(now + HOUR) }, secondary: { used_percent: 40, window_minutes: 10080, resets_at: sec(now + DAY) } } }
    })
    fs.writeFileSync(path.join(day, 'rollout-z.jsonl'), `${meta}\n${tok}\n`)
    const mirror = path.join(up, '.gemini', 'antigravity-cli', 'quota-mirror')
    fs.mkdirSync(mirror, { recursive: true })
    fs.writeFileSync(
      path.join(mirror, 'quota-snapshot.json'),
      JSON.stringify({ schema: 1, captured_at: iso, quota: { 'gemini-5h': { remaining_fraction: 0.5, reset_time: new Date(now + HOUR).toISOString() }, 'gemini-weekly': { remaining_fraction: 0.6, reset_time: new Date(now + DAY).toISOString() } } })
    )
    const env = { LOCALAPPDATA: local, USERPROFILE: up }
    const loc = deckLocation(env)
    assert.equal(loc.dir, deck)
    const st = readDeckState(path.join(loc.dir, STATE_FILE), now, { root: loc.root })
    assert.equal(st.connected, true, st.reason)
    const all = await readAllUsage({ env, now })
    for (const p of ['claude', 'codex', 'gemini']) {
      assert.equal(all[p].error, undefined, `${p}: ${all[p].error}`)
      assert.equal(all[p].windows['5h'].state, 'ok', p)
    }
    assert.equal(all.codex.windows['5h'].used_pct, 30)
    assert.equal(Math.round(all.gemini.windows['7d'].remaining_pct), 60)
  } finally {
    rmrf(dir)
  }
})

test('TC-Z08 watchJson(localOnly) accepts the zero-config deck root and still refuses unapproved drive paths without I/O', { skip: !win }, async () => {
  const dir = tempDir('zc-')
  const seen = []
  let w = null
  try {
    const local = path.join(dir, 'Local')
    const deck = path.join(local, 'AIStatusDeck')
    fs.mkdirSync(deck, { recursive: true })
    fs.writeFileSync(path.join(deck, STATE_FILE), JSON.stringify({ ...STATE_SCHEMA, heartbeat_at: new Date().toISOString(), projects: [] }))
    const env = { LOCALAPPDATA: local }
    const loc = deckLocation(env)
    w = af.watchJson(path.join(loc.dir, STATE_FILE), (r) => seen.push(r), { localOnly: true, env, pollMs: 50, readOptions: { ...STATE_SCHEMA, maxBytes: STATE_MAX_BYTES, root: loc.root } })
    assert.ok(await until(() => seen.length > 0, 2000))
    assert.equal(seen[0].ok, true, seen[0].code)
    w.close()
    w = null
    const other = []
    const spy = spyFs()
    const w2 = af.watchJson(path.join(dir, 'Other', STATE_FILE), (r) => other.push(r), { localOnly: true, env, fs: spy, pollMs: 10 })
    await new Promise((r) => setTimeout(r, 30))
    w2.close()
    assert.deepEqual(other.map((r) => r.code), ['unapproved_root'])
    assert.deepEqual(spy.calls, [])
  } finally {
    w?.close()
    rmrf(dir)
  }
})

// ---------- ensureTrustedDir (bridge folder creation) ----------

test('TC-Z09 ensureTrustedDir creates only the last folder (single non-recursive mkdir) and is a no-op when it exists', () => {
  assert.ok(has('ensureTrustedDir'), 'ensureTrustedDir exported')
  const dir = tempDir('zc-')
  try {
    const target = path.join(dir, 'AIStatusDeck')
    const a = wrapFs()
    assert.deepEqual(af.ensureTrustedDir(target, a.impl, { env: envFor(dir) }), { ok: true, created: true })
    assert.equal(a.mkdirCalls.length, 1)
    assert.equal(a.mkdirCalls[0].p, target)
    assert.ok(!a.mkdirCalls[0].opts || a.mkdirCalls[0].opts.recursive !== true, 'never recursive')
    assert.ok(fs.statSync(target).isDirectory())
    const b = wrapFs()
    assert.deepEqual(af.ensureTrustedDir(target, b.impl, { env: envFor(dir) }), { ok: true, created: false })
    assert.equal(b.mkdirCalls.length, 0)
    assert.deepEqual(fs.readdirSync(target), [])
  } finally {
    rmrf(dir)
  }
})

test('TC-Z10 missing parent: create_parent_missing, nothing created', () => {
  assert.ok(has('ensureTrustedDir'), 'ensureTrustedDir exported')
  const dir = tempDir('zc-')
  try {
    const a = wrapFs()
    const r = af.ensureTrustedDir(path.join(dir, 'Local', 'AIStatusDeck'), a.impl, { env: envFor(path.join(dir, 'Local')) })
    assert.deepEqual(r, { ok: false, code: 'create_parent_missing' })
    assert.equal(a.mkdirCalls.length, 0)
    assert.deepEqual(fs.readdirSync(dir), [])
  } finally {
    rmrf(dir)
  }
})

test('TC-Z11 parent or target junction: refused, no mkdir', { skip: !win }, (t) => {
  assert.ok(has('ensureTrustedDir'), 'ensureTrustedDir exported')
  const dir = tempDir('zc-')
  try {
    const real = path.join(dir, 'real')
    fs.mkdirSync(real)
    const link = path.join(dir, 'Local')
    if (!junction(real, link, t)) return
    const a = wrapFs()
    assert.deepEqual(af.ensureTrustedDir(path.join(link, 'AIStatusDeck'), a.impl), { ok: false, code: 'reparse_point' }, 'the first check visits the parent from the drive root down')
    assert.equal(a.mkdirCalls.length, 0)
    assert.deepEqual(fs.readdirSync(real), [])
    const b = wrapFs()
    assert.deepEqual(af.ensureTrustedDir(link, b.impl), { ok: false, code: 'reparse_point' })
    assert.equal(b.mkdirCalls.length, 0)
  } finally {
    rmrf(dir)
  }
})

test('TC-Z12 mkdir EACCES -> create_EACCES without throwing; EEXIST race -> re-checked and accepted', () => {
  assert.ok(has('ensureTrustedDir'), 'ensureTrustedDir exported')
  const dir = tempDir('zc-')
  try {
    const target = path.join(dir, 'AIStatusDeck')
    const denied = wrapFs({ mkdirSync: () => { throw Object.assign(new Error(`denied ${target}`), { code: 'EACCES' }) } })
    assert.deepEqual(af.ensureTrustedDir(target, denied.impl, { env: envFor(dir) }), { ok: false, code: 'create_EACCES' })
    assert.equal(fs.existsSync(target), false)
    const race = wrapFs({
      mkdirSync: (p) => {
        fs.mkdirSync(p)
        throw Object.assign(new Error('exists'), { code: 'EEXIST' })
      }
    })
    const r = af.ensureTrustedDir(target, race.impl, { env: envFor(dir) })
    assert.equal(r.ok, true, r.code)
  } finally {
    rmrf(dir)
  }
})

test('TC-Z13 the new folder is re-checked before use: a reparse point after mkdir -> create_verify_reparse_point', () => {
  assert.ok(has('ensureTrustedDir'), 'ensureTrustedDir exported')
  const dir = tempDir('zc-')
  try {
    const target = path.join(dir, 'AIStatusDeck')
    let made = false
    const w = wrapFs({
      mkdirSync: (p) => {
        fs.mkdirSync(p)
        made = true
      },
      lstatSync: (p, o) => {
        const st = fs.lstatSync(p, o)
        if (made && path.resolve(p) === target) return Object.assign(Object.create(Object.getPrototypeOf(st)), st, { isSymbolicLink: () => true })
        return st
      }
    })
    assert.deepEqual(af.ensureTrustedDir(target, w.impl, { env: envFor(dir) }), { ok: false, code: 'create_verify_reparse_point' })
  } finally {
    rmrf(dir)
  }
})

test('TC-Z14 target exists as a file: not_dir, unchanged', () => {
  assert.ok(has('ensureTrustedDir'), 'ensureTrustedDir exported')
  const dir = tempDir('zc-')
  try {
    const target = path.join(dir, 'AIStatusDeck')
    fs.writeFileSync(target, 'x')
    const a = wrapFs()
    assert.deepEqual(af.ensureTrustedDir(target, a.impl), { ok: false, code: 'not_dir' })
    assert.equal(a.mkdirCalls.length, 0)
    assert.equal(fs.readFileSync(target, 'utf8'), 'x')
  } finally {
    rmrf(dir)
  }
})

test('TC-Z15 UNC and relative targets are refused before any I/O', { skip: !win }, () => {
  assert.ok(has('ensureTrustedDir'), 'ensureTrustedDir exported')
  for (const [p, code] of [['\\\\srv\\share\\AIStatusDeck', 'unc_path'], ['AIStatusDeck', 'not_absolute'], ['C:AIStatusDeck', 'not_absolute']]) {
    const spy = spyFs()
    assert.deepEqual(af.ensureTrustedDir(p, spy), { ok: false, code })
    assert.deepEqual(spy.calls, [])
  }
})

// ---------- parity and static checks ----------

test('TC-Z16 default segments match init-deck-dir.ps1; no recursive folder creation in core/ or bridge/src/; worker uses ensureTrustedDir', () => {
  const ps = fs.readFileSync(path.join(ROOT, 'tools', 'init-deck-dir.ps1'), 'utf8')
  assert.match(ps, /Join-Path \$env:LOCALAPPDATA 'AIStatusDeck'/)
  assert.match(ps, /Join-Path \$env:USERPROFILE '\.claude'/)
  assert.match(ps, /Join-Path \$env:USERPROFILE '\.codex'/)
  assert.match(ps, /Join-Path \$env:USERPROFILE '\.gemini\\antigravity-cli\\quota-mirror'/)
  assert.ok(af.DEFAULT_LOCAL_ROOTS, 'DEFAULT_LOCAL_ROOTS exported')
  assert.deepEqual(af.DEFAULT_LOCAL_ROOTS, {
    deck: ['LOCALAPPDATA', 'AIStatusDeck'],
    claude: ['USERPROFILE', '.claude'],
    codex: ['USERPROFILE', '.codex'],
    gemini: ['USERPROFILE', '.gemini', 'antigravity-cli', 'quota-mirror']
  })
  for (const d of ['core', path.join('bridge', 'src')]) {
    for (const f of fs.readdirSync(path.join(ROOT, d)).filter((n) => /\.(mjs|ts)$/.test(n) && !/\.test\./.test(n))) {
      const src = fs.readFileSync(path.join(ROOT, d, f), 'utf8')
      assert.ok(!/mkdirSync\([^)]*recursive/.test(src) && !/recursive:\s*true/.test(src), `${d}/${f}: no recursive folder creation`)
    }
  }
  const worker = fs.readFileSync(path.join(ROOT, 'bridge', 'src', 'worker.mjs'), 'utf8')
  assert.match(worker, /ensureTrustedDir\(/)
})

test('TC-Z17 LIVE (read-only): default roots from the real LOCALAPPDATA/USERPROFILE, codes only, nothing created', { skip: !win }, async (t) => {
  const env = { LOCALAPPDATA: process.env.LOCALAPPDATA, USERPROFILE: process.env.USERPROFILE }
  if (!env.LOCALAPPDATA || !env.USERPROFILE) return t.skip('no LOCALAPPDATA/USERPROFILE')
  const roots = Object.fromEntries(ROLES.map((r) => [r, root(r, env)]))
  if (!roots.deck) return t.skip('no default roots (implementation missing)')
  const existed = Object.fromEntries(ROLES.map((r) => [r, fs.existsSync(roots[r])]))
  const deckState = path.join(roots.deck, STATE_FILE)
  const before = fs.existsSync(deckState) ? fs.statSync(deckState).mtimeMs : null
  const codes = Object.fromEntries(ROLES.map((r) => {
    const c = af.checkTrustedPath(roots[r], roots[r])
    return [r, c.ok ? (c.leaf ? 'ok' : 'ok_missing') : c.code]
  }))
  const usage = await readAllUsage({ env, now: Date.now() })
  const summary = Object.fromEntries(Object.entries(usage).map(([k, v]) => [k, `${v.error ?? 'ok'}:${v.windows['5h'].state}/${v.windows['7d'].state}`]))
  assertNoPathValues(assert, { codes, summary })
  for (const r of ROLES) assert.equal(fs.existsSync(roots[r]), existed[r], `${r}: existence unchanged`)
  if (before !== null) assert.ok(fs.statSync(deckState).mtimeMs >= before, 'read-only (the live bridge may refresh it)')
  t.diagnostic(`live default roots: ${JSON.stringify(codes)} usage: ${JSON.stringify(summary)}`)
})

// ---------- X15: zero-config documentation ----------

test('TC-X15 PHASE1_SETUP.md is zero-config first: two steps, no script/env/reboot, defaults table, advanced options with fail-closed note; README links it', () => {
  const md = fs.readFileSync(path.join(ROOT, 'docs', 'PHASE1_SETUP.md'), 'utf8')
  const steps = [...md.matchAll(/^## (\d)\. (.+)$/gm)]
  assert.equal(steps.length, 2, 'two numbered steps')
  assert.match(steps[0][2], /Orca 브리지/)
  assert.match(steps[1][2], /Stream Deck 플러그인/)
  const intro = md.slice(0, steps[0].index)
  for (const s of ['무설정', '환경변수', '재부팅', '%LOCALAPPDATA%\\AIStatusDeck', '%USERPROFILE%\\.codex', '%USERPROFILE%\\.gemini\\antigravity-cli\\quota-mirror']) assert.ok(intro.includes(s), `intro mentions ${s}`)
  assert.match(intro, /불필요|필요 없/)
  const basic = md.slice(steps[0].index, md.indexOf('## 고급'))
  assert.ok(md.indexOf('## 고급') > steps[1].index, 'advanced options come after the two steps')
  for (const s of ['init-deck-dir.ps1', 'deck-env.ps1', 'AI_STATUS_DECK_LOCAL_ROOTS']) {
    assert.ok(!basic.includes(s), `basic steps do not need ${s}`)
    assert.ok(md.slice(md.indexOf('## 고급')).includes(s), `advanced options mention ${s}`)
  }
  assert.match(md.slice(md.indexOf('## 고급')), /fail-closed|기본 경로로 (돌아가지|폴백하지) 않/)
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8')
  assert.match(readme, /무설정/)
  assert.match(readme, /PHASE1_SETUP\.md/)
})

// ---------- ZR: review fixes (fixed drive, single deck location, zero-config Claude mirror) ----------

const SYS = win ? af.systemDrive?.(process.env) ?? String(process.env.SystemRoot || 'C:')[0].toUpperCase() : null
/** Two drive letters that are not the Windows system drive (network/subst/removable stand-ins). */
const OTHER = ['Q', 'Z', 'R'].filter((l) => l !== SYS).slice(0, 2)
const fn = (name) => {
  assert.equal(typeof af[name], 'function', `${name} exported`)
  return af[name]
}

/** Orca 1.4.x plugin host allowlist (`ktc` in plugin-host-entry): the only variables a bridge worker gets. */
const ORCA_HOST_ENV = 'PATH.HOME.USERPROFILE.USER.LOGNAME.USERNAME.LANG.LC_ALL.LC_CTYPE.TZ.TMPDIR.TEMP.TMP.XDG_RUNTIME_DIR.DBUS_SESSION_BUS_ADDRESS.SSH_AUTH_SOCK.SYSTEMROOT.SYSTEMDRIVE.WINDIR.COMSPEC.PATHEXT.PROCESSOR_ARCHITECTURE.NUMBER_OF_PROCESSORS.APPDATA.LOCALAPPDATA.ORCA_USER_DATA_PATH.NODE_EXTRA_CA_CERTS.NODE_USE_SYSTEM_CA.SSL_CERT_FILE.SSL_CERT_DIR'.split('.')
/** Same reduction as the host: upper-case lookup on Windows, SYSTEMROOT passed as SystemRoot, + two fixed values. */
function orcaHostEnv(src = process.env) {
  const upper = new Map(Object.entries(src).filter(([, v]) => typeof v === 'string').map(([k, v]) => [k.toUpperCase(), v]))
  const out = {}
  for (const k of ORCA_HOST_ENV) {
    const v = upper.get(k)
    if (v !== undefined) out[k === 'SYSTEMROOT' ? 'SystemRoot' : k] = v
  }
  out.GIT_TERMINAL_PROMPT = '0'
  out.ELECTRON_RUN_AS_NODE = '1'
  return out
}

test('TC-Z18 drive letters other than the Windows system drive and UNC paths are refused before any I/O, on every entry point', { skip: !win }, async () => {
  assert.equal(OTHER.length, 2)
  for (const L of OTHER) {
    const dir = `${L}:\\data\\AIStatusDeck`
    const file = `${dir}\\state.json`
    const expect = { ok: false, code: 'drive_not_fixed' }
    const spy = spyFs()
    assert.deepEqual(af.checkTrustedPath(file, dir, spy), expect, 'checkTrustedPath')
    assert.deepEqual(await af.checkTrustedPathAsync(file, dir, spy), expect, 'checkTrustedPathAsync')
    assert.deepEqual(af.openVerified(file, dir, { fs: spy }), expect, 'openVerified')
    assert.deepEqual(af.readJsonSafe(file, { root: dir, fs: spy }), expect, 'readJsonSafe')
    assert.deepEqual(af.writeJsonAtomic(file, { a: 1 }, { root: dir, fs: spy }), expect, 'writeJsonAtomic')
    assert.deepEqual(af.ensureTrustedDir(dir, spy, { env: { ...process.env, LOCALAPPDATA: `${L}:\\data` } }), expect, 'ensureTrustedDir')
    const seen = []
    const w = af.watchJson(file, (r) => seen.push(r), { fs: spy, pollMs: 10, debounceMs: 1 })
    await new Promise((r) => setTimeout(r, 40))
    w.close()
    assert.deepEqual([...new Set(seen.map((r) => r.code))], ['drive_not_fixed'], 'watchJson reports the code')
    assert.deepEqual(spy.calls, [], `${L}: no file-system call at all (no lstat, realpath, mkdir or watch)`)
  }
  const unc = spyFs()
  assert.deepEqual(af.checkTrustedPath('\\\\srv\\share\\d\\state.json', '\\\\srv\\share\\d', unc), { ok: false, code: 'unc_path' })
  assert.deepEqual(unc.calls, [])
})

test('TC-Z19 systemDrive: SystemDrive/SystemRoot/windir values that exist must agree (names case-insensitive); a contradiction refuses before I/O', () => {
  const sd = fn('systemDrive')
  assert.equal(sd({ SystemDrive: 'C:' }), 'C')
  assert.equal(sd({ systemroot: 'c:\\Windows' }), 'C')
  assert.equal(sd({ WINDIR: 'C:\\WINDOWS', SYSTEMDRIVE: 'C:', SystemRoot: 'C:\\WINDOWS' }), 'C')
  assert.equal(sd({ SystemRoot: 'D:\\Win', PATH: 'x' }), 'D', 'only one variable is enough')
  assert.equal(sd({ SystemDrive: '', SystemRoot: 'C:\\Windows' }), 'C', 'an empty value counts as unset')
  for (const bad of [
    { SystemDrive: 'C:', windir: 'D:\\Windows' },
    { SystemDrive: 'C:', SYSTEMDRIVE: 'D:' },
    { SystemDrive: 'C' },
    { SystemDrive: 'C:\\' },
    { SystemRoot: '\\\\srv\\share\\Windows' },
    { SystemRoot: 'C:\\' },
    { SystemRoot: 'C:\\Windows\\..\\x' },
    { SystemRoot: 'Windows' },
    { windir: 5 },
    {},
    null
  ]) assert.equal(sd(bad), null, JSON.stringify(bad))
  if (!win) return
  const spy = spyFs()
  const env = { SystemDrive: 'C:', SystemRoot: 'D:\\Windows' }
  assert.deepEqual(af.checkTrustedPath('C:\\x\\f.json', 'C:\\x', spy, { env }), { ok: false, code: 'system_drive_unknown' })
  assert.deepEqual(af.checkTrustedPath('C:\\x\\f.json', 'C:\\x', spy, { env: { PATH: 'x' } }), { ok: false, code: 'system_drive_unknown' })
  assert.deepEqual(spy.calls, [])
})

test('TC-Z20 Orca host reduced environment: the system drive is known and <LOCALAPPDATA>\\AIStatusDeck is created and written by the bridge code', { skip: !win }, () => {
  const sd = fn('systemDrive')
  const live = orcaHostEnv()
  assert.ok(Object.keys(live).every((k) => [...ORCA_HOST_ENV, 'SystemRoot', 'GIT_TERMINAL_PROMPT', 'ELECTRON_RUN_AS_NODE'].includes(k)), 'only allowlisted names')
  assert.equal(sd(live), String(process.env.SystemRoot)[0].toUpperCase(), 'system drive from the host-passed variables')
  // read-only live check of the real LOCALAPPDATA under the reduced environment (nothing created)
  const deckReal = af.defaultLocalRoot('deck', live)
  assert.ok(deckReal, 'default deck root derived from the reduced env')
  const existed = fs.existsSync(deckReal)
  const parentCheck = af.checkTrustedPath(live.LOCALAPPDATA, live.LOCALAPPDATA, fs, { env: live })
  assert.equal(parentCheck.ok, true, parentCheck.code)
  assert.equal(fs.existsSync(deckReal), existed, 'real deck folder existence unchanged')
  // temp LOCALAPPDATA on the system drive, everything else exactly what the host passes
  const dir = tempDir('orca-env-')
  try {
    const env = { ...live, LOCALAPPDATA: dir }
    const out = bridgeDeckDir(env)
    assert.equal(out, path.join(dir, 'AIStatusDeck'))
    assert.deepEqual(bridgeAf.ensureTrustedDir(out, fs, { env }), { ok: true, created: true })
    const now = Date.now()
    assert.deepEqual(bridgeAf.writeJsonAtomic(path.join(out, STATE_FILE), { ...STATE_SCHEMA, heartbeat_at: new Date(now).toISOString(), projects: [] }, { root: out, env }), { ok: true })
    assert.deepEqual(fs.readdirSync(out), [STATE_FILE])
    const st = readDeckState(path.join(deckLocation(env).dir, STATE_FILE), now, { root: deckLocation(env).root })
    assert.equal(st.connected, true, st.reason)
  } finally {
    rmrf(dir)
  }
})

test('TC-Z21 after the lexical gate the drive root must be on the same volume as SystemRoot (mock), a real system-drive folder passes', { skip: !win }, () => {
  const dir = tempDir('vol-')
  try {
    const file = path.join(dir, 'f.json')
    fs.writeFileSync(file, '{}')
    const driveRoot = path.parse(dir).root
    const mock = {
      ...fs,
      lstatSync: (p, o) => {
        const st = fs.lstatSync(p, o)
        if (path.resolve(p) !== driveRoot) return st
        const dev = typeof st.dev === 'bigint' ? st.dev + 1n : st.dev + 1
        return Object.assign(Object.create(Object.getPrototypeOf(st)), st, { dev })
      }
    }
    assert.deepEqual(af.checkTrustedPath(file, dir, mock), { ok: false, code: 'drive_not_fixed' }, 'drive root on another volume than SystemRoot')
    const real = af.checkTrustedPath(file, dir)
    assert.equal(real.ok, true, real.code)
    assert.equal(af.readJsonSafe(file, { root: dir }).ok, true)
  } finally {
    rmrf(dir)
  }
})

test('TC-Z28 sync, async and bridge checks obtain system volume evidence before touching the target drive', { skip: !win }, async () => {
  const volume = 'C:\\'
  const sysRoot = path.join(volume, 'Windows')
  const dir = path.join(volume, 'test', 'AIStatusDeck')
  const calls = []
  const stat = (p) => {
    calls.push(p)
    return { dev: 1, isDirectory: () => true, isSymbolicLink: () => false }
  }
  const fake = {
    lstatSync: stat,
    realpathSync: { native: (p) => p },
    promises: { lstat: async (p) => stat(p), realpath: async (p) => p }
  }
  for (const check of [af.checkTrustedPath, af.checkTrustedPathAsync, bridgeAf.checkTrustedPath, bridgeAf.checkTrustedPathAsync]) {
    calls.length = 0
    assert.deepEqual(await check(dir, dir, fake, { env: { SystemDrive: 'C:', SystemRoot: '', windir: '' } }), { ok: false, code: 'system_drive_unknown' })
    assert.deepEqual(calls, [])
    for (const denied of [() => { throw Object.assign(new Error('unavailable'), { code: 'ENOENT' }) }, () => ({ ...stat(sysRoot), dev: 0 })]) {
      calls.length = 0
      const missing = (p) => {
        assert.equal(p, sysRoot)
        return denied()
      }
      const unconfirmed = { ...fake, lstatSync: missing, promises: { ...fake.promises, lstat: async (p) => missing(p) } }
      assert.deepEqual(await check(dir, dir, unconfirmed, { env: { SystemRoot: sysRoot } }), { ok: false, code: 'system_drive_unknown' })
      assert.ok(calls.every((p) => p === sysRoot))
    }
    calls.length = 0
    assert.equal((await check(dir, dir, fake, { env: { WINDIR: sysRoot } })).ok, true)
    assert.deepEqual(calls.slice(0, 2), [sysRoot, volume])
  }
})

test('TC-Z22 ensureTrustedDir creates only the zero-config deck root; any other drive-letter folder is refused without mkdir', { skip: !win }, () => {
  const dir = tempDir('only-default-')
  try {
    const other = wrapFs()
    assert.deepEqual(af.ensureTrustedDir(path.join(dir, 'Elsewhere'), other.impl, { env: envFor(dir) }), { ok: false, code: 'create_not_default_root' })
    assert.equal(other.mkdirCalls.length, 0)
    const noLocal = wrapFs()
    const env = envFor(dir)
    delete env.LOCALAPPDATA
    assert.deepEqual(af.ensureTrustedDir(path.join(dir, 'AIStatusDeck'), noLocal.impl, { env }), { ok: false, code: 'create_not_default_root' })
    assert.equal(noLocal.mkdirCalls.length, 0)
    assert.deepEqual(fs.readdirSync(dir), [])
    const ok = wrapFs()
    assert.deepEqual(af.ensureTrustedDir(path.join(dir, 'AIStatusDeck'), ok.impl, { env: envFor(dir) }), { ok: true, created: true })
    fs.mkdirSync(path.join(dir, 'Existing'))
    assert.deepEqual(af.ensureTrustedDir(path.join(dir, 'Existing'), wrapFs().impl, { env: envFor(dir) }), { ok: true, created: false }, 'an existing folder is only checked')
  } finally {
    rmrf(dir)
  }
})

test('TC-Z23 a new folder on another volume than its parent (mock) is refused: create_verify_volume', { skip: !win }, () => {
  const dir = tempDir('newvol-')
  try {
    const target = path.join(dir, 'AIStatusDeck')
    let made = false
    const w = wrapFs({
      mkdirSync: (p) => {
        fs.mkdirSync(p)
        made = true
      },
      lstatSync: (p, o) => {
        const st = fs.lstatSync(p, o)
        if (!made || path.resolve(p) !== target) return st
        const dev = typeof st.dev === 'bigint' ? st.dev + 1n : st.dev + 1
        return Object.assign(Object.create(Object.getPrototypeOf(st)), st, { dev })
      }
    })
    assert.deepEqual(af.ensureTrustedDir(target, w.impl, { env: envFor(dir) }), { ok: false, code: 'create_verify_volume' })
  } finally {
    rmrf(dir)
  }
})

test('TC-Z24 writeJsonAtomic re-checks the folder identity right before rename and the temp file volume on its handle', () => {
  const dir = tempDir('swap-')
  try {
    const file = path.join(dir, 'state.json')
    fs.writeFileSync(file, '{"old":true}')
    const norm = (p) => path.resolve(String(p)).toLowerCase()
    let dirIds = 0
    const swapped = {
      ...fs,
      lstatSync: (p, o) => {
        const st = fs.lstatSync(p, o)
        if (o?.bigint && norm(p) === norm(dir) && ++dirIds >= 2) return Object.assign(Object.create(Object.getPrototypeOf(st)), st, { ino: st.ino + 1n })
        return st
      }
    }
    assert.deepEqual(af.writeJsonAtomic(file, { v: 1 }, { root: dir, fs: swapped }), { ok: false, code: 'changed' })
    assert.ok(dirIds >= 2, 'folder identity read twice (check, then right before rename)')
    assert.deepEqual(fs.readdirSync(dir), ['state.json'], 'temp file removed')
    assert.equal(fs.readFileSync(file, 'utf8'), '{"old":true}')
    const otherVolume = {
      ...fs,
      fstatSync: (fd, o) => {
        const st = fs.fstatSync(fd, o)
        if (!o?.bigint) return st
        return Object.assign(Object.create(Object.getPrototypeOf(st)), st, { dev: st.dev + 1n })
      }
    }
    assert.deepEqual(af.writeJsonAtomic(file, { v: 2 }, { root: dir, fs: otherVolume }), { ok: false, code: 'outside_root' })
    assert.deepEqual(fs.readdirSync(dir), ['state.json'])
    assert.equal(fs.readFileSync(file, 'utf8'), '{"old":true}')
    assert.deepEqual(af.writeJsonAtomic(file, { v: 3 }, { root: dir }), { ok: true }, 'the real file system passes')
  } finally {
    rmrf(dir)
  }
})

test('TC-Z29 EPERM followed by a changed folder ID stops before the second rename and removes the temp file', () => {
  const dir = tempDir('retry-dir-')
  try {
    const file = path.join(dir, 'state.json')
    fs.writeFileSync(file, '{"old":true}')
    for (const key of ['ino', 'dev']) {
      let attempts = 0
      const swapped = {
        ...fs,
        lstatSync(p, opts) {
          const st = fs.lstatSync(p, opts)
          if (!attempts || !opts?.bigint || p !== dir) return st
          return Object.assign(st, { [key]: st[key] + 1n })
        },
        renameSync(from, to) {
          if (++attempts === 1) throw Object.assign(new Error('busy'), { code: 'EPERM' })
          return fs.renameSync(from, to)
        }
      }
      assert.deepEqual(af.writeJsonAtomic(file, { next: true }, { fs: swapped, retryDelayMs: 0 }), { ok: false, code: 'changed' }, key)
      assert.equal(attempts, 1)
      assert.deepEqual(fs.readdirSync(dir), ['state.json'])
      assert.equal(fs.readFileSync(file, 'utf8'), '{"old":true}')
    }
  } finally {
    rmrf(dir)
  }
})

test('TC-Z25 core, bridge and deck readers accept a GUID alias of the default directory and reject another GUID with the same suffix', { skip: !win }, () => {
  const local = tempDir('deck-identity-')
  try {
    const base = envFor(local)
    const dec = path.join(local, 'AIStatusDeck')
    fs.mkdirSync(dec)
    const same = fixtureVolumePath(dec)
    const otherGuid = same.replace(/\{[0-9a-f]/i, (value) => value === '{0' ? '{1' : '{0')
    const custom = fixtureVolumePath(path.join(local, 'custom'))
    const cfg = (deck) => JSON.stringify({ schema: 1, deck })
    const cases = [
      ['zero-config', base, dec, null],
      ['explicit = default', { ...base, AI_STATUS_DECK_LOCAL_ROOTS: cfg(same) }, same, null],
      ['explicit = default (case)', { ...base, AI_STATUS_DECK_LOCAL_ROOTS: cfg(same.toLowerCase()) }, same.toLowerCase(), null],
      ['same suffix on another GUID', { ...base, AI_STATUS_DECK_LOCAL_ROOTS: cfg(otherGuid) }, null, 'deck_not_default'],
      ['custom deck', { ...base, AI_STATUS_DECK_LOCAL_ROOTS: cfg(custom) }, null, 'deck_not_default'],
      ['unsafe local', { ...base, LOCALAPPDATA: '\\\\srv\\share', AI_STATUS_DECK_LOCAL_ROOTS: cfg(custom) }, null, 'deck_not_default'],
      ['isolated', { AI_STATUS_DECK_LOCAL_ROOTS: cfg(custom) }, custom, null],
      ['broken', { ...base, AI_STATUS_DECK_LOCAL_ROOTS: '{x' }, null, null]
    ]
    for (const [name, env, want, code] of cases) {
      assert.equal(af.approvedLocalRoot('deck', env), want, name + ': core')
      assert.equal(bridgeAf.approvedLocalRoot('deck', env), want, name + ': bridge copy')
      assert.equal(bridgeDeckDir(env), want, name + ': bridge deckDir')
      assert.equal(deckLocation(env).dir, want, name + ': Stream Deck deckLocation')
      const { file } = claudeLocation(env)
      assert.equal(file === null ? null : path.dirname(file), want, name + ': Claude reader')
      assert.equal(af.deckRootProblem(env), code, name + ': deckRootProblem')
    }
  } finally {
    rmrf(local)
  }
})

test('TC-Z26 defaultMirrorRoots: zero-config Claude mirror roots only when the variable is unset/blank and both bases are safe system-drive paths', { skip: !win }, () => {
  assert.equal(typeof patchMod.defaultMirrorRoots, 'function', 'defaultMirrorRoots exported')
  const d = patchMod.defaultMirrorRoots
  const sys = { SystemRoot: 'C:\\Windows' }
  const base = { ...sys, USERPROFILE: 'C:\\Users\\someone', LOCALAPPDATA: 'C:\\Users\\someone\\AppData\\Local' }
  const want = { claude: 'C:\\Users\\someone\\.claude', deck: 'C:\\Users\\someone\\AppData\\Local\\AIStatusDeck' }
  for (const v of [undefined, '', '  ']) assert.deepEqual(d(v === undefined ? base : { ...base, AI_STATUS_DECK_LOCAL_ROOTS: v }), want, JSON.stringify(v))
  for (const bad of [
    { ...base, AI_STATUS_DECK_LOCAL_ROOTS: '{"schema":1}' },
    { ...base, USERPROFILE: 'D:\\Users\\someone' },
    { ...base, LOCALAPPDATA: 'Z:\\Local' },
    { ...base, LOCALAPPDATA: '\\\\srv\\share\\Local' },
    { ...base, USERPROFILE: 'Users\\someone' },
    { ...base, USERPROFILE: 'C:\\Users\\..\\Windows' },
    { ...base, LOCALAPPDATA: 'C:\\' },
    { ...base, SystemRoot: undefined },
    { ...base, SystemRoot: undefined, SystemDrive: 'C:' },
    { ...base, SystemDrive: 'D:' },
    { USERPROFILE: base.USERPROFILE, ...sys },
    { LOCALAPPDATA: base.LOCALAPPDATA, ...sys }
  ]) assert.equal(d(bad), null, JSON.stringify(bad).slice(0, 120))
})

const MINI_STATUSLINE = [
  "'use strict';",
  "const fs = require('fs');",
  "const path = require('path');",
  '(async () => {',
  '  let data = {};',
  '  data = JSON.parse(process.argv[2]);',
  '  const printed = new Promise((r) => process.stdout.write("line", r));',
  '  const orcaP = Promise.resolve();',
  '  await Promise.all([printed, orcaP]);',
  '  process.exit(0);',
  '})().catch(() => {});',
  ''
].join('\n')

test('TC-Z30 patched statusLine refuses a configured custom deck and accepts the default via its GUID alias', { skip: !win }, () => {
  const dir = tempDir('mirror-deck-')
  try {
    const home = path.join(dir, 'home')
    const claude = path.join(home, '.claude')
    const deck = path.join(dir, 'AIStatusDeck')
    const custom = path.join(dir, 'custom')
    fs.mkdirSync(claude, { recursive: true })
    fs.mkdirSync(deck)
    fs.mkdirSync(custom)
    fs.copyFileSync(path.join(ROOT, 'integrations', 'claude-statusline', 'ai-status-deck-usage-mirror.mjs'), path.join(claude, 'ai-status-deck-usage-mirror.mjs'))
    const script = path.join(dir, 'statusline.cjs')
    fs.writeFileSync(script, patchMod.patchStatusline(MINI_STATUSLINE).patched)
    const input = JSON.stringify({ rate_limits: { five_hour: { used_percentage: 12, resets_at: sec(Date.now() + HOUR) } } })
    const run = (p) => {
      const config = JSON.stringify({ schema: 1, claude: fixtureVolumePath(claude), deck: fixtureVolumePath(p) })
      const env = { ...envFor(dir), USERPROFILE: home, AI_STATUS_DECK_LOCAL_ROOTS: config }
      const r = spawnSync(process.execPath, [script, input], { env, encoding: 'utf8', timeout: 20_000, windowsHide: true })
      assert.equal(r.status, 0)
      assert.equal(r.stdout, 'line')
    }
    run(custom)
    assert.deepEqual(fs.readdirSync(custom), [])
    assert.deepEqual(fs.readdirSync(deck), [])
    run(deck)
    assert.deepEqual(fs.readdirSync(deck), [CLAUDE_MIRROR_FILE])
  } finally {
    rmrf(dir)
  }
})

test('TC-Z27 zero-config Claude mirror: the patched statusLine writes claude-usage.json into <LOCALAPPDATA>\\AIStatusDeck; missing folder or broken config writes nothing', { skip: !win }, async () => {
  const MIRROR = path.join(ROOT, 'integrations', 'claude-statusline', 'ai-status-deck-usage-mirror.mjs')
  const mirror = await import(pathToFileURL(MIRROR).href)
  const spy = spyFs()
  const refused = await mirror.mirror({ rate_limits: { five_hour: { used_percentage: 1, resets_at: 4102444800 } } }, { dir: `${OTHER[0]}:\\x\\AIStatusDeck`, fs: spy })
  assert.deepEqual(refused, { wrote: false, reason: 'unsafe_path' })
  assert.deepEqual(spy.calls, [], 'the mirror refuses a non-system drive before any I/O')
  const dir = tempDir('zc-mirror-')
  try {
    fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"commonjs"}')
    const home = path.join(dir, 'home')
    const local = path.join(dir, 'Local')
    const deck = path.join(local, 'AIStatusDeck')
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true })
    fs.mkdirSync(local)
    fs.copyFileSync(MIRROR, path.join(home, '.claude', 'ai-status-deck-usage-mirror.mjs'))
    const script = path.join(dir, 'statusline.js')
    fs.writeFileSync(script, patchMod.patchStatusline(MINI_STATUSLINE).patched)
    const reset = Math.floor(Date.now() / 1000) + 3600
    const input = JSON.stringify({ session_id: 's', rate_limits: { five_hour: { used_percentage: 12, resets_at: reset }, seven_day: { used_percentage: 34, resets_at: reset + 86400 } } })
    const run = (extra) => {
      const env = { ...process.env, USERPROFILE: home, HOME: home, LOCALAPPDATA: local, ...extra }
      if (!('AI_STATUS_DECK_LOCAL_ROOTS' in extra)) delete env.AI_STATUS_DECK_LOCAL_ROOTS
      const r = spawnSync(process.execPath, [script, input], { env, encoding: 'utf8', timeout: 20_000, windowsHide: true })
      assert.equal(r.status, 0, r.stderr)
      assert.equal(r.stdout, 'line', 'statusLine output unchanged')
    }
    run({})
    assert.equal(fs.existsSync(deck), false, 'the mirror never creates the deck folder')
    fs.mkdirSync(deck)
    run({ AI_STATUS_DECK_LOCAL_ROOTS: '{broken' })
    assert.deepEqual(fs.readdirSync(deck), [], 'a broken explicit configuration is fail-closed (no fallback)')
    run({ AI_STATUS_DECK_LOCAL_ROOTS: '   ' })
    const snap = JSON.parse(fs.readFileSync(path.join(deck, CLAUDE_MIRROR_FILE), 'utf8'))
    assert.equal(snap.windows['5h'].used_pct, 12)
    assert.equal(snap.windows['7d'].used_pct, 34)
    assert.equal('session_id' in snap, false)
    const read = await readAllUsage({ env: { LOCALAPPDATA: local, USERPROFILE: home }, now: Date.now() })
    assert.equal(read.claude.error, undefined, read.claude.error)
    assert.equal(read.claude.windows['5h'].used_pct, 12)
  } finally {
    rmrf(dir)
  }
})

// ---------- X16..X19: documents ----------

const doc = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8')

test('TC-X16 the security boundary is stated: no child process, no network, default profile ACL trusted, init-deck-dir.ps1 optional', () => {
  for (const f of [['docs', 'PHASE1_SETUP.md'], ['docs', 'PLAN.md'], ['docs', 'specs', 'phase1', 'VERIFICATION.md']]) {
    const t = doc(...f)
    const name = f.at(-1)
    assert.match(t, /외부 프로세스\(`child_process`\) 0건/, `${name}: no child process`)
    assert.match(t, /외부 통신 0건/, `${name}: no network`)
    assert.match(t, /기본 ACL[^\n]*신뢰/, `${name}: default ACL trusted`)
    assert.match(t, /init-deck-dir\.ps1/, `${name}: optional hardening`)
  }
})

test('TC-X17 the Claude mirror scope: a statusLine line in Claude Code settings plus the mirror install, written to the default deck path without advanced A', () => {
  for (const f of [['docs', 'PHASE1_SETUP.md'], ['README.md']]) {
    const t = doc(...f)
    assert.match(t, /statusLine/, `${f.at(-1)} mentions statusLine`)
    assert.match(t, /1줄/, `${f.at(-1)}: one settings line`)
    assert.match(t, /settings\.json/, `${f.at(-1)}: Claude Code settings`)
  }
  const setup = doc('docs', 'PHASE1_SETUP.md')
  const b = setup.slice(setup.indexOf('## 고급 B'), setup.indexOf('## 고급 C'))
  assert.ok(b.length > 0)
  assert.ok(!/고급 A를 먼저/.test(b), 'advanced B no longer requires advanced A')
  assert.match(b, /%LOCALAPPDATA%\\AIStatusDeck/)
})

test('TC-X18 end users install the packaged .streamDeckPlugin by double-click; distributors build it with streamdeck pack; link is for developers', () => {
  const t = doc('docs', 'PHASE1_SETUP.md')
  const step2 = t.slice(t.indexOf('## 2.'), t.indexOf('## 고급'))
  assert.match(step2, /\.streamDeckPlugin/)
  assert.match(step2, /더블클릭/)
  assert.match(step2, /streamdeck pack/)
  assert.match(step2, /개발자/)
  const user = step2.indexOf('더블클릭')
  const link = step2.indexOf('streamdeck link')
  assert.ok(user >= 0 && link > user, 'the end-user path comes before the developer link')
})

test('TC-X19 PLAN.md and step 1 are current: bridge auto-creates the folder (optional ACL hardening); Orca API permissions vs trusted-worker OS access', () => {
  const plan = doc('docs', 'PLAN.md')
  assert.ok(!plan.includes('설치 단계(B-0)에서만 만듭니다'), 'old install-only folder sentence removed')
  assert.match(plan, /브리지[^\n]*자동[^\n]*생성|자동 생성[^\n]*브리지/)
  assert.match(plan, /선택[^\n]*ACL|ACL[^\n]*선택/)
  const t = doc('docs', 'PHASE1_SETUP.md')
  const step1 = t.slice(t.indexOf('## 1.'), t.indexOf('## 2.'))
  assert.match(step1, /trusted-worker/)
  assert.match(step1, /workspace:read/)
  assert.match(step1, /운영체제|OS 권한/)
  assert.match(step1, /state\.json/)
})
