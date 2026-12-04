// Pure reduction: Orca workspace rows + agents -> the projects array of state.json.
//
// Scope (MVP, this machine only): rows with hostId 'local', and rows with hostId null, which Orca
// documents as "a project-group folder on this machine" (host API workspace.list). ssh:* and
// runtime:* rows from remote machines are left out.
//
// Privacy: the raw workspace id can be a path for folder workspaces, so state.json carries only an
// opaque key `local::ws_<16 hex>` (64-bit FNV-1a of host + id). No path, branch, agent title,
// terminal id, session id or task. Names that look like paths are reduced to their last segment.

export const STATE_SCHEMA = Object.freeze({ schema: 1, kind: 'ai-status-deck/state' })
export const MAX_PROJECTS = 64
/** The worker's refresh period doubles as the heartbeat; must equal core/state.mjs (TC-D07). */
export const HEARTBEAT_MS = 15_000
export const EXPIRE_MS = 45_000
/** A failure older than this is dropped even if Orca never reports the pane again. */
export const FAILURE_MAX_AGE_MS = 24 * 60 * 60 * 1000
const NEEDS_PERSON = new Set(['waiting', 'blocked'])
const ORCA_STATES = new Set(['working', 'permission', 'done', 'active', 'inactive'])

/** 64-bit FNV-1a over UTF-16 code units, as 16 hex digits. */
function fnv1a64(text) {
  let h = 0xcbf29ce484222325n
  for (let i = 0; i < text.length; i++) {
    h ^= BigInt(text.charCodeAt(i))
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn
  }
  return h.toString(16).padStart(16, '0')
}

/** Opaque, stable binding key for a workspace (PI slot binding = host + workspace). */
export function opaqueKey(hostId, id) {
  return `local::ws_${fnv1a64(`${hostId === null || hostId === undefined ? 'null' : String(hostId)}\u0000${String(id)}`)}`
}

export const isThisMachine = (ws) => ws?.hostId === 'local' || ws?.hostId === null

/** Display text without paths, control characters or surrounding noise; null when nothing is left. */
export function displayText(value, max = 80) {
  if (value === null || value === undefined) return null
  let s = String(value).replace(/[\u0000-\u001f\u007f]/g, ' ')
  if (/[\\/]/.test(s) || /^[A-Za-z]:/.test(s)) {
    const parts = s.split(/[\\/]+/).filter((p) => p && p !== '.' && p !== '..' && !/^[A-Za-z]:$/.test(p))
    s = parts.length ? parts[parts.length - 1] : ''
  }
  s = s.replace(/^[A-Za-z]:/, '').replace(/\.\.+/g, '.').trim()
  const chars = [...s]
  if (chars.length === 0) return null
  return chars.length > max ? chars.slice(0, max).join('') : s
}

/**
 * attention (approval or question: Orca cannot tell them apart) > failure > working
 * > done_unread > done > idle; `unknown` when there is neither a status nor an agent roster.
 * @param {any} ws workspace.list row
 * @param {any[]|null} agents agents.list result, or null when it could not be read
 */
export function projectDeckState(ws, agents, extra = {}) {
  const known = Array.isArray(agents)
  const list = known ? agents : []
  const st = ORCA_STATES.has(ws?.status?.state) ? ws.status.state : null
  if (!known && st === null) return 'unknown'
  if (st === 'permission' || list.some((a) => NEEDS_PERSON.has(a?.state))) return 'attention'
  if (extra.failed) return 'failure'
  if (st === 'working' || list.some((a) => a?.state === 'working')) return 'working'
  if (st === 'done' && ws.status.unread === true) return 'done_unread'
  if (st === 'done' || list.some((a) => a?.state === 'done')) return 'done'
  return 'idle'
}

const finiteOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)

/**
 * Drops failures Orca no longer backs: workspace gone, pane's terminal gone from the roster, a new
 * session in the pane, the agent running again since the failure, or older than FAILURE_MAX_AGE_MS.
 * Workspaces whose roster could not be read keep their failures.
 * @param {Map<string, {ws: string, terminalId: string|null, sessionId: string|null, at: number}>} failures
 * @param {{rosterByWs: Record<string, any[]|undefined>, listedWs: Set<string>, now: number}} ctx
 */
export function reconcileFailures(failures, { rosterByWs, listedWs, now }) {
  const kept = new Map()
  for (const [pane, f] of failures) {
    if (!listedWs.has(f.ws)) continue
    if (!(now - f.at <= FAILURE_MAX_AGE_MS)) continue
    const roster = rosterByWs[f.ws]
    if (Array.isArray(roster)) {
      if (!f.terminalId) {
        if (roster.length === 0) continue
      } else {
        const a = roster.find((x) => x?.terminalId === f.terminalId)
        if (!a) continue
        if (f.sessionId && a.sessionId && a.sessionId !== f.sessionId) continue
        if (a.state !== 'done' && finiteOrNull(a.stateStartedAt) !== null && a.stateStartedAt > f.at) continue
      }
    }
    kept.set(pane, f)
  }
  return kept
}

const count = (n) => Math.min(999, n)

/**
 * @param {{workspaces: any[], agentsByWorkspace?: Record<string, any[]|undefined>, outcomes?: Record<string, {failed?: boolean}>, now: number, bridge?: object}} input
 */
export function buildDeckState({ workspaces, agentsByWorkspace = {}, outcomes = {}, now, bridge = {} }) {
  const projects = []
  const mine = (workspaces || []).filter((ws) => isThisMachine(ws) && typeof ws.id === 'string' && ws.id.length > 0)
  for (const ws of mine.slice(0, MAX_PROJECTS)) {
    const agents = Array.isArray(agentsByWorkspace[ws.id]) ? agentsByWorkspace[ws.id] : null
    const list = agents ?? []
    const waitingSince = list.filter((a) => NEEDS_PERSON.has(a?.state)).map((a) => finiteOrNull(a.stateStartedAt)).filter((v) => v !== null)
    const deck_state = projectDeckState(ws, agents, outcomes[ws.id] || {})
    projects.push({
      key: opaqueKey(ws.hostId, ws.id),
      host_id: 'local',
      kind: ws.kind === 'folder' ? 'folder' : 'worktree',
      name: displayText(ws.name) ?? displayText(ws.project) ?? '이름 없음',
      project: displayText(ws.project),
      deck_state,
      orca_state: ORCA_STATES.has(ws.status?.state) ? ws.status.state : null,
      unread: ws.status?.unread === true,
      counts: {
        working: count(list.filter((a) => a?.state === 'working').length),
        attention: count(list.filter((a) => NEEDS_PERSON.has(a?.state)).length),
        done: count(list.filter((a) => a?.state === 'done').length)
      },
      agent_kinds: [...new Set(list.map((a) => (typeof a?.agent === 'string' ? displayText(a.agent, 32) : null)).filter(Boolean))].slice(0, 8),
      attention_since: waitingSince.length ? Math.min(...waitingSince) : null,
      last_activity_at: finiteOrNull(ws.status?.lastActivityAt),
      agents_source: agents ? 'agents.list' : ws.status ? 'workspace_status' : 'none'
    })
  }
  return {
    ...STATE_SCHEMA,
    writer: 'local.ai-status-bridge',
    heartbeat_at: new Date(now).toISOString(),
    bridge: {
      agents_list_failed: Number.isInteger(bridge.agents_list_failed) ? bridge.agents_list_failed : 0,
      list_truncated: bridge.list_truncated === true,
      status_truncated: bridge.status_truncated === true,
      projects_truncated: mine.length > MAX_PROJECTS,
      projects_total: mine.length
    },
    projects
  }
}
