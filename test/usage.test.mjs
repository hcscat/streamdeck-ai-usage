// TC-U01..U10: usage normalization and the four display states (ok / reset / stale / none).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeWindow, toEpochMs, clampPct, formatDuration, formatAge, WINDOWS } from '../core/usage.mjs'
import { createUsageCache, ACCOUNT_GENERATION } from '../core/usage-cache.mjs'
import { readAllUsage } from '../core/usage-sources.mjs'
import { MIN, HOUR, DAY } from './helpers.mjs'

const NOW = Date.UTC(2026, 11, 3, 3, 0, 0)
const raw = (over = {}) => ({ used_pct: 37, resets_at: NOW + 2 * HOUR, captured_at: NOW - MIN, ...over })

test('TC-U11 responsive provider results are delivered before the Codex deadline', async () => {
  let fetchedGemini = false
  const updates = []
  let release
  const pending = new Promise((resolve) => { release = resolve })
  const result = readAllUsage({
    now: NOW, timeoutMs: 50, onResult: (name) => updates.push(name),
    providers: {
      codex: () => pending,
      claude: () => ({ provider: 'claude' }),
      gemini: () => { fetchedGemini = true; return { provider: 'gemini' } }
    }
  })
  const before = await new Promise((resolve) => setImmediate(() => resolve({ fetchedGemini, updates: [...updates] })))
  const deadline = await Promise.race([result, new Promise((resolve) => setTimeout(resolve, 100))])
  release({})
  await result
  assert.deepEqual(before, { fetchedGemini: true, updates: ['claude', 'gemini'] })
  assert.equal(deadline.codex.error, 'timeout')
})

test('TC-U01 ok: used 37% -> remaining 63%, keeps reset time', () => {
  const w = normalizeWindow(raw(), '5h', NOW)
  assert.equal(w.state, 'ok')
  assert.equal(w.used_pct, 37)
  assert.equal(w.remaining_pct, 63)
  assert.equal(w.resets_at, NOW + 2 * HOUR)
  assert.equal(w.window, '5h')
})

test('TC-U02 used 0% is a normal value (100% remaining), not "no value"', () => {
  const w = normalizeWindow(raw({ used_pct: 0 }), '7d', NOW)
  assert.equal(w.state, 'ok')
  assert.equal(w.used_pct, 0)
  assert.equal(w.remaining_pct, 100)
})

test('TC-U03 resets_at <= now -> reset (refresh pending), wins over stale', () => {
  assert.equal(normalizeWindow(raw({ resets_at: NOW }), '5h', NOW).state, 'reset')
  const old = normalizeWindow(raw({ resets_at: NOW - MIN, captured_at: NOW - 3 * HOUR }), '5h', NOW)
  assert.equal(old.state, 'reset')
  assert.equal(old.reason, 'reset_passed')
})

test('TC-U04 stale after 30 min (5h) / 6 h (7d); boundary is still ok', () => {
  assert.equal(normalizeWindow(raw({ captured_at: NOW - 30 * MIN }), '5h', NOW).state, 'ok')
  assert.equal(normalizeWindow(raw({ captured_at: NOW - 30 * MIN - 1 }), '5h', NOW).state, 'stale')
  const w7 = { used_pct: 10, resets_at: NOW + 3 * DAY }
  assert.equal(normalizeWindow({ ...w7, captured_at: NOW - 6 * HOUR }, '7d', NOW).state, 'ok')
  const s = normalizeWindow({ ...w7, captured_at: NOW - 6 * HOUR - 1 }, '7d', NOW)
  assert.equal(s.state, 'stale')
  assert.equal(s.used_pct, 10, 'stale keeps the last value for dimmed display')
})

test('TC-U05 none: missing/NaN usage, 1970 or missing reset, beyond horizon, clock going backwards', () => {
  const none = (r, win = '5h') => normalizeWindow(r, win, NOW)
  assert.equal(none(raw({ used_pct: undefined })).state, 'none')
  assert.equal(none(raw({ used_pct: Number.NaN })).state, 'none')
  assert.equal(none(raw({ used_pct: 'abc' })).state, 'none')
  assert.equal(none(raw({ resets_at: 0 })).reason, 'invalid_reset')
  assert.equal(none(raw({ resets_at: Date.UTC(1970, 0, 1) })).reason, 'invalid_reset')
  assert.equal(none(raw({ resets_at: null })).reason, 'invalid_reset')
  assert.equal(none(raw({ resets_at: NOW + 8 * DAY + 1 }), '7d').reason, 'reset_too_far')
  assert.equal(none(raw({ resets_at: NOW + 8 * DAY }), '7d').state, 'ok')
  assert.equal(none(raw({ resets_at: NOW + 6 * HOUR + 1 }), '5h').reason, 'reset_too_far')
  assert.equal(none(raw({ captured_at: NOW + 6 * MIN })).reason, 'clock_backwards')
  assert.equal(none(raw({ captured_at: null })).reason, 'no_capture_time')
  assert.equal(none(null).state, 'none')
  assert.equal(normalizeWindow(raw(), '1d', NOW).reason, 'unknown_window')
  for (const r of [none(raw({ used_pct: undefined })), none(raw({ resets_at: 0 }))]) {
    assert.equal(r.used_pct, null)
    assert.equal(r.remaining_pct, null)
  }
})

test('TC-U06 conversions: epoch seconds / ms / ISO; clamp 0..100 with rounding', () => {
  assert.equal(toEpochMs(1794303855), 1794303855000)
  assert.equal(toEpochMs(1794303855000), 1794303855000)
  assert.equal(toEpochMs('2026-12-03T04:00:42Z'), Date.UTC(2026, 11, 3, 4, 0, 42))
  assert.equal(toEpochMs('nope'), null)
  assert.equal(toEpochMs(undefined), null)
  assert.equal(toEpochMs(-5), null)
  assert.equal(clampPct(17.6), 18)
  assert.equal(clampPct(-3), 0)
  assert.equal(clampPct(140), 100)
  assert.equal(clampPct('42'), 42)
  assert.equal(clampPct(null), null)
  const w = normalizeWindow(raw({ used_pct: 17.6 }), '5h', NOW)
  assert.equal(w.used_pct + w.remaining_pct, 100)
  assert.deepEqual(Object.keys(WINDOWS).sort(), ['5h', '7d'])
})

test('TC-U07 countdown format matches Orca meters: 4d 10h, 3d, 4h 31m, 2h, 45m, <1m', () => {
  assert.equal(formatDuration(4 * DAY + 10 * HOUR + 59 * MIN), '4d 10h')
  assert.equal(formatDuration(3 * DAY + 20 * MIN), '3d')
  assert.equal(formatDuration(4 * HOUR + 31 * MIN + 59_000), '4h 31m')
  assert.equal(formatDuration(2 * HOUR), '2h')
  assert.equal(formatDuration(45 * MIN), '45m')
  assert.equal(formatDuration(59_000), '<1m')
  assert.equal(formatDuration(0), '<1m')
  assert.equal(formatDuration(-1), '')
})

test('TC-U08 stale age text: "31분 전", "2시간 전", "3일 전"', () => {
  assert.equal(formatAge(31 * MIN + 59_000), '31분 전')
  assert.equal(formatAge(59 * MIN), '59분 전')
  assert.equal(formatAge(2 * HOUR + 10 * MIN), '2시간 전')
  assert.equal(formatAge(47 * HOUR), '47시간 전')
  assert.equal(formatAge(3 * DAY + HOUR), '3일 전')
  assert.equal(formatAge(20_000), '방금')
  assert.equal(formatAge(-1), '')
  assert.equal(formatAge(Number.NaN), '')
})

test('TC-U09 usage cache: a failed or empty read keeps the last valid value per window; newer values win', () => {
  const cache = createUsageCache()
  const ok = { provider: 'codex', raws: { '5h': raw({ used_pct: 20, captured_at: NOW - 2 * MIN }), '7d': raw({ used_pct: 30, resets_at: NOW + DAY, captured_at: NOW - 2 * MIN }) } }
  let v = cache.apply('codex', ok, NOW)
  assert.equal(v.windows['5h'].used_pct, 20)
  assert.equal(v.windows['5h'].held, false)

  // file locked / rotated once: error result -> last value shown, flagged as held, still ages normally
  v = cache.apply('codex', { provider: 'codex', error: 'EBUSY', raws: { '5h': null, '7d': null } }, NOW + MIN)
  assert.equal(v.error, 'EBUSY')
  assert.equal(v.windows['5h'].state, 'ok')
  assert.equal(v.windows['5h'].used_pct, 20)
  assert.equal(v.windows['5h'].held, true)
  v = cache.apply('codex', { provider: 'codex', error: 'EBUSY', raws: {} }, NOW + 40 * MIN)
  assert.equal(v.windows['5h'].state, 'stale', 'held values still go stale by their own capture time')

  // a read that succeeds but has no value for one window keeps that window, updates the other
  v = cache.apply('codex', { provider: 'codex', raws: { '5h': null, '7d': raw({ used_pct: 35, resets_at: NOW + DAY, captured_at: NOW + 41 * MIN }) } }, NOW + 41 * MIN)
  assert.equal(v.windows['7d'].used_pct, 35)
  assert.equal(v.windows['5h'].used_pct, 20)

  // an older observation never replaces a newer one; an invalid one never replaces a valid one
  v = cache.apply('codex', { provider: 'codex', raws: { '7d': raw({ used_pct: 99, resets_at: NOW + DAY, captured_at: NOW }) } }, NOW + 42 * MIN)
  assert.equal(v.windows['7d'].used_pct, 35)
  v = cache.apply('codex', { provider: 'codex', raws: { '7d': raw({ used_pct: 'x', captured_at: NOW + 42 * MIN }) } }, NOW + 42 * MIN)
  assert.equal(v.windows['7d'].used_pct, 35)

  // a source that explicitly disables a window clears it
  v = cache.apply('codex', { provider: 'codex', raws: { '7d': { disabled: true } } }, NOW + 43 * MIN)
  assert.equal(v.windows['7d'].state, 'none')
  assert.equal(v.windows['7d'].reason, 'disabled')

  // providers are kept apart
  assert.equal(cache.apply('gemini', { provider: 'gemini', error: 'missing', raws: {} }, NOW).windows['5h'].state, 'none')
})

test('TC-U10 an account change or an unverifiable account drops both cached windows at once; the key never serializes', () => {
  const cache = createUsageCache()
  const both = (used, gen) => ({ provider: 'codex', raws: { '5h': raw({ used_pct: used }), '7d': raw({ used_pct: used, resets_at: NOW + DAY }) }, [ACCOUNT_GENERATION]: gen })
  let v = cache.apply('codex', both(20, 'aaaaaaaaaaaaaaaa'), NOW)
  assert.equal(v.windows['5h'].used_pct, 20)
  v = cache.apply('codex', { provider: 'codex', error: 'EBUSY', raws: {} }, NOW + MIN)
  assert.equal(v.windows['7d'].held, true, 'transient error without account info keeps the values')
  v = cache.apply('codex', { provider: 'codex', raws: { '5h': null, '7d': null }, [ACCOUNT_GENERATION]: 'bbbbbbbbbbbbbbbb' }, NOW + 2 * MIN)
  assert.equal(v.windows['5h'].state, 'none', 'other account: 5h dropped')
  assert.equal(v.windows['7d'].state, 'none', 'other account: 7d dropped')
  v = cache.apply('codex', both(30, 'bbbbbbbbbbbbbbbb'), NOW + 3 * MIN)
  assert.equal(v.windows['5h'].used_pct, 30)
  v = cache.apply('codex', { provider: 'codex', error: 'account_unverified', raws: {} }, NOW + 4 * MIN)
  assert.equal(v.windows['5h'].state, 'none')
  assert.equal(v.windows['7d'].state, 'none')
  assert.equal(v.windows['7d'].held, false)
  v = cache.apply('codex', both(40, 'bbbbbbbbbbbbbbbb'), NOW + 5 * MIN)
  const text = JSON.stringify(v)
  assert.ok(!text.includes('bbbbbbbbbbbbbbbb'), 'generation key not in the displayed result')
})
