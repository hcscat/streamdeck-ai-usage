// Reader side of the one-way bridge -> Stream Deck channel (%LOCALAPPDATA%\AIStatusDeck\state.json).
// Every project row is validated on its own: a malformed row is dropped and counted, the other rows
// stay. Unknown fields are stripped; ids, names and states must match narrow patterns.
import { approvedLocalRoot, readJsonSafe } from './atomic-file.mjs'
import { toEpochMs, CLOCK_SKEW_MS } from './usage.mjs'

export const STATE_SCHEMA = Object.freeze({ schema: 1, kind: 'ai-status-deck/state' })
export const STATE_FILE = 'state.json'
export const STATE_MAX_BYTES = 256 * 1024
/** The bridge rewrites the file at least this often (its refresh timer). */
export const HEARTBEAT_MS = 15_000
/** Older than this (3 missed heartbeats): "연결 끊김", last projects shown dimmed. */
export const EXPIRE_MS = 45_000
export const MAX_PROJECTS = 64

export const DECK_STATES = Object.freeze(['attention', 'failure', 'working', 'done_unread', 'done', 'idle', 'unknown'])
const ORCA_STATES = new Set(['working', 'permission', 'done', 'active', 'inactive'])
const AGENT_SOURCES = new Set(['agents.list', 'workspace_status', 'none'])
const KEY_RE = /^local::ws_[0-9a-f]{16}$/
const PATH_LIKE = /[A-Za-z]:[\\/]|[\\/]{2}|^[\\/]|\.\.[\\/]/
const CONTROL = /[\u0000-\u001f\u007f]/

/** Resolve the shared deck location, verifying any explicit Windows alias against the default. */
export function deckLocation(env = process.env) {
  const dir = approvedLocalRoot('deck', env)
  return { dir, root: dir }
}
export const defaultDeckDir = (env = process.env) => deckLocation(env).dir

const text = (v, max, nullable = false) => {
  if (v === null && nullable) return { ok: true, v: null }
  if (typeof v !== 'string' || v.length === 0 || [...v].length > max || CONTROL.test(v) || PATH_LIKE.test(v)) return { ok: false }
  return { ok: true, v }
}
const count = (v) => Number.isInteger(v) && v >= 0 && v <= 999
const timeOrNull = (v) => v === null || (typeof v === 'number' && Number.isFinite(v) && v >= 0)

/** One row -> a clean copy, or null when anything is off. */
function validateRow(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return null
  if (typeof r.key !== 'string' || !KEY_RE.test(r.key)) return null
  if (r.host_id !== 'local') return null
  if (r.kind !== 'worktree' && r.kind !== 'folder') return null
  const name = text(r.name, 80)
  const project = text(r.project, 80, true)
  if (!name.ok || !project.ok) return null
  if (!DECK_STATES.includes(r.deck_state)) return null
  if (r.orca_state !== null && !ORCA_STATES.has(r.orca_state)) return null
  if (typeof r.unread !== 'boolean') return null
  const c = r.counts
  if (!c || typeof c !== 'object' || !count(c.working) || !count(c.attention) || !count(c.done)) return null
  if (!Array.isArray(r.agent_kinds) || r.agent_kinds.length > 8 || !r.agent_kinds.every((k) => text(k, 32).ok)) return null
  if (!timeOrNull(r.attention_since) || !timeOrNull(r.last_activity_at)) return null
  if (!AGENT_SOURCES.has(r.agents_source)) return null
  return {
    key: r.key,
    host_id: 'local',
    kind: r.kind,
    name: name.v,
    project: project.v,
    deck_state: r.deck_state,
    orca_state: r.orca_state,
    unread: r.unread,
    counts: { working: c.working, attention: c.attention, done: c.done },
    agent_kinds: [...r.agent_kinds],
    attention_since: r.attention_since,
    last_activity_at: r.last_activity_at,
    agents_source: r.agents_source
  }
}

/** @returns {{projects: object[], invalid: number, truncated: boolean}} */
export function validateProjects(rows) {
  const projects = []
  let invalid = 0
  const seen = new Set()
  for (const r of Array.isArray(rows) ? rows : []) {
    const v = validateRow(r)
    if (!v || seen.has(v.key)) {
      invalid++
      continue
    }
    seen.add(v.key)
    projects.push(v)
  }
  const truncated = projects.length > MAX_PROJECTS
  return { projects: projects.slice(0, MAX_PROJECTS), invalid, truncated }
}

/** Turns a readJsonSafe result into what the keys need: connected or not, and why. */
export function interpretDeckState(r, now) {
  if (!r.ok) return { connected: false, reason: r.code, state: null, heartbeatAgeMs: null, heartbeatAt: null, invalidRows: 0 }
  const raw = r.value
  if (!Array.isArray(raw.projects)) return { connected: false, reason: 'schema_mismatch', state: null, heartbeatAgeMs: null, heartbeatAt: null, invalidRows: 0 }
  const v = validateProjects(raw.projects)
  const state = { ...STATE_SCHEMA, heartbeat_at: raw.heartbeat_at, projects: v.projects }
  const base = { state, invalidRows: v.invalid }
  const hb = toEpochMs(raw.heartbeat_at)
  if (hb === null) return { connected: false, reason: 'no_heartbeat', heartbeatAgeMs: null, heartbeatAt: null, ...base }
  if (hb > now + CLOCK_SKEW_MS) return { connected: false, reason: 'clock_backwards', heartbeatAgeMs: now - hb, heartbeatAt: hb, ...base }
  const age = now - hb
  if (age > EXPIRE_MS) return { connected: false, reason: 'heartbeat_expired', heartbeatAgeMs: age, heartbeatAt: hb, ...base }
  return { connected: true, reason: 'ok', heartbeatAgeMs: age, heartbeatAt: hb, ...base }
}

/** @param {{root?: string}} [opts] trusted root, default: the file's folder */
export function readDeckState(file, now, opts = {}) {
  const r = readJsonSafe(file, { ...STATE_SCHEMA, maxBytes: STATE_MAX_BYTES, root: opts.root })
  return interpretDeckState(r, now)
}
