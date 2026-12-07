// TC-L01..L13: Claude rate_limits parser, fail-open usage mirror, statusline-command.js patch and equivalence.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import crypto from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { claudeWindowsFromStatusline, readClaudeUsage } from '../core/claude.mjs'
import { patchStatusline, PATCH_MARKER, INSERTED_LINES } from '../integrations/claude-statusline/patch.mjs'
import { tempDir, rmrf, ROOT, MIN, HOUR, DAY, assertNoSensitiveKeys, fixtureVolumePath, spyFs } from './helpers.mjs'

const MIRROR_MJS = path.join(ROOT, 'integrations', 'claude-statusline', 'ai-status-deck-usage-mirror.mjs')
const MIRROR_NAME = 'ai-status-deck-usage-mirror.mjs'
const PATCH_MJS = path.join(ROOT, 'integrations', 'claude-statusline', 'patch.mjs')
const mirror = await import(pathToFileURL(MIRROR_MJS).href)

const NOW = Date.UTC(2026, 11, 3, 3, 0, 0)
const sec = (ms) => Math.floor(ms / 1000)
const payload = (rl) => ({
  session_id: 'sess-secret-123',
  transcript_path: 'C:\\Users\\someone\\.claude\\projects\\x\\t.jsonl',
  cwd: 'C:\\private\\repo',
  model: { id: 'claude-x', display_name: 'Claude X' },
  workspace: { current_dir: 'Z:\\definitely\\missing\\dir' },
  context_window: { used_percentage: 12 },
  ...(rl === undefined ? {} : { rate_limits: rl })
})
const RL = {
  five_hour: { used_percentage: 23.5, resets_at: sec(NOW + 2 * HOUR) },
  seven_day: { used_percentage: 41.2, resets_at: sec(NOW + 4 * DAY) },
  spend_limit: { used_percentage: 62.8, resets_at: sec(NOW + 20 * DAY), used_usd: 314.12, limit_usd: 500, period: 'monthly' }
}

function deckDir() {
  const dir = tempDir('claude-')
  const deck = path.join(dir, 'AIStatusDeck')
  fs.mkdirSync(deck)
  return { dir, deck, file: path.join(deck, mirror.FILE_NAME) }
}

test('TC-L01 parses rate_limits (epoch seconds) into 5h/7d windows; absent rate_limits -> null', () => {
  const w = claudeWindowsFromStatusline(payload(RL), NOW)
  assert.deepEqual(w['5h'], { used_pct: 23.5, resets_at: sec(NOW + 2 * HOUR) * 1000, captured_at: NOW })
  assert.equal(w['7d'].used_pct, 41.2)
  assert.equal(claudeWindowsFromStatusline(payload(undefined), NOW), null)
  assert.equal(claudeWindowsFromStatusline(payload({ seven_day: RL.seven_day }), NOW)['5h'], null)
})

test('TC-L02 mirror takes the parsed object, writes only whitelisted fields with a capture time per window', async () => {
  const { dir, deck, file } = deckDir()
  try {
    const r = await mirror.mirror(payload(RL), { dir: deck, now: NOW })
    assert.deepEqual(r, { wrote: true, reason: 'ok' })
    const text = fs.readFileSync(file, 'utf8')
    const snap = JSON.parse(text)
    assert.equal(snap.schema, 1)
    assert.equal(snap.source, 'claude-statusline')
    assert.deepEqual(Object.keys(snap).sort(), ['schema', 'source', 'windows', 'written_at'])
    assert.deepEqual(Object.keys(snap.windows).sort(), ['5h', '7d'])
    assert.deepEqual(snap.windows['5h'], { used_pct: 23.5, resets_at: sec(NOW + 2 * HOUR), captured_at: new Date(NOW).toISOString() })
    assertNoSensitiveKeys(assert, snap)
    for (const leak of ['sess-secret-123', 'someone', 'private', '314.12', 'Claude X']) assert.ok(!text.includes(leak), leak)
    assert.deepEqual(fs.readdirSync(deck), [mirror.FILE_NAME], 'no temp files left')
    const u = readClaudeUsage(file, NOW + MIN, { root: deck })
    assert.equal(u.windows['5h'].state, 'ok')
    assert.equal(u.windows['5h'].remaining_pct, 76, 'used 23.5 rounds to 24')
    assert.equal(u.raws['7d'].captured_at, NOW)
    // a string payload still works (CLI/tests), parsed once
    assert.equal((await mirror.mirror(JSON.stringify(payload(RL)), { dir: deck, now: NOW + 2 * MIN })).wrote, true)
  } finally {
    rmrf(dir)
  }
})

test('TC-L03 a window dropped after its reset is rebuilt from the previous file with only whitelisted fields and its own capture time', async () => {
  const { dir, deck, file } = deckDir()
  try {
    assert.equal((await mirror.mirror(payload(RL), { dir: deck, now: NOW })).wrote, true)
    assert.deepEqual(await mirror.mirror(payload(RL), { dir: deck, now: NOW + 30_000 }), { wrote: false, reason: 'unchanged' })
    assert.equal((await mirror.mirror(payload(RL), { dir: deck, now: NOW + 61_000 })).wrote, true, 'refresh after 60 s')

    // tamper with the previous file: extra fields must not be carried over
    const prev = JSON.parse(fs.readFileSync(file, 'utf8'))
    prev.windows['5h'].session_id = 'leak'
    prev.windows['5h'].note = 'x'
    prev.cwd = 'C:\\private'
    fs.writeFileSync(file, JSON.stringify(prev))

    const afterReset = NOW + 2 * HOUR + MIN
    const r = await mirror.mirror(payload({ seven_day: { ...RL.seven_day, used_percentage: 45 } }), { dir: deck, now: afterReset })
    assert.equal(r.wrote, true)
    const snap = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.deepEqual(Object.keys(snap.windows['5h']).sort(), ['captured_at', 'resets_at', 'used_pct'])
    assert.equal(snap.windows['5h'].resets_at, sec(NOW + 2 * HOUR), '5h carried from the previous snapshot')
    assert.equal(snap.windows['5h'].captured_at, new Date(NOW + 61_000).toISOString(), 'carried window keeps its own capture time')
    assert.equal(snap.windows['7d'].captured_at, new Date(afterReset).toISOString())
    assert.equal(snap.cwd, undefined)
    assert.ok(!JSON.stringify(snap).includes('leak'))
    assert.equal(readClaudeUsage(file, afterReset, { root: deck }).windows['5h'].state, 'reset')

    assert.deepEqual(await mirror.mirror(payload(undefined), { dir: deck, now: afterReset }), { wrote: false, reason: 'no_rate_limits' })
  } finally {
    rmrf(dir)
  }
})

test('TC-L04 mirror is fail-open: bad input, missing folder (never created), unsafe paths, locked target, oversized previous file', async () => {
  const { dir, deck, file } = deckDir()
  try {
    assert.equal((await mirror.mirror('{oops', { dir: deck, now: NOW })).reason, 'invalid_json')
    assert.equal((await mirror.mirror('', { dir: deck, now: NOW })).reason, 'empty')
    assert.equal((await mirror.mirror(undefined, { dir: deck, now: NOW })).reason, 'empty')
    assert.equal((await mirror.mirror({ rate_limits: { five_hour: { used_percentage: 'x' } } }, { dir: deck, now: NOW })).reason, 'no_rate_limits')

    const missing = path.join(dir, 'not-created')
    assert.deepEqual(await mirror.mirror(payload(RL), { dir: missing, now: NOW }), { wrote: false, reason: 'no_folder' })
    assert.equal(fs.existsSync(missing), false, 'the mirror never creates the folder')

    if (process.platform === 'win32') {
      for (const bad of ['\\\\server\\share\\deck', '\\\\?\\UNC\\s\\x', 'C:relative', 'relative\\dir']) {
        const spy = spyFs()
        assert.deepEqual(await mirror.mirror(payload(RL), { dir: bad, now: NOW, fs: spy }), { wrote: false, reason: 'unsafe_path' })
        assert.deepEqual(spy.calls, [], bad)
      }
      const asDir = (p, o) => fs.promises.lstat(p.toUpperCase().startsWith('Z:') ? ROOT : p, o)
      const fakeRemote = { ...fs, promises: { ...fs.promises, lstat: asDir, realpath: async () => '\\\\nas\\share\\deck' } }
      assert.equal((await mirror.mirror(payload(RL), { dir: 'Z:\\deck', now: NOW, fs: fakeRemote })).reason, 'unsafe_path')
    }

    const locked = path.join(dir, 'locked')
    fs.mkdirSync(path.join(locked, mirror.FILE_NAME), { recursive: true }) // target is a directory: rename fails
    const r2 = await mirror.mirror(payload(RL), { dir: locked, now: NOW })
    assert.equal(r2.wrote, false)
    assert.deepEqual(fs.readdirSync(locked), [mirror.FILE_NAME], 'temp file cleaned up after failure')

    fs.writeFileSync(file, JSON.stringify({ schema: 1, source: 'claude-statusline', pad: 'x'.repeat(40 * 1024), windows: { '5h': { used_pct: 1, resets_at: sec(NOW + HOUR), captured_at: new Date(NOW).toISOString() } } }))
    const r3 = await mirror.mirror(payload({ seven_day: RL.seven_day }), { dir: deck, now: NOW })
    assert.equal(r3.wrote, true)
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).windows['5h'], undefined, 'oversized previous file ignored (read on the same handle, capped)')

    const enospc = {
      ...fs,
      promises: {
        ...fs.promises,
        open: async (p, flags) => {
          const h = await fs.promises.open(p, flags)
          return new Proxy(h, { get: (t, k) => (k === 'write' ? async () => { throw Object.assign(new Error('full'), { code: 'ENOSPC' }) } : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) })
        }
      }
    }
    const r4 = await mirror.mirror(payload(RL), { dir: deck, now: NOW + 5 * MIN, fs: enospc })
    assert.deepEqual(r4, { wrote: false, reason: 'write_failed' })
    assert.deepEqual(fs.readdirSync(deck), [mirror.FILE_NAME], 'disk full: temp removed, previous file kept')

    const slow = {
      ...fs,
      promises: { ...fs.promises, rename: async (a, b) => { await new Promise((r) => setTimeout(r, 120)); return fs.promises.rename(a, b) } }
    }
    const t0 = Date.now()
    const r5 = await mirror.mirror(payload(RL), { dir: deck, now: NOW + 6 * MIN, fs: slow, budgetMs: 30 })
    assert.equal(r5.reason, 'budget_exceeded')
    assert.ok(Date.now() - t0 < 1000)
  } finally {
    rmrf(dir)
  }
})

// ---- statusline-command.js patch ----

const ORIGINAL = process.env.AI_STATUS_DECK_STATUSLINE_SRC || path.join(os.homedir(), '.claude', 'statusline-command.js')
const SYNTHETIC = [
  "'use strict';",
  "const fs = require('fs');",
  "const os = require('os');",
  "const path = require('path');",
  'const HOME = os.homedir();',
  'function readStdin() { return new Promise((r) => { let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => r(s)); }); }',
  '(async () => {',
  '  const raw = await readStdin();',
  '  let data = {};',
  '  try { data = raw ? JSON.parse(raw) : {}; } catch { data = {}; }',
  '  const orcaP = Promise.resolve();',
  '  const printed = new Promise((r) => process.stdout.write("line\\n", () => r()));',
  '  await Promise.all([printed, orcaP]);',
  '  process.exit(0);',
  '})().catch(() => {});',
  ''
].join('\n')

test('TC-L07 patch: anchors must each appear exactly once and in order; minimal, idempotent, exact line count', () => {
  const live = fs.existsSync(ORIGINAL) ? fs.readFileSync(ORIGINAL, 'utf8') : null
  if (live !== null && live.includes(PATCH_MARKER)) {
    // Part B B-1 already applied the patch to the real file: re-applying must change nothing.
    const again = patchStatusline(live)
    assert.equal(again.changed, false)
    assert.equal(again.patched, live)
  }
  for (const src of [SYNTHETIC, ...(live !== null && !live.includes(PATCH_MARKER) ? [live] : [])]) {
    const { patched, changed } = patchStatusline(src)
    assert.equal(changed, true)
    assert.ok(patched.includes(PATCH_MARKER))
    const a = src.split(/\r?\n/)
    const b = patched.split(/\r?\n/)
    assert.equal(b.length - a.length, INSERTED_LINES, 'exact number of added lines')
    // nothing removed or edited: the original lines appear in order
    let i = 0
    for (const line of b) if (i < a.length && line === a[i]) i++
    assert.equal(i, a.length, 'every original line kept in order')
    // mirror call runs after output and forwarding, before exit
    const callAt = b.findIndex((l) => l.includes('await mirrorUsageForDeck(data)'))
    const waitAt = b.findIndex((l) => l.includes('await Promise.all([printed, orcaP]);'))
    const exitAt = b.findIndex((l, k) => k > waitAt && l.includes('process.exit(0)'))
    assert.ok(waitAt < callAt && callAt < exitAt, `order wait ${waitAt} < call ${callAt} < exit ${exitAt}`)
    const again = patchStatusline(patched)
    assert.equal(again.changed, false)
    assert.equal(again.patched, patched)
  }
  assert.throws(() => patchStatusline('console.log(1)\n'), /anchor/)
  const dupFn = SYNTHETIC.replace('(async () => {', '(async () => {\n})();\n(async () => {')
  assert.throws(() => patchStatusline(dupFn), /exactly once/)
  const dupCall = SYNTHETIC.replace('  await Promise.all([printed, orcaP]);', '  await Promise.all([printed, orcaP]);\n  await Promise.all([printed, orcaP]);')
  assert.throws(() => patchStatusline(dupCall), /exactly once/)
  const lines = SYNTHETIC.split('\n')
  const swapped = [...lines.slice(0, 6), '  await Promise.all([printed, orcaP]);', ...lines.slice(6).filter((l) => !l.includes('await Promise.all'))].join('\n')
  assert.throws(() => patchStatusline(swapped), /order/)
  assert.throws(() => patchStatusline(SYNTHETIC.replace('function readStdin', 'function mirrorUsageForDeck() {}\nfunction readStdin')), /already defines/)
})

test('TC-L08 patch CLI: refuses the same real path for input and output, an existing output, and reports exit codes', () => {
  const dir = tempDir('patch-')
  try {
    const src = path.join(dir, 'statusline-command.js')
    fs.writeFileSync(src, SYNTHETIC)
    const run = (...args) => spawnSync(process.execPath, [PATCH_MJS, ...args], { encoding: 'utf8', cwd: dir })
    assert.equal(run().status, 2)
    assert.equal(run(src, src).status, 2)
    assert.equal(run(src, path.join(dir, '.', 'STATUSLINE-COMMAND.JS')).status, 2, 'same file through another spelling')
    assert.equal(run(src, 'statusline-command.js').status, 2, 'relative spelling of the input')
    const out = path.join(dir, 'out.js')
    const ok = run(src, out)
    assert.equal(ok.status, 0, ok.stderr)
    assert.equal(fs.readFileSync(src, 'utf8'), SYNTHETIC, 'input untouched')
    assert.equal(run(src, out).status, 2, 'existing output is never overwritten')
    const out2 = path.join(dir, 'out2.js')
    assert.equal(run(out, out2).status, 3, 'already patched input -> 3, nothing written')
    assert.equal(fs.existsSync(out2), false)
    fs.writeFileSync(path.join(dir, 'bad.js'), 'console.log(1)\n')
    assert.equal(run(path.join(dir, 'bad.js'), path.join(dir, 'out3.js')).status, 4, 'anchor failure -> 4')
  } finally {
    rmrf(dir)
  }
})

test('TC-L09 the committed .patch file matches what patch.mjs generates (added lines only)', () => {
  const diff = fs.readFileSync(path.join(ROOT, 'integrations', 'claude-statusline', 'statusline-command.patch'), 'utf8').split(/\r?\n/)
  const added = diff.filter((l) => l.startsWith('+') && !l.startsWith('+++')).map((l) => l.slice(1))
  const removed = diff.filter((l) => l.startsWith('-') && !l.startsWith('---'))
  assert.equal(removed.length, 0)
  assert.equal(added.length, INSERTED_LINES)
  const { patched } = patchStatusline(SYNTHETIC)
  const newLines = patched.split('\n').filter((l) => !SYNTHETIC.split('\n').includes(l))
  assert.deepEqual(added.filter((l) => l.trim() !== ''), newLines.filter((l) => l.trim() !== ''))
})

// ---- statusline-command.js equivalence (original vs patched) under mirror failures ----

function fakeHome(dir) {
  const home = path.join(dir, 'home')
  fs.mkdirSync(path.join(home, '.thinkline', 'current'), { recursive: true })
  fs.mkdirSync(path.join(home, '.orca', 'agent-hooks'), { recursive: true })
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true })
  fs.writeFileSync(
    path.join(home, '.thinkline', 'current', 'index.js'),
    "const fs=require('fs');let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{fs.writeFileSync(__dirname+'/stdin.txt',s);process.stdout.write('THINK-OK '+process.argv[2]+'\\n')})\n"
  )
  fs.writeFileSync(path.join(home, '.orca', 'agent-hooks', 'claude-statusline.cmd'), '@echo off\r\n"%SystemRoot%\\System32\\more.com" > "%~dp0orca-stdin.txt"\r\nexit /b 0\r\n')
  return home
}

function runStatusline(script, home, stdin, deck) {
  const env = { ...process.env, USERPROFILE: home, HOME: home, LOCALAPPDATA: path.dirname(deck), AI_STATUS_DECK_LOCAL_ROOTS: fixtureRoots(home, deck) }
  const t0 = Date.now()
  const r = spawnSync(process.execPath, [script], { input: stdin, env, encoding: 'utf8', timeout: 60_000, windowsHide: true })
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, ms: Date.now() - t0 }
}

function fixtureRoots(home, deck) {
  return JSON.stringify({ schema: 1, claude: fixtureVolumePath(path.join(home, '.claude')), deck: fixtureVolumePath(deck) })
}

// Test module errors against a matching test digest without a runtime override.
function pinFixture(script, source) {
  if (source === null) return script
  const digest = crypto.createHash('sha256').update(source).digest('hex')
  return script.replace(/(const DECK_MIRROR_SHA256 = ')[0-9a-f]{64}/, (_, prefix) => prefix + digest)
}

/** Sleeps without spinning (the forward helpers may still hold their files for a moment). */
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

function readForwards(home) {
  const think = path.join(home, '.thinkline', 'current', 'stdin.txt')
  const orca = path.join(home, '.orca', 'agent-hooks', 'orca-stdin.txt')
  const r = { think: fs.existsSync(think) ? fs.readFileSync(think, 'utf8') : null, orca: fs.existsSync(orca) ? fs.readFileSync(orca, 'utf8') : null }
  for (const f of [think, orca]) {
    for (let i = 0; ; i++) {
      try {
        fs.rmSync(f, { force: true })
        break
      } catch (e) {
        if (e.code !== 'EPERM' && e.code !== 'EBUSY') throw e
        if (i >= 50) throw e
        pause(100)
      }
    }
  }
  return r
}

/**
 * The statusline's own safety timers (hard deadline 2.5 s, ThinkLine 1.8 s, Orca wait 1.5 s) are
 * raised identically in BOTH test copies, so a busy machine cannot make either side cut itself off.
 * Both sides still run the same code paths; only the deadlines differ from the installed script.
 */
function relaxDeadlines(src) {
  let out = src
  for (const [name, ms] of [['HARD_DEADLINE_MS', 30_000], ['THINKLINE_TIMEOUT_MS', 20_000], ['ORCA_WAIT_MS', 20_000]]) {
    const re = new RegExp(`^const ${name} = \\d+;`, 'm')
    if (!re.test(out)) throw new Error(`statusline timer ${name} not found`)
    out = out.replace(re, `const ${name} = ${ms};`)
  }
  return out
}

const BUDGET_MS = 150
// Wall-clock comparison of separate processes is only a coarse sanity check on a busy desktop;
// the exact time the patch adds after the output is measured in-process by TC-L11.
const SLACK_MS = 1500
const RUNS = 3

/** Runs original and patched with the given mirror module text and deck folder; asserts equivalence. */
function equivalence(t, { mirrorSource = fs.readFileSync(MIRROR_MJS, 'utf8'), makeDeck }) {
  if (process.platform !== 'win32') return t.skip('Windows statusline only')
  if (!fs.existsSync(ORIGINAL)) return t.skip('original statusline-command.js not found')
  const dir = tempDir('sl-')
  // ~/.claude has no package.json; keep the copies CommonJS despite this repo being "type": "module".
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"commonjs"}')
  const home = fakeHome(dir)
  const original = path.join(dir, 'original.js')
  const patched = path.join(dir, 'patched.js')
  const src = relaxDeadlines(fs.readFileSync(ORIGINAL, 'utf8'))
  fs.writeFileSync(original, src)
  fs.writeFileSync(patched, pinFixture(patchStatusline(src).patched, mirrorSource))
  if (mirrorSource !== null) fs.writeFileSync(path.join(home, '.claude', MIRROR_NAME), mirrorSource)
  const deck = makeDeck(dir)
  const input = JSON.stringify(payload({ five_hour: RL.five_hour, seven_day: RL.seven_day }))

  // Every run is compared byte for byte (no retries). Latency is judged on the fastest of 3 runs per
  // side, which filters out load spikes from other test files and other programs.
  const pairs = []
  for (let attempt = 1; attempt <= RUNS; attempt++) {
    const a = runStatusline(original, home, input, deck)
    const fa = readForwards(home)
    const b = runStatusline(patched, home, input, deck)
    const fb = readForwards(home)
    assert.equal(a.status, 0)
    assert.equal(b.status, 0, 'exit code unchanged')
    assert.equal(b.stdout, a.stdout, 'stdout must be byte-identical')
    assert.equal(b.stderr, a.stderr, 'stderr unchanged')
    assert.match(a.stdout, /THINK-OK claude-statusline/)
    assert.match(a.stdout, /5h:24% 7d:41%/)
    assert.equal(fb.think, fa.think, 'ThinkLine got the same stdin')
    assert.equal(fb.think, input)
    assert.ok(fa.orca && fa.orca.includes('"rate_limits"'), 'Orca hook got stdin (original)')
    assert.equal(fb.orca.trim(), fa.orca.trim(), 'Orca hook got the same stdin')
    pairs.push({ a, b })
  }
  assert.equal(pairs.length, RUNS, `needed ${RUNS} complete runs`)
  const minA = Math.min(...pairs.map((p) => p.a.ms))
  const minB = Math.min(...pairs.map((p) => p.b.ms))
  t.diagnostic(`runtime (fastest of ${RUNS}) original=${minA}ms patched=${minB}ms delta=${minB - minA}ms`)
  assert.ok(minB - minA < BUDGET_MS + SLACK_MS, `patched slower by ${minB - minA} ms (budget ${BUDGET_MS} ms + slack ${SLACK_MS} ms)`)
  return { dir, deck, home }
}

test('TC-L05 patched statusline: identical stdout/stderr/exit, same forwards, mirror written after forwarding', (t) => {
  const probe = `import fs from 'node:fs'; import path from 'node:path';
import * as real from ${JSON.stringify(pathToFileURL(MIRROR_MJS).href)};
export const FILE_NAME = real.FILE_NAME;
export function mirror(data, opts) {
  const home = process.env.USERPROFILE;
  const seen = { think: fs.existsSync(path.join(home, '.thinkline', 'current', 'stdin.txt')), orca: fs.existsSync(path.join(home, '.orca', 'agent-hooks', 'orca-stdin.txt')), keys: Object.keys(data), fields: Object.keys(data.rate_limits.five_hour), budget: opts && opts.budgetMs };
  fs.writeFileSync(path.join(home, 'mirror-probe.json'), JSON.stringify(seen));
  return real.mirror(data, opts);
}`
  const r = equivalence(t, {
    mirrorSource: probe,
    makeDeck: (dir) => {
      const d = path.join(dir, 'AIStatusDeck')
      fs.mkdirSync(d)
      return d
    }
  })
  if (!r) return
  try {
    const snap = JSON.parse(fs.readFileSync(path.join(r.deck, mirror.FILE_NAME), 'utf8'))
    assert.equal(snap.windows['5h'].used_pct, 23.5)
    assertNoSensitiveKeys(assert, snap)
    const seen = JSON.parse(fs.readFileSync(path.join(r.home, 'mirror-probe.json'), 'utf8'))
    assert.deepEqual(seen, { think: true, orca: true, keys: ['rate_limits'], fields: ['used_percentage', 'resets_at'], budget: BUDGET_MS })
  } finally {
    rmrf(r.dir)
  }
})

function makeDefaultDeck(dir) {
  const deck = path.join(dir, 'AIStatusDeck')
  fs.mkdirSync(deck)
  return deck
}

const FAILURES = {
  'no deck folder': { makeDeck: (dir) => path.join(dir, 'AIStatusDeck') },
  'deck path blocked by a file': {
    makeDeck: (dir) => {
      const deck = path.join(dir, 'AIStatusDeck')
      fs.writeFileSync(deck, 'x')
      return deck
    }
  },
  'target locked (directory in its place)': {
    makeDeck: (dir) => {
      const d = path.join(dir, 'AIStatusDeck')
      fs.mkdirSync(path.join(d, mirror.FILE_NAME), { recursive: true })
      return d
    }
  },
  'mirror module has a syntax error': { mirrorSource: 'export const = ;', makeDeck: makeDefaultDeck },
  'mirror module throws while loading': { mirrorSource: "throw new Error('load failed')", makeDeck: makeDefaultDeck },
  'mirror rejects': { mirrorSource: "export const mirror = () => Promise.reject(new Error('EACCES'))", makeDeck: makeDefaultDeck },
  'mirror throws synchronously': { mirrorSource: "export const mirror = () => { throw Object.assign(new Error('x'), { code: 'ENOSPC' }) }", makeDeck: makeDefaultDeck },
  'mirror I/O never finishes (stuck disk)': { mirrorSource: 'export const mirror = () => new Promise(() => {})', makeDeck: makeDefaultDeck },
  'mirror module missing': { mirrorSource: null, makeDeck: makeDefaultDeck }
}

for (const [name, spec] of Object.entries(FAILURES)) {
  test(`TC-L06 patched statusline stays identical when the mirror fails: ${name}`, (t) => {
    const r = equivalence(t, spec)
    if (r) rmrf(r.dir)
  })
}

// Precise latency: a minimal statusline with the same anchors stamps the moment its output is flushed
// (T0) and the moment the process exits (T1). T1 - T0 is exactly what the patch adds after the output.
const TIMED = [
  "'use strict';",
  "const fs = require('fs');",
  "const os = require('os');",
  "const path = require('path');",
  'const HOME = os.homedir();',
  '(async () => {',
  '  let data = {};',
  '  data = { rate_limits: { five_hour: { used_percentage: 5, resets_at: 4102444800 } } };',
  '  const orcaP = Promise.resolve();',
  '  let syncCalls = 0;',
  '  const countSync = () => { for (const k of Object.keys(fs)) { const f = fs[k]; if (k.endsWith("Sync") && typeof f === "function" && k !== "writeSync") { fs[k] = function (...a) { syncCalls++; return f.apply(this, a); }; } } };',
  '  const printed = new Promise((r) => process.stdout.write("x", () => { fs.writeSync(2, "T0 " + Date.now() + "\\n"); countSync(); r(); }));',
  '  process.on("exit", () => fs.writeSync(2, "T1 " + Date.now() + " SYNC " + syncCalls + "\\n"));',
  '  await Promise.all([printed, orcaP]);',
  '  process.exit(0);',
  '})().catch(() => {});',
  ''
].join('\n')

test('TC-L11 time isolation: the mirror adds at most its 150 ms budget after the output, even when its I/O never finishes', { skip: process.platform !== 'win32' }, (t) => {
  const dir = tempDir('lat-')
  try {
    fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"commonjs"}')
    const home = path.join(dir, 'home')
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true })
    const script = path.join(dir, 'timed.js')
    const deck = path.join(dir, 'AIStatusDeck')
    fs.mkdirSync(deck)
    let syncAfterOutput = -1
    const added = (mirrorSource) => {
      fs.writeFileSync(script, pinFixture(patchStatusline(TIMED).patched, mirrorSource))
      const m = path.join(home, '.claude', MIRROR_NAME)
      if (mirrorSource === null) fs.rmSync(m, { force: true })
      else fs.writeFileSync(m, mirrorSource)
      const r = spawnSync(process.execPath, [script], { env: { ...process.env, USERPROFILE: home, HOME: home, LOCALAPPDATA: dir, AI_STATUS_DECK_LOCAL_ROOTS: fixtureRoots(home, deck) }, encoding: 'utf8', timeout: 10_000, windowsHide: true })
      assert.equal(r.status, 0)
      assert.equal(r.stdout, 'x')
      const t0 = Number(/T0 (\d+)/.exec(r.stderr)[1])
      const t1 = Number(/T1 (\d+)/.exec(r.stderr)[1])
      syncAfterOutput = Number(/SYNC (\d+)/.exec(r.stderr)[1])
      return t1 - t0
    }
    const hang = added('export const mirror = () => new Promise(() => {})')
    assert.ok(hang >= BUDGET_MS - 10 && hang <= BUDGET_MS + 250, `stuck mirror adds ${hang} ms (budget ${BUDGET_MS})`)
    const slowSync = added('export const mirror = async () => { await new Promise((r) => setTimeout(r, 5000)) }')
    assert.ok(slowSync <= BUDGET_MS + 250, `slow mirror adds ${slowSync} ms`)
    const real = added(fs.readFileSync(MIRROR_MJS, 'utf8'))
    assert.ok(real <= BUDGET_MS + 250, `real mirror adds ${real} ms`)
    assert.ok(fs.existsSync(path.join(deck, mirror.FILE_NAME)), 'real mirror wrote its file')
    assert.equal(syncAfterOutput, 0, 'no synchronous fs call between the output and exit (patch helper + mirror module)')
    const none = added(null)
    assert.ok(none <= 100, `no mirror module adds ${none} ms`)
    t.diagnostic(`added after output: stuck=${hang}ms slow=${slowSync}ms real=${real}ms none=${none}ms`)
  } finally {
    rmrf(dir)
  }
})

test('TC-L10 the shipped mirror module never writes to stdout/stderr and needs no network or child process', () => {
  const text = fs.readFileSync(MIRROR_MJS, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
  for (const re of [/console\./, /process\.(stdout|stderr)/, /\b[a-zA-Z]+Sync\s*\(/, /\brequire\s*\(/]) assert.ok(!re.test(text), String(re))
  const specs = [...text.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)].map((m) => m[1])
  assert.deepEqual([...new Set(specs)].sort(), ['node:fs', 'node:path'])
})

test('TC-L12 the patch helper starts its 150 ms timer before any file access and loads the module asynchronously', () => {
  const diff = fs.readFileSync(path.join(ROOT, 'integrations', 'claude-statusline', 'statusline-command.patch'), 'utf8')
  const added = diff.split(/\r?\n/).filter((l) => l.startsWith('+') && !l.startsWith('+++')).map((l) => l.slice(1))
  const start = added.findIndex((l) => l.startsWith('function mirrorUsageForDeck('))
  const body = added.slice(start, added.findIndex((l, i) => i > start && l === '}') + 1)
  const timerAt = body.findIndex((l) => /setTimeout\(/.test(l))
  const workAt = body.findIndex((l) => /readDeckMirrorSource\(fs\.promises|import\(/.test(l))
  assert.ok(timerAt > 0 && timerAt < workAt, 'timer created before the first file access')
  for (const l of body) {
    assert.ok(!/Sync\s*\(/.test(l), `no synchronous fs in the helper: ${l}`)
    assert.ok(!/require\s*\(/.test(l) || /require\('node:crypto'\)/.test(l), `only a built-in require: ${l}`)
  }
  assert.ok(body.some((l) => /\.then\(/.test(l)), 'the work starts in a later microtask, after the race exists')
})

test('TC-L13 a run cut off by the budget (process exit mid-write) never damages the snapshot; its temp file is swept later', async () => {
  const { dir, deck, file } = deckDir()
  try {
    assert.equal((await mirror.mirror(payload(RL), { dir: deck, now: NOW })).wrote, true)
    const before = fs.readFileSync(file)
    const child = path.join(dir, 'cutoff.mjs')
    fs.writeFileSync(
      child,
      [
        "import fs from 'node:fs'",
        `import * as m from ${JSON.stringify(pathToFileURL(MIRROR_MJS).href)}`,
        'const stuck = { ...fs, promises: { ...fs.promises, rename: () => new Promise(() => {}) } }',
        'm.mirror(JSON.parse(process.argv[2]), { dir: process.argv[3], now: Number(process.argv[4]), fs: stuck, budgetMs: 60000 })',
        'setTimeout(() => process.exit(0), 300)'
      ].join('\n')
    )
    const later = { ...RL, five_hour: { ...RL.five_hour, used_percentage: 50 } }
    const r = spawnSync(process.execPath, [child, JSON.stringify(payload(later)), deck, String(NOW + 5 * MIN)], { encoding: 'utf8', timeout: 20_000 })
    assert.equal(r.status, 0, r.stderr)
    assert.ok(fs.readFileSync(file).equals(before), 'snapshot untouched by the cut-off run')
    const temps = fs.readdirSync(deck).filter((n) => n !== mirror.FILE_NAME)
    assert.equal(temps.length, 1, 'the cut-off run left its temp file')
    const old = new Date(Date.now() - 11 * MIN)
    fs.utimesSync(path.join(deck, temps[0]), old, old)
    fs.writeFileSync(path.join(deck, '.claude-usage.json.99999.fresh.tmp'), 'in progress elsewhere')
    const next = await mirror.mirror(payload(later), { dir: deck, now: NOW + 6 * MIN })
    assert.equal(next.wrote, true)
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).windows['5h'].used_pct, 50)
    assert.deepEqual(fs.readdirSync(deck).sort(), ['.claude-usage.json.99999.fresh.tmp', mirror.FILE_NAME].sort(), 'stale temp swept, a recent one kept')
  } finally {
    rmrf(dir)
  }
})

test('TC-L14 generated loader pins the reviewed mirror and checks the bounded open handle', () => {
  const generated = patchStatusline(SYNTHETIC).patched
  const expected = crypto.createHash('sha256').update(fs.readFileSync(MIRROR_MJS)).digest('hex')
  assert.ok(generated.includes(expected), 'reviewed mirror digest must be pinned')
  assert.match(generated, /fsp\.open\(/)
  assert.match(generated, /\.stat\(\{ bigint: true \}\)/)
  assert.doesNotMatch(generated, /fs\.promises\.readFile\(DECK_MIRROR\)/)
  assert.doesNotMatch(generated, /m\.mirror\(data,/)
})

test('TC-L15 approved source runs, but an unapproved path, changed bytes, oversize or junction does not', { skip: process.platform !== 'win32' }, () => {
  const dir = tempDir('mirror-source-')
  try {
    const home = path.join(dir, 'home')
    const claude = path.join(home, '.claude')
    const deck = path.join(dir, 'AIStatusDeck')
    fs.mkdirSync(claude, { recursive: true })
    fs.mkdirSync(deck)
    fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"commonjs"}')
    const script = path.join(dir, 'statusline.js')
    const approved = 'export const mirror = () => { process.stdout.write(" approved") }; // a'
    const generated = pinFixture(patchStatusline(TIMED).patched, approved)
    fs.writeFileSync(script, generated)
    const src = path.join(claude, MIRROR_NAME)
    const roots = fixtureRoots(home, deck)
    const run = (configuration = roots) => {
      const result = spawnSync(process.execPath, [script], {
        env: { ...process.env, USERPROFILE: home, LOCALAPPDATA: dir, AI_STATUS_DECK_LOCAL_ROOTS: configuration },
        encoding: 'utf8', timeout: 10000, windowsHide: true
      })
      assert.equal(result.status, 0)
      return result.stdout
    }
    fs.writeFileSync(src, approved)
    assert.equal(run(), 'x approved')
    assert.equal(run(JSON.stringify({ ...JSON.parse(roots), claude })), 'x')
    fs.writeFileSync(src, approved.slice(0, -1) + 'b')
    assert.equal(run(), 'x')
    const large = approved + ' '.repeat(262144)
    fs.writeFileSync(src, large)
    fs.writeFileSync(script, pinFixture(generated, large))
    assert.equal(run(), 'x')
    fs.writeFileSync(script, generated)
    fs.writeFileSync(src, approved)
    const parked = path.join(home, 'parked')
    fs.renameSync(claude, parked)
    fs.symlinkSync(parked, claude, 'junction')
    assert.equal(run(), 'x')
  } finally {
    rmrf(dir)
  }
})
