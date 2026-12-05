// Project key settings and the Property Inspector project list (Phase 1 feedback 3: pick a project from a
// dropdown instead of typing an opaque key). Pure: no I/O, no SDK. The PI renders `items` with
// sdpi-components v4 (`<sdpi-select datasource="getProjects" hot-reload label-setting="projectName">`),
// which binds labels as text, never HTML. Labels come only from rows core/state.mjs already validated
// (no control characters, no path-like names) and are cut to a short display length here.

export const PROJECT_SOURCE_EVENT = 'getProjects'
export const WAITING_LABEL = 'Orca 브리지 연결 대기 중...'
export const EMPTY_LABEL = '표시할 로컬 프로젝트 없음'
export const MISSING_GROUP = '목록에 없음'
export const PREVIOUS_LABEL = '이전 선택'
export const ALIAS_MAX = 6

/** @typedef {{label: string, value?: string, disabled?: boolean, children?: {label: string, value: string}[]}} ProjectItem */
const NAME_MAX = 80
const LABEL_MAX = 40

const KEY_RE = /^local::ws_[0-9a-f]{16}$/
const PATH_LIKE = /[A-Za-z]:[\\/]|[\\/]{2}|^[\\/]|\.\.[\\/]/
// C0/C1 controls, zero-width and bidi overrides: invisible characters that could disguise a label.
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const cut = (s, max) => {
  const chars = [...s]
  return chars.length > max ? chars.slice(0, max).join('') : s
}

/** A display/snapshot name, or null when it is not one state.json could have carried. */
function cleanName(v) {
  if (typeof v !== 'string') return null
  const s = v.replace(INVISIBLE, '').trim()
  if (s.length === 0 || [...s].length > NAME_MAX || PATH_LIKE.test(s)) return null
  return s
}

/**
 * Settings as stored by the Stream Deck app (the PI writes them): only known fields, each checked.
 * @returns {{projectKey?: string, alias?: string, projectName?: string}}
 */
export function sanitizeProjectSettings(raw) {
  const out = {}
  if (!raw || typeof raw !== 'object') return out
  if (typeof raw.projectKey === 'string' && KEY_RE.test(raw.projectKey)) out.projectKey = raw.projectKey
  if (typeof raw.alias === 'string') {
    const alias = cut(raw.alias.replace(INVISIBLE, '').trim(), ALIAS_MAX)
    if (alias) out.alias = alias
  }
  const name = cleanName(raw.projectName)
  if (name) out.projectName = name
  return out
}

/**
 * The plugin's in-memory view of a key's settings: the stored settings with the selected project's current
 * name as projectName. Never written back: the Property Inspector is the only settings writer (its
 * label-setting stores the name chosen in the dropdown). Returns the same object when nothing changes.
 */
export function projectView(settings, project) {
  if (!project || settings?.projectKey !== project.key) return settings
  const name = cleanName(project.name)
  if (!name || settings.projectName === name) return settings
  return { ...settings, projectName: name }
}

/** The key's top line: alias > current project name > snapshot name > "미지정". */
export function projectLabel(settings, project) {
  return settings?.alias || project?.name || settings?.projectName || '미지정'
}

/**
 * Items for the PI dropdown.
 * @param {{connected: boolean, state: {projects: object[]} | null}} deck interpretDeckState() result (rows validated there)
 * @param {{projectKey?: string, projectName?: string}} current the key's sanitized settings
 * @returns {ProjectItem[]}
 */
export function projectOptions(deck, current = {}) {
  const projects = Array.isArray(deck?.state?.projects) ? deck.state.projects : []
  const items = projects
    .filter((p) => typeof p?.key === 'string' && KEY_RE.test(p.key) && cleanName(p.name))
    .map((p) => ({ label: cut(cleanName(p.name), LABEL_MAX), value: p.key }))
    // Code-unit order (case-insensitive), the same on every Node/ICU build: Latin, then Hangul.
    .sort((a, b) => cmp(a.label.toLowerCase(), b.label.toLowerCase()) || cmp(a.value, b.value))
  const out = []
  if (!deck?.connected) out.push({ label: WAITING_LABEL, value: '', disabled: true })
  else if (items.length === 0) out.push({ label: EMPTY_LABEL, value: '', disabled: true })
  out.push(...items)
  const key = current?.projectKey
  if (typeof key === 'string' && KEY_RE.test(key) && !items.some((i) => i.value === key)) {
    const name = cleanName(current.projectName)
    out.push({ label: MISSING_GROUP, children: [{ label: name ? cut(name, LABEL_MAX) : PREVIOUS_LABEL, value: key }] })
  }
  return out
}
