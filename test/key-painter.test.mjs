// TC-K01..K04, K06..K08: key painter / serial runner (core/key-painter.mjs) and the usage scheduler
// (core/deck-scheduler.mjs); TC-S03/S04: the shared JSON reader (core/atomic-file.mjs readJsonSafe).
// Ported from the Phase 1 suites when the Orca project status (bridge, state.json, K05 blink timer) was removed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createKeyPainter, createSerialRunner } from '../core/key-painter.mjs'
import { usageProvidersNeeded, nextUsageTickMs } from '../core/deck-scheduler.mjs'
import { readJsonSafe } from '../core/atomic-file.mjs'
import { ROOT, tempDir, rmrf } from './helpers.mjs'

test('TC-K01 painter records the render hash only after setImage succeeds', async () => {
  const sent = []
  let fail = true
  const painter = createKeyPainter({
    setImage: async (id) => {
      sent.push(id)
      if (fail) throw new Error('device busy')
    }
  })
  const img = { svg: '<svg/>', hash: 'h1' }
  assert.equal(await painter.paint('k1', img), false)
  assert.equal(painter.lastHash('k1'), undefined)
  fail = false
  assert.equal(await painter.paint('k1', img), true, 'retried because the first one failed')
  assert.equal(await painter.paint('k1', img), false, 'same hash skipped')
  assert.deepEqual(sent, ['k1', 'k1'])
  assert.equal(painter.errors(), 1)
})

test('TC-K02 paints of one key are serialized and the newest image wins', async () => {
  let inFlight = 0
  let max = 0
  const shown = []
  const painter = createKeyPainter({
    setImage: async (id, svg) => {
      inFlight++
      max = Math.max(max, inFlight)
      await new Promise((r) => setTimeout(r, 5))
      shown.push(svg)
      inFlight--
    }
  })
  await Promise.all([1, 2, 3, 4].map((n) => painter.paint('k', { svg: `s${n}`, hash: `h${n}` })))
  assert.equal(max, 1)
  assert.equal(shown.at(-1), 's4')
  assert.equal(painter.lastHash('k'), 'h4')
})

test('TC-K03 forget() on willDisappear clears the cache so the key repaints when it reappears', async () => {
  let n = 0
  const painter = createKeyPainter({ setImage: async () => void n++ })
  const img = { svg: 'a', hash: 'a' }
  await painter.paint('k', img)
  await painter.paint('k', img)
  painter.forget('k')
  await painter.paint('k', img)
  assert.equal(n, 2)
  assert.equal(painter.size(), 1)
  painter.forget('k')
  assert.equal(painter.size(), 0)
})

test('TC-K04 serial runner: never concurrent, bursts coalesced, errors reported and swallowed', async () => {
  let running = 0
  let max = 0
  let runs = 0
  const errors = []
  const run = createSerialRunner(
    async () => {
      running++
      max = Math.max(max, running)
      runs++
      await new Promise((r) => setTimeout(r, 10))
      running--
      if (runs === 1) throw new Error('first fails')
    },
    (e) => errors.push(e.message)
  )
  await Promise.all([run(), run(), run(), run(), run()])
  assert.equal(max, 1)
  assert.ok(runs <= 2, `${runs} runs for a burst of 5`)
  assert.deepEqual(errors, ['first fails'])
  await run()
  assert.ok(runs >= 2)
})

test('TC-K06 usage collection runs only for providers with a visible key; countdown wakes at minute boundaries', () => {
  assert.equal(usageProvidersNeeded([]).size, 0)
  assert.deepEqual([...usageProvidersNeeded([{ provider: 'codex' }, { provider: 'codex' }, { provider: 'claude' }])].sort(), ['claude', 'codex'])
  assert.deepEqual([...usageProvidersNeeded([{ provider: 'bogus' }, {}])], ['claude'], 'unknown/missing provider falls back to the default')
  const t = nextUsageTickMs(Date.UTC(2026, 11, 3, 3, 0, 50))
  assert.ok(t > 0 && t <= 10_000 + 50, `next tick ${t}`)
  assert.ok(nextUsageTickMs(Date.UTC(2026, 11, 3, 3, 0, 1)) <= 15_000)
})

test('TC-K07 a setImage that finishes after forget() (key gone / reappeared) never records its hash', async () => {
  let release
  const gate = new Promise((r) => (release = r))
  let calls = 0
  const painter = createKeyPainter({
    setImage: async () => {
      calls++
      if (calls === 1) await gate // first send is slow
    }
  })
  const img = { svg: 'a', hash: 'h-a' }
  const first = painter.paint('k', img)
  await new Promise((r) => setImmediate(r))
  painter.forget('k') // willDisappear while the first send is in flight
  release()
  await first
  assert.equal(painter.lastHash('k'), undefined, 'stale completion is ignored (new generation)')
  assert.equal(await painter.paint('k', img), true, 'the reappeared key gets the image again')
  assert.equal(calls, 2)
  assert.equal(painter.lastHash('k'), 'h-a')
})

test('TC-K08 settings events update the active key list only for keys that have a live handle', () => {
  const src = fs.readFileSync(path.join(ROOT, 'streamdeck', 'src', 'plugin.ts'), 'utf8')
  const handlers = [...src.matchAll(/override onDidReceiveSettings\([^)]*\) \{([\s\S]*?)\n  \}/g)].map((m) => m[1])
  assert.equal(handlers.length, 1, 'the usage action only')
  for (const body of handlers) assert.match(body, /if \(!handles\.has\(id\)\) return/)
})

test('TC-S03 reader rejects oversized (checked on the open handle), corrupt, wrong schema and missing files', () => {
  const dir = tempDir('snap-')
  try {
    const f = path.join(dir, 'claude-usage.json')
    fs.writeFileSync(f, JSON.stringify({ schema: 1, pad: 'x'.repeat(5000) }))
    assert.equal(readJsonSafe(f, { maxBytes: 1024 }).code, 'too_large')
    fs.writeFileSync(f, '{"schema":1,')
    assert.equal(readJsonSafe(f).code, 'invalid_json')
    fs.writeFileSync(f, '﻿{"schema":1}')
    assert.deepEqual(readJsonSafe(f).value, { schema: 1 }, 'a UTF-8 BOM is accepted')
    fs.writeFileSync(f, JSON.stringify({ schema: 2 }))
    assert.equal(readJsonSafe(f, { schema: 1 }).code, 'schema_mismatch')
    fs.writeFileSync(f, '[]')
    assert.equal(readJsonSafe(f).code, 'schema_mismatch')
    assert.equal(readJsonSafe(path.join(dir, 'missing.json')).code, 'missing')
  } finally {
    rmrf(dir)
  }
})

test('TC-S04 reader refuses junctions / symlinks anywhere under the root (reparse points)', (t) => {
  const dir = tempDir('snap-')
  try {
    const real = path.join(dir, 'real')
    fs.mkdirSync(real)
    fs.writeFileSync(path.join(real, 'claude-usage.json'), '{"schema":1}')
    const junction = path.join(dir, 'via-junction')
    try {
      fs.symlinkSync(real, junction, 'junction')
    } catch (e) {
      return t.skip(`cannot create junction: ${e.code}`)
    }
    const r = readJsonSafe(path.join(junction, 'claude-usage.json'), { root: dir })
    assert.equal(r.ok, false)
    assert.equal(r.code, 'reparse_point')
    assert.equal(readJsonSafe(path.join(real, 'claude-usage.json'), { root: dir }).ok, true)
    try {
      fs.symlinkSync(path.join(real, 'claude-usage.json'), path.join(real, 'link.json'), 'file')
      assert.equal(readJsonSafe(path.join(real, 'link.json'), { root: dir }).code, 'reparse_point')
    } catch (e) {
      if (e.code !== 'EPERM') throw e
      t.diagnostic('file symlink needs Developer Mode/admin: junction case still verified')
    }
  } finally {
    rmrf(dir)
  }
})
