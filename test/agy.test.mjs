// TC-A01..A03: Gemini usage from the local.agy-usage quota snapshot (gemini-5h / gemini-weekly only).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { isPinnedVolumePath } from '../core/atomic-file.mjs'
import { agyWindowsFromSnapshot, readAgyUsage, defaultAgySnapshotPath } from '../core/agy.mjs'
import { tempDir, rmrf, HOUR, DAY, assertNoSensitiveKeys } from './helpers.mjs'

const NOW = Date.UTC(2026, 11, 3, 0, 0, 0)
const snapshot = (quota, over = {}) => ({
  schema: 1,
  source: 'agy-statusline',
  captured_at: new Date(NOW - 60_000).toISOString(),
  model: { id: 'gemini-x', display_name: 'Gemini X' },
  quota,
  ...over
})

test('TC-A01 maps gemini-5h / gemini-weekly; ignores 3p-* and unknown buckets', () => {
  const w = agyWindowsFromSnapshot(
    snapshot({
      '3p-5h': { remaining_fraction: 0.1, reset_time: new Date(NOW + HOUR).toISOString() },
      '3p-weekly': { remaining_fraction: 0.2, reset_time: new Date(NOW + DAY).toISOString() },
      'gemini-5h': { remaining_fraction: 0.8231614, reset_time: new Date(NOW + 4 * HOUR).toISOString() },
      'gemini-weekly': { remaining_fraction: 0.74492264, reset_time: new Date(NOW + 5 * DAY).toISOString() },
      'gemini-pro': { remaining_fraction: 0 }
    })
  )
  assert.equal(Math.round(w['5h'].used_pct), 18)
  assert.equal(Math.round(w['7d'].used_pct), 26)
  assert.equal(w['5h'].resets_at, NOW + 4 * HOUR)
  assert.equal(w['7d'].captured_at, NOW - 60_000)
  const u = readAgyUsage(null, NOW, { snapshot: snapshot({ 'gemini-5h': { remaining_fraction: 1, reset_time: new Date(NOW + HOUR).toISOString() } }) })
  assert.equal(u.provider, 'gemini')
  assert.equal(u.windows['5h'].state, 'ok')
  assert.equal(u.windows['5h'].remaining_pct, 100)
  assert.equal(u.windows['7d'].state, 'none', 'missing weekly bucket -> no value')
})

test('TC-A02 1970 reset, disabled bucket, wrong schema and corrupt file -> no value without throwing', () => {
  const dead = readAgyUsage(null, NOW, {
    snapshot: snapshot({
      'gemini-5h': { remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z', reset_in_seconds: 0 },
      'gemini-weekly': { remaining_fraction: 0.5, reset_time: new Date(NOW + DAY).toISOString(), disabled: true }
    })
  })
  assert.equal(dead.windows['5h'].state, 'none')
  assert.equal(dead.windows['5h'].reason, 'invalid_reset')
  assert.equal(dead.windows['7d'].state, 'none')
  assert.equal(dead.windows['7d'].reason, 'disabled')

  assert.equal(readAgyUsage(null, NOW, { snapshot: snapshot({}, { schema: 2 }) }).error, 'schema_mismatch')

  const dir = tempDir('agy-')
  try {
    const f = path.join(dir, 'quota-snapshot.json')
    fs.writeFileSync(f, '{not json')
    const bad = readAgyUsage(f, NOW)
    assert.equal(bad.error, 'invalid_json')
    assert.equal(bad.windows['5h'].state, 'none')
    const missing = readAgyUsage(path.join(dir, 'nope.json'), NOW)
    assert.equal(missing.error, 'missing')
  } finally {
    rmrf(dir)
  }
})

test('TC-A03 LIVE (read-only): the real agy snapshot parses to gemini 5h/7d and is left untouched', (t) => {
  const file = defaultAgySnapshotPath(process.env)
  if (!file) return t.skip('no approved Gemini root')
  if (!fs.existsSync(file)) return t.skip('no local agy snapshot')
  const before = fs.statSync(file)
  const bytesBefore = fs.readFileSync(file)
  const u = readAgyUsage(file, Date.now())
  const after = fs.statSync(file)
  assert.equal(u.error, undefined, `read error: ${u.error}`)
  assert.equal(after.mtimeMs, before.mtimeMs)
  assert.ok(fs.readFileSync(file).equals(bytesBefore), 'file bytes unchanged')
  for (const k of ['5h', '7d']) {
    assert.ok(['ok', 'reset', 'stale', 'none'].includes(u.windows[k].state))
  }
  assertNoSensitiveKeys(assert, u)
  if (process.platform === 'win32') {
    if (process.env.AI_STATUS_DECK_LOCAL_ROOTS?.trim()) {
      assert.ok(isPinnedVolumePath(file), 'explicit configuration uses a pinned volume path')
    } else {
      const expected = path.join(process.env.USERPROFILE, '.gemini', 'antigravity-cli', 'quota-mirror', 'quota-snapshot.json')
      assert.ok(file === expected, 'zero-config uses the default profile mirror')
    }
  }
  t.diagnostic(
    `live gemini: 5h=${u.windows['5h'].state}/${u.windows['5h'].remaining_pct}% left, 7d=${u.windows['7d'].state}/${u.windows['7d'].remaining_pct}% left`
  )
})
