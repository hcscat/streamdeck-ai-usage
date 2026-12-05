// TC-D01..D07 project state reduction (bridge/src/deck-state.mjs), TC-R01..R05 key rendering (core/render.mjs),
// TC-K01..K08 key painter / timers (core/key-painter.mjs, core/deck-scheduler.mjs).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildDeckState, projectDeckState, opaqueKey, reconcileFailures, STATE_SCHEMA, HEARTBEAT_MS as BRIDGE_HEARTBEAT_MS, EXPIRE_MS as BRIDGE_EXPIRE_MS } from '../bridge/src/deck-state.mjs'
import { HEARTBEAT_MS, EXPIRE_MS, validateProjects } from '../core/state.mjs'
import { createKeyPainter, createSerialRunner } from '../core/key-painter.mjs'
import { nextProjectTickMs, usageProvidersNeeded, nextUsageTickMs } from '../core/deck-scheduler.mjs'
import { renderProjectKey, renderUsageKey, usageLines, attentionPhase, COLORS } from '../core/render.mjs'
import { normalizeWindow } from '../core/usage.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { assertNoSensitiveKeys, assertNoPathValues, ROOT, MIN, HOUR, DAY } from './helpers.mjs'

const NOW = Date.UTC(2026, 11, 3, 3, 0, 0)
const ws = (id, state, over = {}) => ({
  id,
  kind: 'worktree',
  name: `proj-${id}`,
  project: 'repo',
  projectId: 'p1',
  path: `C:\\private\\${id}`,
  branch: 'main',
  hostId: 'local',
  status: { state, unread: false, terminalCount: 1, lastActivityAt: NOW - MIN },
  ...over
})
const agent = (state, over = {}) => ({ terminalId: 't1', title: 'secret prompt text', agent: 'claude', state, stateStartedAt: NOW - MIN, sessionId: 's-1', task: { title: 'task' }, ...over })

test('TC-D01 priority: attention > failure > working > done_unread > done > idle', () => {
  assert.equal(projectDeckState(ws('a', 'working'), [agent('working'), agent('waiting')]), 'attention')
  assert.equal(projectDeckState(ws('a', 'working'), [agent('working')], { failed: true }), 'failure')
  assert.equal(projectDeckState(ws('a', 'working'), [agent('working'), agent('done')]), 'working')
  assert.equal(projectDeckState(ws('a', 'done', { status: { state: 'done', unread: true, terminalCount: 1, lastActivityAt: 1 } }), []), 'done_unread')
  assert.equal(projectDeckState(ws('a', 'done'), [agent('done')]), 'done')
  assert.equal(projectDeckState(ws('a', 'inactive'), []), 'idle')
  assert.equal(projectDeckState(ws('a', 'active'), []), 'idle')
})

test('TC-D02 "permission" workspace status or blocked/waiting agents -> attention (approval and question merged)', () => {
  assert.equal(projectDeckState(ws('a', 'permission'), []), 'attention')
  assert.equal(projectDeckState(ws('a', 'done'), [agent('blocked')]), 'attention')
  assert.equal(projectDeckState(ws('a', 'done'), [agent('waiting')]), 'attention')
  assert.equal(projectDeckState(ws('a', 'working'), [agent('waiting')], { failed: true }), 'attention')
})

test('TC-D03 local rows only (hostId null = project-group folder on this machine), opaque keys, no paths/branch/raw ids', () => {
  const state = buildDeckState({
    workspaces: [
      ws('C:\\Users\\someone\\repo-a', 'working'),
      ws('b', 'done', { hostId: 'runtime:example-remote' }),
      ws('c', 'permission', { hostId: null, kind: 'folder', name: 'C:\\Users\\someone\\notes' }),
      ws('d', 'done', { hostId: 'ssh:box' })
    ],
    agentsByWorkspace: { 'C:\\Users\\someone\\repo-a': [agent('working')], c: [agent('waiting')] },
    outcomes: {},
    now: NOW
  })
  assert.equal(state.schema, STATE_SCHEMA.schema)
  assert.equal(state.kind, STATE_SCHEMA.kind)
  assert.equal(state.heartbeat_at, new Date(NOW).toISOString())
  assert.equal(state.projects.length, 2)
  for (const p of state.projects) assert.match(p.key, /^local::ws_[0-9a-f]{16}$/)
  assert.equal(state.projects[0].key, opaqueKey('local', 'C:\\Users\\someone\\repo-a'))
  assert.notEqual(opaqueKey('local', 'c'), opaqueKey(null, 'c'), 'host is part of the key')
  const p = state.projects[0]
  assert.equal(p.deck_state, 'working')
  assert.deepEqual(p.counts, { working: 1, attention: 0, done: 0 })
  assert.equal(p.name, 'proj-C:\\Users\\someone\\repo-a'.split('\\').pop())
  assert.equal(state.projects[1].kind, 'folder')
  assert.equal(state.projects[1].name, 'notes', 'path-like names reduced to their last segment')
  assert.equal(state.projects[1].deck_state, 'attention')
  for (const q of state.projects) {
    assert.equal(q.workspace_id, undefined)
    assert.equal(q.branch, undefined)
  }
  assertNoSensitiveKeys(assert, state)
  assertNoPathValues(assert, state)
  assert.ok(!JSON.stringify(state).includes('private'))
  assert.ok(!JSON.stringify(state).includes('someone'))
  assert.ok(!JSON.stringify(state).includes('secret prompt'))
  assert.equal(validateProjects(state.projects).invalid, 0, 'bridge output passes the Stream Deck reader')
})

test('TC-D04 attention blinks at 1 Hz for the first 12 s, then stays steady high-contrast orange', () => {
  assert.equal(attentionPhase(NOW, NOW), 'on')
  assert.equal(attentionPhase(NOW, NOW + 500), 'off')
  assert.equal(attentionPhase(NOW, NOW + 1000), 'on')
  assert.equal(attentionPhase(NOW, NOW + 11_999), 'off')
  assert.equal(attentionPhase(NOW, NOW + 12_000), 'steady')
  assert.equal(attentionPhase(NOW, NOW + HOUR), 'steady')
})

test('TC-R01 project key: 144x144 SVG, alias shown, XML escaped, Korean label, state colour', () => {
  const k = renderProjectKey({ label: 'A&B<x>', deck_state: 'attention', counts: { working: 1, attention: 2, done: 0 }, attentionSince: NOW, now: NOW + 20_000, connected: true })
  assert.match(k.svg, /^<svg[^>]+viewBox="0 0 144 144"/)
  assert.ok(k.svg.includes('A&amp;B&lt;x&gt;'))
  assert.ok(k.svg.includes('확인필요'))
  assert.ok(k.svg.includes(COLORS.attention))
  const off = renderProjectKey({ label: 'web', deck_state: 'working', counts: { working: 1, attention: 0, done: 0 }, now: NOW, connected: false })
  assert.ok(off.svg.includes('연결 끊김'))
})

test('TC-R02 render hash ignores heartbeat-only updates; countdown changes at minute resolution only', () => {
  const usage = normalizeWindow({ used_pct: 37, resets_at: NOW + 2 * HOUR + 15 * MIN + 30_000, captured_at: NOW - MIN }, '5h', NOW)
  const a = renderUsageKey({ provider: 'claude', window: '5h', mode: 'remaining', usage, now: NOW })
  const b = renderUsageKey({ provider: 'claude', window: '5h', mode: 'remaining', usage, now: NOW + 20_000 })
  assert.equal(a.hash, b.hash)
  const c = renderUsageKey({ provider: 'claude', window: '5h', mode: 'remaining', usage, now: NOW + 61_000 })
  assert.notEqual(a.hash, c.hash)
  const p1 = renderProjectKey({ label: 'web', deck_state: 'working', counts: { working: 1, attention: 0, done: 0 }, now: NOW, connected: true })
  const p2 = renderProjectKey({ label: 'web', deck_state: 'working', counts: { working: 1, attention: 0, done: 0 }, now: NOW + 15_000, connected: true })
  assert.equal(p1.hash, p2.hash)
})

test('TC-R03 usage key text for the four states: 남음 63% / 리셋됨 / N분 전 (stale) / --', () => {
  const w = (over) => normalizeWindow({ used_pct: 37, resets_at: NOW + 2 * HOUR, captured_at: NOW - MIN, ...over }, '5h', NOW)
  const ok = usageLines(w({}), 'remaining', NOW)
  assert.equal(ok.big, '63%')
  assert.equal(ok.sub, '남음')
  assert.equal(ok.foot, '2h')
  assert.equal(usageLines(w({}), 'used', NOW).sub, '사용')
  assert.equal(usageLines(w({}), 'used', NOW).big, '37%')
  assert.equal(usageLines(w({ used_pct: 0 }), 'remaining', NOW).big, '100%')
  assert.equal(usageLines(w({ resets_at: NOW - 1 }), 'remaining', NOW).big, '리셋됨')
  const stale = usageLines(w({ captured_at: NOW - 31 * MIN }), 'remaining', NOW)
  assert.equal(stale.big, '63%')
  assert.equal(stale.foot, '31분 전')
  assert.equal(stale.stale, true)
  assert.equal(usageLines(w({ resets_at: 0 }), 'remaining', NOW).big, '--')
})

test('TC-R04 usage key SVG carries provider + window title; stale is not dimmed (Phase 1 feedback 1) but marked', () => {
  const usage = normalizeWindow({ used_pct: 37, resets_at: NOW + 2 * HOUR, captured_at: NOW - 40 * MIN }, '5h', NOW)
  const k = renderUsageKey({ provider: 'codex', window: '5h', mode: 'remaining', usage, now: NOW })
  assert.ok(k.svg.includes('Codex 5h'))
  assert.ok(!k.svg.includes('opacity="0.45"'), 'stale keeps full contrast')
  assert.ok(k.svg.includes('stroke-dasharray'), 'stale marker')
  const g = renderUsageKey({ provider: 'gemini', window: '7d', mode: 'used', usage: normalizeWindow(null, '7d', NOW), now: NOW })
  assert.ok(g.svg.includes('Gemini 7d'))
  assert.ok(g.svg.includes('--'))
})

test('TC-D05 unknown state: no status and no agent roster; list/status/64-row truncation is reported', () => {
  assert.equal(projectDeckState({ id: 'a', hostId: 'local' }, null), 'unknown')
  assert.equal(projectDeckState(ws('a', 'working'), null), 'working', 'status alone still counts')
  const rows = Array.from({ length: 70 }, (_, i) => ws(`w${i}`, 'inactive', i === 0 ? { status: undefined } : {}))
  const st = buildDeckState({ workspaces: rows, agentsByWorkspace: {}, now: NOW, bridge: { list_truncated: true, status_truncated: true } })
  assert.equal(st.projects.length, 64)
  assert.equal(st.projects[0].deck_state, 'unknown')
  assert.equal(st.projects[0].agents_source, 'none')
  assert.equal(st.bridge.projects_truncated, true)
  assert.equal(st.bridge.projects_total, 70)
  assert.equal(st.bridge.list_truncated, true)
  assert.equal(st.bridge.status_truncated, true)
  assert.equal(validateProjects(st.projects).invalid, 0)
})

test('TC-D06 failures carry pane, terminal, session and time; roster refresh drops orphans and restarted panes', () => {
  const failures = new Map([
    ['tab:1', { ws: 'a', terminalId: 't1', sessionId: 's-1', at: NOW - 10 * MIN }], // still failed
    ['tab:2', { ws: 'a', terminalId: 't2', sessionId: 's-2', at: NOW - 10 * MIN }], // pane closed
    ['tab:3', { ws: 'a', terminalId: 't3', sessionId: 's-3', at: NOW - 10 * MIN }], // new session in the pane
    ['tab:4', { ws: 'a', terminalId: 't4', sessionId: null, at: NOW - 10 * MIN }], // restarted, working again
    ['tab:5', { ws: 'gone', terminalId: 't5', sessionId: null, at: NOW - 10 * MIN }], // workspace removed
    ['tab:6', { ws: 'b', terminalId: 't6', sessionId: null, at: NOW - 10 * MIN }], // roster unknown: kept
    ['tab:7', { ws: 'a', terminalId: null, sessionId: null, at: NOW - 2 * DAY }] // too old
  ])
  const roster = {
    a: [
      agent('done', { terminalId: 't1', sessionId: 's-1', stateStartedAt: NOW - 10 * MIN }),
      agent('done', { terminalId: 't3', sessionId: 's-9', stateStartedAt: NOW - MIN }),
      agent('working', { terminalId: 't4', sessionId: null, stateStartedAt: NOW - MIN })
    ]
  }
  const kept = reconcileFailures(failures, { rosterByWs: roster, listedWs: new Set(['a', 'b']), now: NOW })
  assert.deepEqual([...kept.keys()].sort(), ['tab:1', 'tab:6'])
})

test('TC-D07 heartbeat constants agree between bridge and Stream Deck reader (15 s / 45 s)', () => {
  assert.equal(BRIDGE_HEARTBEAT_MS, 15_000)
  assert.equal(BRIDGE_HEARTBEAT_MS, HEARTBEAT_MS)
  assert.equal(BRIDGE_EXPIRE_MS, EXPIRE_MS)
  assert.equal(EXPIRE_MS, 3 * HEARTBEAT_MS)
})

test('TC-R05 stale usage shows its age; held values too; unknown project state renders "미확인"', () => {
  const w = normalizeWindow({ used_pct: 37, resets_at: NOW + 3 * HOUR, captured_at: NOW - 2 * HOUR - 5 * MIN }, '5h', NOW)
  assert.equal(usageLines(w, 'remaining', NOW).foot, '2시간 전')
  const k = renderProjectKey({ label: 'web', deck_state: 'unknown', now: NOW, connected: true })
  assert.ok(k.svg.includes('미확인'))
})

test('TC-K01 painter records the render hash only after setImage succeeds', async () => {
  const sent = []
  let fail = true
  const painter = createKeyPainter({
    setImage: async (id, svg) => {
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

test('TC-K05 sub-second timer only while a visible attention key blinks; none without visible keys', () => {
  const hb = NOW - 10_000
  const deck = { connected: true, heartbeatAt: hb }
  assert.equal(nextProjectTickMs({ visible: [], deck, now: NOW }), null)
  const blink = nextProjectTickMs({ visible: [{ deck_state: 'attention', attentionSince: NOW - 1200 }], deck, now: NOW })
  assert.ok(blink > 0 && blink <= 500, `blink tick ${blink}`)
  const steady = nextProjectTickMs({ visible: [{ deck_state: 'attention', attentionSince: NOW - 60_000 }], deck, now: NOW })
  assert.ok(steady > 1000, `steady attention needs no fast tick (${steady})`)
  const idle = nextProjectTickMs({ visible: [{ deck_state: 'working', attentionSince: null }], deck, now: NOW })
  assert.ok(idle >= EXPIRE_MS - 10_000 && idle <= EXPIRE_MS - 10_000 + 100, `wakes at heartbeat expiry (${idle})`)
  const blinkEnds = nextProjectTickMs({ visible: [{ deck_state: 'attention', attentionSince: NOW - 11_900 }], deck, now: NOW })
  assert.ok(blinkEnds <= 500)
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
  assert.equal(handlers.length, 2, 'project and usage actions')
  for (const body of handlers) assert.match(body, /if \(!handles\.has\(ev\.action\.id\)\) return/)
})
