// TC-C01..C13: Codex usage from local rollout-*.jsonl tails (no app-server, no network).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { extractRateLimitsFromLine, readCodexTail, listRecentRollouts, readCodexUsage, defaultCodexLocation } from '../core/codex.mjs'
import { ACCOUNT_GENERATION } from '../core/usage-cache.mjs'
import { tempDir, rmrf, MIN, HOUR, DAY, assertNoSensitiveKeys, assertNoPathValues } from './helpers.mjs'

const NOW = Date.UTC(2026, 11, 3, 3, 0, 0)
const sec = (ms) => Math.floor(ms / 1000)
const ACCOUNT_A = 'acct-aaaa-1111'
const ACCOUNT_B = 'acct-bbbb-2222'

function tokenLine(ts, { p = 17, s = 40, pw = 300, sw = 10080, limitId = 'codex', only = null, extra = {} } = {}) {
  const primary = { used_percent: p, window_minutes: pw, resets_at: sec(ts + 2 * HOUR) }
  const secondary = { used_percent: s, window_minutes: sw, resets_at: sec(ts + 3 * DAY) }
  return JSON.stringify({
    timestamp: new Date(ts).toISOString(),
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: { total_token_usage: { input_tokens: 1 } },
      rate_limits: {
        limit_id: limitId,
        ...(only === '7d' ? {} : { primary }),
        ...(only === '5h' ? {} : { secondary }),
        credits: { has_credits: true, unlimited: false, balance: '123.45' },
        plan_type: 'plus',
        ...extra
      }
    }
  })
}
const otherLine = (ts, size = 200) => JSON.stringify({ timestamp: new Date(ts).toISOString(), type: 'response_item', payload: { type: 'message', content: 'x'.repeat(size) } })
const metaLine = (ts, account) =>
  JSON.stringify({
    timestamp: new Date(ts).toISOString(),
    type: 'session_meta',
    payload: { ...(account ? { creator_user_id: 'user-1', creator_account_id: account } : {}), session_id: 'sess-1', id: 'sess-1', cwd: 'C:\\private\\repo', base_instructions: { text: 'i'.repeat(2000) } }
  })

/** Writes a rollout into home/sessions/YYYY/MM/DD (local date of `daysAgo`) with mtime. */
function put(home, daysAgo, name, lines, mtime, account = ACCOUNT_A) {
  const d = new Date(NOW - daysAgo * DAY)
  const sub = path.join(home, 'sessions', String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'))
  fs.mkdirSync(sub, { recursive: true })
  const f = path.join(sub, name)
  fs.writeFileSync(f, [metaLine(mtime - HOUR, account), ...lines].join('\n') + '\n')
  fs.utimesSync(f, new Date(mtime), new Date(mtime))
  return f
}

test('TC-C01 extracts only whitelisted window fields (no credits / plan_type / balance)', async () => {
  const r = extractRateLimitsFromLine(tokenLine(NOW - MIN))
  assert.equal(r.captured_at, NOW - MIN)
  assert.deepEqual(r.windows['5h'], { used_pct: 17, resets_at: sec(NOW - MIN + 2 * HOUR) * 1000, captured_at: NOW - MIN })
  assert.equal(r.windows['7d'].used_pct, 40)
  assertNoSensitiveKeys(assert, r)
  assert.ok(!JSON.stringify(r).includes('123.45'))
  assert.ok(!JSON.stringify(r).includes('plus'))
  assert.equal(extractRateLimitsFromLine(otherLine(NOW)), null)
  assert.equal(extractRateLimitsFromLine('{"type":"event_msg","payload":{"type":"token_count"'), null, 'broken JSON')
  const multibyte = tokenLine(NOW, { extra: { pad: '가'.repeat(22 * 1024) } }) // < 64 Ki chars but > 64 KiB bytes
  assert.ok(multibyte.length < 64 * 1024 && Buffer.byteLength(multibyte) > 64 * 1024)
  assert.equal(extractRateLimitsFromLine(multibyte), null, 'the line cap counts UTF-8 bytes, not characters')
})

test('TC-C02 maps by window_minutes (not primary/secondary); unknown windows and other limit ids ignored', async () => {
  const swapped = extractRateLimitsFromLine(tokenLine(NOW, { p: 70, pw: 10080, s: 5, sw: 300 }))
  assert.equal(swapped.windows['7d'].used_pct, 70)
  assert.equal(swapped.windows['5h'].used_pct, 5)
  const odd = extractRateLimitsFromLine(tokenLine(NOW, { pw: 60, sw: 10080 }))
  assert.equal(odd.windows['5h'], undefined)
  assert.equal(odd.windows['7d'].used_pct, 40)
  assert.equal(extractRateLimitsFromLine(tokenLine(NOW, { limitId: 'codex_other_model' })), null)
  assert.ok(extractRateLimitsFromLine(tokenLine(NOW, { limitId: null })), 'missing limit_id treated as default codex')
})

test('TC-C03 tail holds back an incomplete EOF line and returns the last complete token_count', async () => {
  const dir = tempDir('codex-')
  try {
    const f = path.join(dir, 'rollout-a.jsonl')
    const lines = [tokenLine(NOW - 10 * MIN, { p: 10 }), otherLine(NOW - 9 * MIN), tokenLine(NOW - 5 * MIN, { p: 20 }), otherLine(NOW - 4 * MIN)]
    const partial = tokenLine(NOW - MIN, { p: 99 }).slice(0, 120) // writer still appending
    fs.writeFileSync(f, lines.join('\n') + '\n' + partial)
    const r = (await readCodexTail(f, { chunkBytes: 64, maxBytes: 1 << 20, now: NOW }))
    assert.equal(r.windows['5h'].used_pct, 20)
    assert.equal(r.pendingTail, true)
    fs.writeFileSync(f, lines.join('\n') + '\n')
    const r2 = (await readCodexTail(f, { chunkBytes: 50, now: NOW }))
    assert.equal(r2.windows['5h'].used_pct, 20)
    assert.equal(r2.pendingTail, false)
    // an unfinished line longer than one chunk is held back as a whole
    fs.writeFileSync(f, lines.join('\n') + '\n' + tokenLine(NOW - MIN, { p: 98, extra: { pad: 'q'.repeat(3000) } }))
    const r3 = (await readCodexTail(f, { chunkBytes: 256, now: NOW }))
    assert.equal(r3.windows['5h'].used_pct, 20)
    assert.equal(r3.pendingTail, true)
  } finally {
    rmrf(dir)
  }
})

test('TC-C04 byte caps: stops at maxBytes; an over-long line stays discarded up to its starting newline across chunks', async () => {
  const dir = tempDir('codex-')
  try {
    const f = path.join(dir, 'rollout-b.jsonl')
    const head = tokenLine(NOW - HOUR, { p: 33 })
    const filler = Array.from({ length: 200 }, (_, i) => otherLine(NOW - 50 * MIN + i, 500))
    fs.writeFileSync(f, [head, ...filler].join('\n') + '\n')
    const capped = (await readCodexTail(f, { chunkBytes: 4096, maxBytes: 16 * 1024, now: NOW }))
    assert.equal(capped.windows['5h'], null, 'token_count lies beyond the byte cap')
    assert.ok(capped.bytesRead <= 16 * 1024)
    const full = (await readCodexTail(f, { chunkBytes: 7, maxBytes: 1 << 22, now: NOW }))
    assert.equal(full.windows['5h'].used_pct, 33)

    // An 80 KiB line whose beginning is itself a complete token_count JSON followed by spaces: once the
    // line is known to be too long, its head (seen in an earlier chunk) must not be parsed on its own.
    const huge = path.join(dir, 'rollout-c.jsonl')
    const trap = tokenLine(NOW, { p: 90 }) + ' '.repeat(80 * 1024)
    fs.writeFileSync(huge, tokenLine(NOW - MIN, { p: 44 }) + '\n' + trap + '\n')
    for (const chunkBytes of [1024, 4096, 65536]) {
      assert.equal((await readCodexTail(huge, { chunkBytes, now: NOW })).windows['5h'].used_pct, 44, `chunk ${chunkBytes}: >64 KiB line never parsed`)
    }
  } finally {
    rmrf(dir)
  }
})

test('TC-C05 windows are chosen independently: a partial or future event never hides the other window', async () => {
  const dir = tempDir('codex-')
  try {
    const f = path.join(dir, 'rollout-d.jsonl')
    fs.writeFileSync(
      f,
      [
        tokenLine(NOW - 20 * MIN, { p: 11, s: 21 }),
        tokenLine(NOW - 10 * MIN, { s: 22, only: '7d' }), // partial: 7d only
        tokenLine(NOW + 2 * HOUR, { p: 99, s: 99 }) // clock jumped ahead: future event
      ].join('\n') + '\n'
    )
    const r = (await readCodexTail(f, { now: NOW }))
    assert.equal(r.windows['7d'].used_pct, 22, 'newest valid 7d (partial event)')
    assert.equal(r.windows['5h'].used_pct, 11, '5h comes from an older event, not hidden by the partial one')
    assert.equal(r.windows['5h'].captured_at, NOW - 20 * MIN, 'each window keeps its own capture time')
    assert.equal(r.windows['7d'].captured_at, NOW - 10 * MIN)
  } finally {
    rmrf(dir)
  }
})

test('TC-C06 file selection: exactly N day folders, newest mtime first, caps on files / entries / candidates / time', async () => {
  const home = tempDir('codex-')
  try {
    put(home, 0, 'rollout-new.jsonl', [tokenLine(NOW - 2 * MIN, { p: 61 })], NOW - 2 * MIN)
    put(home, 1, 'rollout-old.jsonl', [tokenLine(NOW - DAY, { p: 12 })], NOW - DAY)
    put(home, 7, 'rollout-day7.jsonl', [tokenLine(NOW - 7 * DAY, { p: 7 })], NOW - 7 * DAY)
    put(home, 8, 'rollout-day8.jsonl', [tokenLine(NOW - 8 * DAY, { p: 8 })], NOW - 8 * DAY)
    put(home, 0, 'notes.txt', ['x'], NOW)
    const l = (await listRecentRollouts(home, NOW, { days: 8, maxFiles: 10 }))
    assert.deepEqual(
      l.files.map((f) => path.basename(f.file)),
      ['rollout-new.jsonl', 'rollout-old.jsonl', 'rollout-day7.jsonl'],
      'days 0..7 only (8 folders), never day 8'
    )
    assert.equal((await listRecentRollouts(home, NOW, { days: 8, maxFiles: 1 })).files.length, 1)

    const today = path.dirname(l.files[0].file)
    for (let i = 0; i < 30; i++) fs.writeFileSync(path.join(today, `junk-${i}.txt`), '')
    const e = (await listRecentRollouts(home, NOW, { days: 8, maxDirEntries: 10 }))
    assert.equal(e.capped.entries, true, 'entries per folder are capped')
    const c = (await listRecentRollouts(home, NOW, { days: 8, maxCandidates: 2 }))
    assert.equal(c.capped.candidates, true)
    assert.ok(c.files.length <= 2)
    let t = 0
    const clock = () => (t += 40)
    const slow = (await listRecentRollouts(home, NOW, { days: 8, deadlineMs: 100, clock }))
    assert.equal(slow.capped.time, true, 'listing stops at its time budget')
  } finally {
    rmrf(home)
  }
})

test('TC-C07 usage merges windows across files by capture time, not by file mtime', async () => {
  const home = tempDir('codex-')
  try {
    // newest file (by mtime) only has a 7d event; the 5h value lives in an older file
    put(home, 0, 'rollout-new.jsonl', [tokenLine(NOW - 5 * MIN, { s: 50, only: '7d' })], NOW - 4 * MIN)
    put(home, 0, 'rollout-older.jsonl', [tokenLine(NOW - 15 * MIN, { p: 30, s: 45 })], NOW - 14 * MIN)
    // a file whose mtime is in the future must not stop the scan either
    put(home, 1, 'rollout-touched.jsonl', [tokenLine(NOW - DAY, { p: 1, s: 1 })], NOW + DAY)
    const u = (await readCodexUsage({ root: home, now: NOW }))
    assert.equal(u.provider, 'codex')
    assert.equal(u.windows['7d'].used_pct, 50)
    assert.equal(u.windows['5h'].used_pct, 30)
    assert.equal(u.windows['5h'].state, 'ok')
    assert.equal(u.raws['5h'].captured_at, NOW - 15 * MIN)
    assert.equal((await readCodexUsage({ root: path.join(home, 'missing'), now: NOW })).error, 'missing')
  } finally {
    rmrf(home)
  }
})

test('TC-C08 one account only: pinned to the newest session that names its account; others and unverifiable ones skipped', async () => {
  const home = tempDir('codex-')
  try {
    put(home, 0, 'rollout-a-new.jsonl', [tokenLine(NOW - 30 * MIN, { p: 10, s: 20 })], NOW - 29 * MIN, ACCOUNT_A)
    put(home, 0, 'rollout-b.jsonl', [tokenLine(NOW - 5 * MIN, { p: 80, s: 90 })], NOW - 40 * MIN, ACCOUNT_B) // other account, newer event
    put(home, 0, 'rollout-legacy.jsonl', [tokenLine(NOW - 2 * MIN, { p: 70, s: 70 })], NOW - 50 * MIN, null) // no account field
    const u = (await readCodexUsage({ root: home, now: NOW }))
    assert.equal(u.windows['5h'].used_pct, 10, 'other account and unverifiable session ignored')
    assert.equal(u.account_filter.mode, 'newest')
    assert.equal(u.account_filter.skipped_other, 1)
    assert.equal(u.account_filter.unverified, 1)
    assert.ok(!JSON.stringify(u).includes('acct-'), 'account id never leaves the reader')
    assert.match(u[ACCOUNT_GENERATION], /^[0-9a-f]{16}$/, 'private generation key (symbol, not serialized)')
    assert.ok(!Object.keys(u).some((k) => /account_gen|generation/.test(k)))
    assert.ok(!JSON.stringify(u).includes(u[ACCOUNT_GENERATION]))
    assertNoSensitiveKeys(assert, u)

    const none = tempDir('codex-')
    try {
      put(none, 0, 'rollout-legacy.jsonl', [tokenLine(NOW - 2 * MIN, { p: 70 })], NOW - MIN, null)
      const v = (await readCodexUsage({ root: none, now: NOW }))
      assert.equal(v.error, 'account_unverified')
      assert.equal(v.windows['5h'].state, 'none')
    } finally {
      rmrf(none)
    }
  } finally {
    rmrf(home)
  }
})

test('TC-C09 a junction as a day folder or as the sessions folder is refused', async (t) => {
  const home = tempDir('codex-')
  const elsewhere = tempDir('codex-x-')
  try {
    put(home, 0, 'rollout-ok.jsonl', [tokenLine(NOW - MIN, { p: 5 })], NOW - MIN)
    put(elsewhere, 1, 'rollout-evil.jsonl', [tokenLine(NOW - 2 * MIN, { p: 66 })], NOW - 2 * MIN)
    const d = new Date(NOW - DAY)
    const daySub = path.join(String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'))
    const linkDay = path.join(home, 'sessions', daySub)
    fs.mkdirSync(path.dirname(linkDay), { recursive: true })
    try {
      fs.symlinkSync(path.join(elsewhere, 'sessions', daySub), linkDay, 'junction')
    } catch (e) {
      return t.skip(`cannot create junction: ${e.code}`)
    }
    const l = (await listRecentRollouts(home, NOW, { days: 8 }))
    assert.deepEqual(l.files.map((f) => path.basename(f.file)), ['rollout-ok.jsonl'])
    const home2 = tempDir('codex-')
    try {
      fs.symlinkSync(path.join(elsewhere, 'sessions'), path.join(home2, 'sessions'), 'junction')
      assert.equal((await readCodexUsage({ root: home2, now: NOW })).error, 'reparse_point')
    } finally {
      rmrf(home2)
    }
  } finally {
    rmrf(home)
    rmrf(elsewhere)
  }
})

test('TC-C10 an unchanged file is not read again when a cache is passed', async () => {
  const home = tempDir('codex-')
  try {
    put(home, 0, 'rollout-a.jsonl', [tokenLine(NOW - MIN, { p: 15 })], NOW - MIN)
    const cache = new Map()
    const a = (await readCodexUsage({ root: home, now: NOW, cache }))
    assert.ok(a.bytesRead > 0)
    const b = (await readCodexUsage({ root: home, now: NOW + 1000, cache }))
    assert.equal(b.bytesRead, 0)
    assert.equal(b.windows['5h'].used_pct, 15)
  } finally {
    rmrf(home)
  }
})

test('TC-C11 LIVE (read-only): real Codex rollouts give whitelisted 5h/7d within the byte budget', async (t) => {
  const loc = defaultCodexLocation(process.env)
  if (!loc.root) return t.skip('no approved Codex root')
  if (!fs.existsSync(path.join(loc.root, 'sessions'))) return t.skip('no local Codex sessions')
  const listed = (await listRecentRollouts(loc.root, Date.now(), { days: 8, maxFiles: 50 }))
  const before = listed.files.map((f) => fs.statSync(f.file))
  const budget = 16 * 1024 * 1024
  const u = (await readCodexUsage({ env: process.env, now: Date.now(), budgetBytes: budget }))
  listed.files.forEach((f, i) => {
    const s = fs.statSync(f.file)
    assert.equal(s.mtimeMs, before[i].mtimeMs)
    assert.equal(s.size, before[i].size)
  })
  assert.ok(u.bytesRead <= budget, `bytesRead ${u.bytesRead}`)
  assertNoSensitiveKeys(assert, u)
  assertNoPathValues(assert, u)
  assert.ok(!JSON.stringify(u).includes(os.homedir()), 'no local paths in the result')
  t.diagnostic(
    `live codex: files=${u.filesRead} bytes=${u.bytesRead} account=${u.account_filter?.mode} skipped_other=${u.account_filter?.skipped_other} unverified=${u.account_filter?.unverified} error=${u.error ?? '-'} 5h=${u.windows['5h'].state}/${u.windows['5h'].remaining_pct}% 7d=${u.windows['7d'].state}/${u.windows['7d'].remaining_pct}%`
  )
})

test('TC-C12 an event with an implausible reset (beyond the window horizon) is not selectable and never hides a normal one', async () => {
  const dir = tempDir('codex-')
  try {
    const f = path.join(dir, 'rollout-e.jsonl')
    const odd = JSON.parse(tokenLine(NOW - 2 * MIN, { p: 66, s: 77 }))
    odd.payload.rate_limits.primary.resets_at = sec(NOW + 10 * HOUR) // 5h window cannot reset 10 h ahead
    odd.payload.rate_limits.secondary.resets_at = sec(NOW + 20 * DAY) // 7d window cannot reset 20 days ahead
    fs.writeFileSync(f, [tokenLine(NOW - 20 * MIN, { p: 12, s: 34 }), JSON.stringify(odd)].join('\n') + '\n')
    const r = await readCodexTail(f, { now: NOW })
    assert.equal(r.windows['5h'].used_pct, 12)
    assert.equal(r.windows['7d'].used_pct, 34)
  } finally {
    rmrf(dir)
  }
})

test('TC-C14 an incomplete account header is retried after the same rollout grows', async () => {
  const home = tempDir('account-head-')
  try {
    const date = new Date(NOW)
    const day = path.join(home, 'sessions', String(date.getFullYear()), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0'))
    fs.mkdirSync(day, { recursive: true })
    const f = path.join(day, 'rollout-incomplete.jsonl')
    const first = metaLine(NOW - MIN, ACCOUNT_A)
    fs.writeFileSync(f, first.slice(0, 30))
    const cache = new Map()
    assert.equal((await readCodexUsage({ root: home, now: NOW, cache })).error, 'account_unverified')
    fs.appendFileSync(f, first.slice(30) + '\n' + tokenLine(NOW - MIN, { p: 15 }) + '\n')
    const u = await readCodexUsage({ root: home, now: NOW, cache })
    assert.equal(u.windows['5h'].used_pct, 15)
  } finally {
    rmrf(home)
  }
})

test('TC-C13 reading is asynchronous and bounded: the event loop keeps ticking while 16 MiB are scanned', async (t) => {
  const home = tempDir('codex-')
  try {
    const filler = Array.from({ length: 2048 }, (_, i) => otherLine(NOW - HOUR + i, 1000)).join('\n') + '\n' // ~2 MiB
    for (let i = 0; i < 8; i++) put(home, 0, `rollout-big-${i}.jsonl`, [tokenLine(NOW - 2 * HOUR, { p: 5 }), filler], NOW - i * MIN)
    let ticks = 0
    let last = Date.now()
    let maxGap = 0
    const timer = setInterval(() => {
      const n = Date.now()
      maxGap = Math.max(maxGap, n - last)
      last = n
      ticks++
    }, 5)
    const budget = 16 * 1024 * 1024
    const t0 = Date.now()
    const u = await readCodexUsage({ root: home, now: NOW, budgetBytes: budget, maxBytesPerFile: 2 * 1024 * 1024 })
    const took = Date.now() - t0
    clearInterval(timer)
    t.diagnostic(`scanned ${u.bytesRead} bytes from ${u.filesRead} files in ${took} ms; ${ticks} timer ticks, longest event-loop gap ${maxGap} ms`)
    assert.ok(u.bytesRead <= budget, `bytesRead ${u.bytesRead}`)
    assert.ok(u.bytesRead > 8 * 1024 * 1024, 'the budget was actually used')
    assert.equal(u.error, 'no_rate_limits', 'token lines lie beyond each tail cap')
    assert.ok(ticks >= 3, `the event loop ran during the scan (${ticks} ticks)`)
    assert.ok(maxGap < 250, `longest event-loop gap ${maxGap} ms`)
  } finally {
    rmrf(home)
  }
})
