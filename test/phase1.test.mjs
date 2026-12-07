// Phase 1 (docs/specs/phase1/VERIFICATION.md): TC-R06..R10 usage key colour bands and stale visibility,
// TC-I01..I08 project selector (Property Inspector datasource), TC-X09..X10 documents.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { renderUsageKey, usageLines, usageBand, USAGE_BANDS } from '../core/render.mjs'
import { normalizeWindow } from '../core/usage.mjs'
import { interpretDeckState } from '../core/state.mjs'
import { projectOptions, sanitizeProjectSettings, projectView, projectLabel, PROJECT_SOURCE_EVENT, WAITING_LABEL, EMPTY_LABEL, MISSING_GROUP } from '../core/project-settings.mjs'
import { ROOT, MIN, HOUR, PATH_LIKE } from './helpers.mjs'

const NOW = Date.UTC(2026, 11, 6, 3, 0, 0)
const win = (used, over = {}) => normalizeWindow({ used_pct: used, resets_at: NOW + 2 * HOUR, captured_at: NOW - MIN, ...over }, '5h', NOW)
const key = (usage, mode = 'remaining') => renderUsageKey({ provider: 'claude', window: '5h', mode, usage, now: NOW })
const bgOf = (svg) => /<rect x="0" y="0" width="144" height="144"[^>]*fill="(#[0-9A-Fa-f]{6})"/.exec(svg)?.[1]?.toUpperCase()
const textFills = (svg) => [...svg.matchAll(/<text [^>]*fill="(#[0-9A-Fa-f]{6})"/g)].map((m) => m[1].toUpperCase())

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a, b) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

// ---------- R: usage key colours ----------

test('TC-R06 (changed) background follows remaining %: >=51 green, 20..50 yellow (dark text), <=19 red', () => {
  const cases = [
    [0, '#1B7A43', '#FFFFFF'], // 100 % left
    [49, '#1B7A43', '#FFFFFF'], // 51 %
    [50, '#EAB308', '#111827'], // 50 %
    [80, '#EAB308', '#111827'], // 20 %
    [81, '#C92A2A', '#FFFFFF'], // 19 %
    [100, '#C92A2A', '#FFFFFF'] // 0 %
  ]
  for (const [used, bg, fg] of cases) {
    const svg = key(win(used)).svg
    assert.equal(bgOf(svg), bg, `used ${used}%`)
    const fills = textFills(svg)
    assert.ok(fills.length >= 3)
    assert.ok(fills.every((f) => f === fg), `used ${used}%: every text is ${fg}, got ${fills}`)
  }
  assert.ok(!textFills(key(win(50)).svg).includes('#FFFFFF'), 'no white text on yellow')
  assert.equal(usageBand(51), 'high')
  assert.equal(usageBand(50), 'mid')
  assert.equal(usageBand(20), 'mid')
  assert.equal(usageBand(19), 'low')
  assert.equal(usageBand(null), 'neutral')
  assert.equal(usageBand(Number.NaN), 'neutral')
})

test('TC-R07 (changed) "사용 %" mode keeps the remaining-% colour: used 81 % (19 % left) is red', () => {
  const svg = key(win(81), 'used').svg
  assert.equal(bgOf(svg), '#C92A2A')
  assert.ok(svg.includes('>81%<'))
  assert.ok(svg.includes('>사용<'))
  assert.equal(bgOf(key(win(20), 'used').svg), '#1B7A43', 'used 20 % = 80 % left -> green')
  assert.equal(usageLines(win(81), 'used', NOW).band, 'low')
  assert.equal(usageLines(win(80), 'used', NOW).band, 'mid', 'used 80 % = 20 % left -> yellow')
})

test('TC-R08 reset and "no value" keys stay neutral dark grey without band colours or a gauge', () => {
  const bands = [USAGE_BANDS.high.bg, USAGE_BANDS.mid.bg, USAGE_BANDS.low.bg].map((c) => c.toUpperCase())
  for (const usage of [win(37, { resets_at: NOW - 1 }), normalizeWindow(null, '5h', NOW)]) {
    const svg = key(usage).svg
    const bg = bgOf(svg)
    assert.equal(bg, USAGE_BANDS.neutral.bg.toUpperCase())
    assert.ok(luminance(bg) < 0.05, 'dark neutral')
    for (const b of bands) assert.ok(!svg.toUpperCase().includes(b), `neutral key uses ${b}`)
    assert.ok(!svg.includes('fill-opacity'), 'no gauge track')
  }
  assert.ok(key(win(37, { resets_at: NOW - 1 })).svg.includes('리셋됨'))
  assert.ok(key(normalizeWindow(null, '5h', NOW)).svg.includes('--'))
})

test('TC-R09 stale keeps full contrast (no opacity dimming), marked only by a dashed border and its age', () => {
  const fresh = key(win(37)).svg
  const staleUsage = win(37, { captured_at: NOW - 31 * MIN })
  const stale = key(staleUsage).svg
  assert.ok(!/opacity="0\.\d+"/.test(stale.replace(/fill-opacity="[^"]*"/g, '')), 'no opacity group')
  assert.equal(bgOf(stale), bgOf(fresh))
  assert.deepEqual(new Set(textFills(stale)), new Set(textFills(fresh)))
  assert.ok(/stroke-dasharray="[^"]+"/.test(stale), 'dashed stale marker')
  assert.ok(!/stroke-dasharray/.test(fresh), 'fresh key has no marker')
  assert.ok(stale.includes('31분 전'))
  assert.ok(stale.includes('>63%<'))
  const l = usageLines(staleUsage, 'remaining', NOW)
  assert.equal(l.stale, true)
  assert.equal(usageLines(win(37), 'remaining', NOW).stale, false)
})

test('TC-R10 gauge: translucent track, solid fill, >= 8 px; text >= 4.5:1 and fill >= 3:1 against the background', () => {
  for (const used of [10, 50, 90]) {
    const svg = key(win(used)).svg
    const bars = [...svg.matchAll(/<rect x="14" y="(\d+)" width="(\d+)" height="(\d+)"[^>]*fill="(#[0-9A-Fa-f]{6})"([^>]*)\/>/g)]
    assert.equal(bars.length, 2, `used ${used}%: track + fill`)
    const [track, fill] = bars
    assert.match(track[5], /fill-opacity="0\.\d+"/)
    assert.ok(!/opacity/.test(fill[5]), 'fill is opaque')
    assert.ok(Number(track[3]) >= 8 && Number(fill[3]) >= 8)
    assert.equal(Number(fill[2]), Math.round((116 * (100 - used)) / 100))
    const bg = bgOf(svg)
    assert.ok(contrast(fill[4], bg) >= 3, `used ${used}%: fill/background ${contrast(fill[4], bg).toFixed(2)}`)
  }
  for (const [name, b] of Object.entries(USAGE_BANDS)) {
    assert.ok(contrast(b.fg, b.bg) >= 4.5, `${name}: text/background ${contrast(b.fg, b.bg).toFixed(2)}`)
  }
})

// ---------- I: project selector ----------

const row = (id, name, over = {}) => ({
  key: `local::ws_${id.padStart(16, '0')}`,
  host_id: 'local',
  kind: 'worktree',
  name,
  project: 'repo',
  deck_state: 'idle',
  orca_state: 'inactive',
  unread: false,
  counts: { working: 0, attention: 0, done: 0 },
  agent_kinds: [],
  attention_since: null,
  last_activity_at: null,
  agents_source: 'none',
  ...over
})
const deckOf = (projects, ageMs = 1000) =>
  interpretDeckState({ ok: true, value: { schema: 1, kind: 'ai-status-deck/state', heartbeat_at: new Date(NOW - ageMs).toISOString(), projects } }, NOW)

test('TC-I01 connected: one item per project, sorted by name, value = opaque key, no paths or raw ids', () => {
  const deck = deckOf([row('c', '웹앱'), row('a', 'api'), row('b', 'docs')])
  const items = projectOptions(deck, {})
  assert.deepEqual(items.map((i) => i.label), ['api', 'docs', '웹앱'])
  for (const i of items) {
    assert.match(i.value, /^local::ws_[0-9a-f]{16}$/)
    assert.deepEqual(Object.keys(i).sort(), ['label', 'value'])
    assert.ok(!PATH_LIKE.test(i.label))
  }
  assert.equal(PROJECT_SOURCE_EVENT, 'getProjects')
})

test('TC-I02 missing state.json or expired heartbeat: a disabled "waiting" first item, last list kept below', () => {
  const none = projectOptions(interpretDeckState({ ok: false, code: 'missing' }, NOW), {})
  assert.deepEqual(none, [{ label: WAITING_LABEL, value: '', disabled: true }])
  assert.equal(WAITING_LABEL, 'Orca 브리지 연결 대기 중...')
  const expired = projectOptions(deckOf([row('a', 'api')], 60_000), {})
  assert.deepEqual(expired[0], { label: WAITING_LABEL, value: '', disabled: true })
  assert.deepEqual(expired.slice(1).map((i) => i.label), ['api'])
})

test('TC-I03 connected with no projects: one disabled "none" item', () => {
  assert.deepEqual(projectOptions(deckOf([]), {}), [{ label: EMPTY_LABEL, value: '', disabled: true }])
})

test('TC-I04 a saved key that is no longer listed stays selectable under "목록에 없음" with its snapshot name', () => {
  const saved = 'local::ws_00000000000000ff'
  const items = projectOptions(deckOf([row('a', 'api')]), { projectKey: saved, projectName: '옛프로젝트' })
  const group = items.find((i) => i.label === MISSING_GROUP)
  assert.ok(group, 'missing group present')
  assert.deepEqual(group.children, [{ label: '옛프로젝트', value: saved }])
  const noName = projectOptions(interpretDeckState({ ok: false, code: 'missing' }, NOW), { projectKey: saved })
  assert.deepEqual(noName.find((i) => i.label === MISSING_GROUP).children, [{ label: '이전 선택', value: saved }])
  const listed = projectOptions(deckOf([row('a', 'api')]), { projectKey: row('a', 'api').key })
  assert.ok(!listed.some((i) => i.label === MISSING_GROUP))
})

test('TC-I05 settings are normalised: alias trimmed to 6 chars without control chars; bad key and name dropped', () => {
  assert.deepEqual(sanitizeProjectSettings({ projectKey: 'local::ws_00000000000000aa', alias: '  웹앱프론트엔드  ', projectName: 'api' }), {
    projectKey: 'local::ws_00000000000000aa',
    alias: '웹앱프론트엔',
    projectName: 'api'
  })
  assert.deepEqual(sanitizeProjectSettings({ projectKey: 'C:\\Users\\x', alias: 'a\u0000b\u202Ec', projectName: 'C:\\secret\\repo' }), { alias: 'abc' })
  assert.deepEqual(sanitizeProjectSettings({ alias: '   ', projectKey: 42, projectName: '' }), {})
  assert.deepEqual(sanitizeProjectSettings(null), {})
  assert.deepEqual(sanitizeProjectSettings({ alias: '😀😀😀😀😀😀😀' }), { alias: '😀😀😀😀😀😀' }, 'counts code points, never splits a pair')
})

test('TC-I06 in-memory name view follows renames; key label: alias > current name > snapshot > "미지정"', () => {
  const p = row('a', 'api-v2')
  // review M4: an in-memory view, never written back (TC-I09)
  assert.deepEqual(projectView({ projectKey: p.key, projectName: 'api' }, p), { projectKey: p.key, projectName: 'api-v2' })
  const same = { projectKey: p.key, projectName: 'api-v2' }
  assert.equal(projectView(same, p), same)
  const gone = { projectKey: p.key }
  assert.equal(projectView(gone, null), gone)
  assert.equal(projectLabel({ alias: '웹', projectName: 'old' }, p), '웹')
  assert.equal(projectLabel({ projectName: 'old' }, p), 'api-v2')
  assert.equal(projectLabel({ projectName: 'old' }, null), 'old')
  assert.equal(projectLabel({}, null), '미지정')
})

test('TC-I07 project PI: datasource select with hot reload and name snapshot, 6-char alias, no inline script or remote refs', () => {
  const html = fs.readFileSync(path.join(ROOT, 'streamdeck', 'local.ai-status-deck.sdPlugin', 'ui', 'project.html'), 'utf8')
  const body = html.replace(/<!--[\s\S]*?-->/g, '')
  const select = /<sdpi-select\b([^>]*)>/.exec(body)
  assert.ok(select, 'sdpi-select present')
  for (const attr of ['setting="projectKey"', 'datasource="getProjects"', 'hot-reload', 'label-setting="projectName"']) assert.ok(select[1].includes(attr), attr)
  assert.match(body, /<sdpi-textfield\b[^>]*setting="alias"[^>]*maxlength="6"/)
  const scripts = [...body.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)]
  assert.ok(scripts.every((s) => /src="sdpi-components\.js"/.test(s[1]) && s[2].trim() === ''), 'only the vendored script, no inline code')
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|on[a-z]+\s*=/i.test(body))
  assert.ok(!/https?:\/\/|\/\//.test(body.replace(/<\/?[^>]+>/g, (t) => t.replace(/="[^"]*"/g, '=""'))), 'no remote reference')
})

test('TC-I08 plugin answers getProjects and re-sends the list while the inspector is open', () => {
  const src = fs.readFileSync(path.join(ROOT, 'streamdeck', 'src', 'plugin.ts'), 'utf8')
  assert.match(src, /onSendToPlugin\s*\(/)
  assert.match(src, /PROJECT_SOURCE_EVENT/)
  // review M5: delivery goes through core/project-inspector.mjs, bound to the SDK's current inspector
  assert.match(src, /createInspectorChannel\(\{\s*send: \(payload\) => streamDeck\.ui\.sendToPropertyInspector\(payload\),\s*activeId: \(\) => streamDeck\.ui\.action\?\.id/)
  assert.match(fs.readFileSync(path.join(ROOT, 'core', 'project-inspector.mjs'), 'utf8'), /send\(\{ event: PROJECT_SOURCE_EVENT, items \}\)/)
  assert.match(src, /onPropertyInspectorDidAppear\s*\(/)
  assert.match(src, /onPropertyInspectorDidDisappear\s*\(/)
  assert.match(src, /sanitizeProjectSettings\(/)
  assert.ok(!/render-test|RenderTestAction/.test(src), 'Phase 0 test action removed')
})

// ---------- X: documents ----------

test('TC-X09 Part B checklist uses the CLI 1.10.5 version flag (-v), not --version', () => {
  const t = fs.readFileSync(path.join(ROOT, 'docs', 'PART_B_CHECKLIST.md'), 'utf8')
  assert.ok(!/streamdeck --version/.test(t))
  assert.match(t, /streamdeck -v\b/)
})

// X10 (changed for zero-config): two numbered steps; the environment variable dry run/apply/rollback moved to the advanced options.
test('TC-X10 PHASE1_SETUP.md: two steps (bridge install, Stream Deck plugin with dropdown check) plus advanced dry run, apply and rollback', () => {
  const f = path.join(ROOT, 'docs', 'PHASE1_SETUP.md')
  assert.ok(fs.existsSync(f), 'docs/PHASE1_SETUP.md missing')
  const t = fs.readFileSync(f, 'utf8')
  for (const s of ['tools\\deck-env.ps1', '-Apply', '-Rollback', 'orca plugin install', 'workspace:read', 'agent:read', 'streamdeck restart local.ai-status-deck', 'npm run build', 'ORCA', '드롭다운']) {
    assert.ok(t.includes(s), `mentions ${s}`)
  }
  assert.equal([...t.matchAll(/^## \d\. /gm)].length, 2, 'exactly two numbered steps')
  assert.ok(!/[A-Za-z]:\\Users\\[A-Za-z0-9_.-]+\\/i.test(t), 'no personal absolute path')
})
