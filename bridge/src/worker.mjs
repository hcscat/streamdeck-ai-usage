// local.ai-status-bridge worker: Orca (workspace:read + agent:read) -> state.json, one way.
// - workspace.list({ includeStatus: true }) + agents.list({ workspaceId }) per workspace of this machine
// - agent.status.changed / workspace.created / workspace.removed -> 250 ms debounced refresh
// - refresh every HEARTBEAT_MS (15 s) = heartbeat (state.json heartbeat_at; the deck expires it at 45 s)
// - workspace.list failing -> nothing is written, so the heartbeat ages and the deck shows "연결 끊김"
// - output folder: always %LOCALAPPDATA%\AIStatusDeck in production (Orca passes LOCALAPPDATA,
//   SystemRoot, SYSTEMDRIVE and WINDIR to workers, never AI_STATUS_DECK_LOCAL_ROOTS). An explicit `deck`
//   (tests, explicit environments) must be that same folder (deck_not_default otherwise) and a broken
//   value is fail-closed (dry run). A missing folder is created by ensureTrustedDir: only the last
//   component of that default root, only below an existing trusted parent on the Windows system drive,
//   re-checked (no reparse point, same volume) before state.json is written. Failures are reported as
//   write_code (dry_run_no_folder, deck_not_default, drive_not_fixed, create_parent_missing,
//   create_parent_reparse_point, create_EACCES, ...)
// - failures: remembered per pane with terminal, session and time; dropped when the roster no longer
//   backs them (core logic in deck-state.mjs reconcileFailures)
// - errors are reported by code only; host error messages (which may carry paths) are never logged
// No network, no child processes, no orca runtime files; Node built-ins only.
import path from 'node:path'
import { approvedLocalRoot, deckRootProblem, writeJsonAtomic, ensureTrustedDir } from './atomic-file.mjs'
import { buildDeckState, reconcileFailures, isThisMachine, HEARTBEAT_MS, MAX_PROJECTS } from './deck-state.mjs'

export const ITEM_ID = 'ai-status-bridge'
export const COMMAND_ID = 'ai-status-bridge.refresh'
export const REFRESH_MS = HEARTBEAT_MS
export const DEBOUNCE_MS = 250
const MAX_FAILURES = 256

let current = null

export function deckDir(env = process.env) {
  return approvedLocalRoot('deck', env)
}

/** A host or fs error reduced to a short code (never the message). */
const codeOf = (e) => {
  const c = e?.code
  return typeof c === 'string' && /^[A-Za-z_]{1,40}$/.test(c) ? c : 'error'
}

const TONE = { attention: 'warning', failure: 'danger', working: 'accent', done_unread: 'success', done: 'neutral', idle: 'neutral', unknown: 'neutral' }
const RANK = ['attention', 'failure', 'working', 'done_unread', 'done', 'unknown', 'idle']

export default function activate(orca) {
  if (current) teardown(current) // re-activation: the old generation stops before the new one starts
  const s = {
    orca,
    dir: deckDir(),
    dirProblem: deckRootProblem(),
    closed: false,
    timer: null,
    debounce: null,
    running: null,
    again: false,
    failures: new Map(), // paneKey -> { ws, terminalId, sessionId, at }
    disposables: [],
    last: null
  }
  current = s
  const keep = (d) => {
    if (d && typeof d.dispose === 'function') s.disposables.push(d)
  }
  keep(orca.commands.register(COMMAND_ID, async () => (await refresh(s, 'command')).summary))
  if (orca.panels && typeof orca.panels.handle === 'function') {
    keep(orca.panels.handle('probe', async () => (await refresh(s, 'probe')).probe))
  }
  const kick = () => schedule(s)
  keep(
    orca.events.on('agent.status.changed', (e) => {
      if (s.closed) return
      trackOutcome(s, e)
      kick()
    })
  )
  keep(orca.events.on('workspace.created', () => !s.closed && kick()))
  keep(orca.events.on('workspace.removed', () => !s.closed && kick()))
  s.timer = setInterval(() => refresh(s, 'timer'), REFRESH_MS)
  return refresh(s, 'activate').then(() => undefined)
}

function teardown(s) {
  s.closed = true
  clearInterval(s.timer)
  clearTimeout(s.debounce)
  s.timer = null
  s.debounce = null
  for (const d of s.disposables.splice(0)) {
    try {
      d.dispose()
    } catch {
      // already gone
    }
  }
}

export async function deactivate() {
  const s = current
  if (!s) return
  current = null
  teardown(s)
  try {
    await s.running
  } catch {
    // ignore
  }
}

/** For tests: timers, registrations and remembered failures (no paths). */
export function __debugState() {
  if (!current) return null
  return { timer: current.timer !== null, disposables: current.disposables.length, failures: Object.fromEntries(current.failures) }
}

function trackOutcome(s, e) {
  if (!e || typeof e.paneKey !== 'string') return
  const ws = typeof e.workspaceListId === 'string' ? e.workspaceListId : null
  const main = e.mainAgent
  if (e.state === 'done' && main?.outcome === 'failure' && ws) {
    const at = Number.isFinite(main.stateStartedAt) ? main.stateStartedAt : Number.isFinite(e.receivedAt) ? e.receivedAt : Date.now()
    s.failures.delete(e.paneKey)
    s.failures.set(e.paneKey, { ws, terminalId: typeof e.terminalId === 'string' ? e.terminalId : null, sessionId: typeof e.sessionId === 'string' ? e.sessionId : null, at })
    while (s.failures.size > MAX_FAILURES) s.failures.delete(s.failures.keys().next().value)
  } else {
    s.failures.delete(e.paneKey)
  }
}

function schedule(s) {
  if (s.closed) return
  clearTimeout(s.debounce)
  s.debounce = setTimeout(() => refresh(s, 'event'), DEBOUNCE_MS)
}

async function refresh(s, reason) {
  if (s.closed) return { summary: 'closed', probe: { reason, closed: true } }
  if (s.running) {
    s.again = true
    return s.running
  }
  s.running = (async () => {
    let out
    do {
      s.again = false
      out = await collectAndWrite(s, reason)
    } while (s.again && !s.closed)
    return out
  })()
  try {
    return await s.running
  } finally {
    s.running = null
  }
}

/** The output folder, created when only its last component is missing (never recursive). */
function prepareOutputFolder(dir, problem) {
  if (!dir) return { ok: false, code: problem ?? 'dry_run_no_folder' }
  try {
    return ensureTrustedDir(dir)
  } catch (e) {
    return { ok: false, code: `create_${codeOf(e)}` }
  }
}

async function collectAndWrite(s, reason) {
  const { orca } = s
  const probe = { reason, workspaces_total: 0, this_machine: 0, hosts: {}, status_rows: 0, agents_list: { ok: 0, failed: 0, codes: {} }, deck: {}, wrote: false, write_code: null }
  let state = null
  try {
    const list = await orca.host.call('workspace.list', { includeStatus: true })
    const rows = Array.isArray(list?.workspaces) ? list.workspaces : []
    probe.workspaces_total = rows.length
    probe.list_truncated = list?.truncated === true
    probe.status_truncated = list?.statusTruncated === true
    for (const w of rows) {
      const h = w.hostId == null ? 'null' : String(w.hostId).split(':')[0]
      probe.hosts[h] = (probe.hosts[h] || 0) + 1
      if (w.status) probe.status_rows++
    }
    const mine = rows.filter((w) => isThisMachine(w) && typeof w.id === 'string')
    probe.this_machine = mine.length
    const agentsByWorkspace = {}
    for (const ws of mine.slice(0, MAX_PROJECTS)) {
      if (s.closed) break
      try {
        const r = await orca.host.call('agents.list', { workspaceId: ws.id })
        agentsByWorkspace[ws.id] = Array.isArray(r?.agents) ? r.agents : []
        probe.agents_list.ok++
      } catch (e) {
        probe.agents_list.failed++
        const code = codeOf(e)
        probe.agents_list.codes[code] = (probe.agents_list.codes[code] || 0) + 1
      }
    }
    const now = Date.now()
    s.failures = reconcileFailures(s.failures, { rosterByWs: agentsByWorkspace, listedWs: new Set(rows.map((w) => w.id)), now })
    const outcomes = {}
    for (const f of s.failures.values()) outcomes[f.ws] = { failed: true }
    state = buildDeckState({
      workspaces: mine,
      agentsByWorkspace,
      outcomes,
      now,
      bridge: { agents_list_failed: probe.agents_list.failed, list_truncated: probe.list_truncated, status_truncated: probe.status_truncated }
    })
    for (const p of state.projects) probe.deck[p.deck_state] = (probe.deck[p.deck_state] || 0) + 1
  } catch (e) {
    probe.error = codeOf(e)
  }

  if (state && !s.closed) {
    const folder = prepareOutputFolder(s.dir, s.dirProblem)
    if (folder.ok) {
      if (folder.created) probe.folder_created = true
      const r = writeJsonAtomic(path.join(s.dir, 'state.json'), state, { root: s.dir })
      probe.wrote = r.ok
      probe.write_code = r.ok ? null : r.code
    } else {
      probe.write_code = folder.code
    }
  }

  const top = RANK.find((k) => probe.deck[k]) || 'idle'
  const n = state ? state.projects.length : 0
  const text = probe.error ? '◧ Deck !' : `◧ Deck ${n}`
  const tooltip = [
    'AI Status Deck bridge',
    probe.error ? `오류: ${probe.error} (state.json 갱신 중단)` : `이 PC 프로젝트 ${n}개 · ${RANK.filter((k) => probe.deck[k]).map((k) => `${k} ${probe.deck[k]}`).join(', ') || '없음'}`,
    `agents.list 성공 ${probe.agents_list.ok} / 실패 ${probe.agents_list.failed}`,
    probe.wrote ? 'state.json 기록됨' : `state.json 미기록 (${probe.write_code ?? probe.error ?? 'n/a'})`
  ].join('\n')
  const summary = `${text}\n${tooltip}`
  if (!s.closed) {
    try {
      await orca.host.call('statusBar.update', { id: ITEM_ID, text, tone: probe.error ? 'danger' : TONE[top], tooltip })
    } catch (e) {
      orca.log(`statusBar.update failed: ${codeOf(e)}`)
    }
    const sig = JSON.stringify({ ...probe, reason: undefined })
    if (sig !== s.last) {
      s.last = sig
      orca.log(`probe ${JSON.stringify(probe)}`)
    }
  }
  return { summary, probe }
}
