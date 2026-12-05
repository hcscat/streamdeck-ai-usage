// Stream Deck plugin (SDK @elgato/streamdeck 3.x, manifest SDKVersion 2, Node 24). Phase 1: read-only 7-key MVP.
// Reads only local files: state.json from the Orca bridge, the Claude/agy mirrors and Codex rollouts,
// each below its own trusted root (core/atomic-file.mjs). All timing and delivery logic lives in
// SDK-free core modules that are unit-tested in Node (TC-K01..K06, TC-U09, TC-F06/F07):
//   - core/key-painter.mjs   per-key serialized setImage, hash recorded only after success and only
//                            for the current key generation (forget() on willDisappear)
//   - core/deck-scheduler.mjs 500 ms tick only while a visible key blinks, usage only for visible keys
//   - core/usage-sources.mjs + usage-cache.mjs  per-provider isolation, last-good value per window
//   - core/project-settings.mjs  PI project dropdown items, settings sanitizing, in-memory name view
//   - core/project-inspector.mjs PI delivery: active-inspector + generation check, cache only after success
// Project settings have ONE writer, the Property Inspector (projectKey, alias, projectName via label-setting);
// the project action only reads them and keeps an in-memory view.
import streamDeck, {
  action,
  SingletonAction,
  type DidReceiveSettingsEvent,
  type KeyDownEvent,
  type KeyUpEvent,
  type PropertyInspectorDidAppearEvent,
  type PropertyInspectorDidDisappearEvent,
  type SendToPluginEvent,
  type WillAppearEvent,
  type WillDisappearEvent
} from '@elgato/streamdeck'
import path from 'node:path'
import { watchJson } from '../../core/atomic-file.mjs'
import { deckLocation, interpretDeckState, readDeckState, STATE_FILE, STATE_SCHEMA, STATE_MAX_BYTES } from '../../core/state.mjs'
import { readAllUsage } from '../../core/usage-sources.mjs'
import { createUsageCache } from '../../core/usage-cache.mjs'
import { renderProjectKey, renderUsageKey } from '../../core/render.mjs'
import { createKeyPainter, createSerialRunner } from '../../core/key-painter.mjs'
import { projectOptions, projectView, projectLabel, sanitizeProjectSettings, PROJECT_SOURCE_EVENT } from '../../core/project-settings.mjs'
import { createInspectorChannel } from '../../core/project-inspector.mjs'
import { nextProjectTickMs, usageProvidersNeeded, nextUsageTickMs } from '../../core/deck-scheduler.mjs'

type Provider = 'claude' | 'codex' | 'gemini'
type ProjectSettings = { projectKey?: string; alias?: string; projectName?: string }
type UsageSettings = { provider?: Provider; window?: '5h' | '7d'; mode?: 'remaining' | 'used' }
type KeyHandle = { id: string; isKey(): boolean; setImage(image?: string): Promise<void> }
type Project = { key: string; name: string; deck_state: string; counts: { working: number; attention: number; done: number } }
type ReadResult = { ok: boolean; value?: unknown; code?: string }
/** The SDK's JsonValue (not re-exported by @elgato/streamdeck 3.x), taken from the PI message API. */
type JsonValue = Parameters<typeof streamDeck.ui.sendToPropertyInspector>[0]

const LONG_PRESS_MS = 500
const PROVIDERS: readonly Provider[] = ['claude', 'codex', 'gemini']
const svgUrl = (svg: string) => `data:image/svg+xml;charset=utf8,${encodeURIComponent(svg)}`
const log = streamDeck.logger.createScope('ai-status-deck')
const codeOf = (e: unknown) => {
  const c = (e as { code?: unknown } | null)?.code
  return typeof c === 'string' && /^[A-Za-z_]{1,40}$/.test(c) ? c : 'error'
}

// ---------- visible keys (willAppear .. willDisappear) ----------
const handles = new Map<string, KeyHandle>()
const projectKeys = new Map<string, ProjectSettings>()
const usageKeys = new Map<string, UsageSettings>()
const downAt = new Map<string, number>()

const painter = createKeyPainter({
  setImage: async (id: string, svg: string) => {
    const a = handles.get(id)
    if (!a || !a.isKey()) throw Object.assign(new Error('key gone'), { code: 'gone' })
    await a.setImage(svgUrl(svg))
  },
  onError: (e: unknown) => log.warn(`setImage failed: ${codeOf(e)}`)
})

// ---------- project keys: state.json ----------
const deckLoc = deckLocation()
let lastRead: ReadResult = { ok: false, code: 'missing' }
let deck = interpretDeckState(lastRead, Date.now())
let watcher: { close(): void } | null = null
let projectTimer: ReturnType<typeof setTimeout> | null = null
const attentionSeen = new Map<string, number>()

function findProject(key: string | undefined): Project | null {
  if (!key) return null
  return ((deck.state?.projects ?? []) as Project[]).find((p) => p.key === key) ?? null
}

function ensureWatcher() {
  if (watcher || projectKeys.size === 0 || !deckLoc.dir) return
  watcher = watchJson(
    path.join(deckLoc.dir, STATE_FILE),
    (r: ReadResult) => {
      lastRead = r
      void paintProjects()
    },
    { localOnly: true, readOptions: { ...STATE_SCHEMA, maxBytes: STATE_MAX_BYTES, root: deckLoc.root } }
  )
}
function stopWatcherIfUnused() {
  if (projectKeys.size > 0 || !watcher) return
  watcher.close()
  watcher = null
}

const paintProjects = createSerialRunner(
  async () => {
    if (projectTimer) clearTimeout(projectTimer)
    projectTimer = null
    const now = Date.now()
    deck = interpretDeckState(lastRead, now)
    const visible: { deck_state: string; attentionSince: number | null }[] = []
    for (const [id, s] of projectKeys) {
      const p = findProject(s.projectKey)
      const view = projectView(s, p) // memory only: the last seen name stays as the label if the project goes away
      if (view !== s) projectKeys.set(id, view)
      const state = p ? p.deck_state : s.projectKey ? 'unknown' : 'idle'
      if (p && state === 'attention') {
        if (!attentionSeen.has(p.key)) attentionSeen.set(p.key, now)
      } else if (p) attentionSeen.delete(p.key)
      const since = p ? (attentionSeen.get(p.key) ?? null) : null
      visible.push({ deck_state: state, attentionSince: since })
      const img = renderProjectKey({ label: projectLabel(view, p), deck_state: state, counts: p?.counts, attentionSince: since, now, connected: deck.connected })
      await painter.paint(id, img)
    }
    const delay = nextProjectTickMs({ visible, deck: { connected: deck.connected, heartbeatAt: deck.heartbeatAt }, now: Date.now() })
    if (delay !== null) projectTimer = setTimeout(() => void paintProjects(), delay)
    await pushProjectOptions()
  },
  (e: Error) => log.error(`project repaint failed: ${codeOf(e)}`)
)

// ---------- project Property Inspector: dropdown datasource (sdpi-components v4) ----------
// The PI asks with sendToPlugin {event: "getProjects"}; the answer and every later change while the
// inspector stays open go back as sendToPropertyInspector {event, items}. Items carry project names and
// opaque keys only (core/project-settings.mjs); the PI binds them as text.
const inspector = createInspectorChannel({
  send: (payload) => streamDeck.ui.sendToPropertyInspector(payload),
  activeId: () => streamDeck.ui.action?.id ?? null,
  onError: (e: unknown) => log.warn(`sendToPropertyInspector failed: ${codeOf(e)}`)
})

/** The deck state for the list: the live watcher's view, or one bounded read when no key is watching. */
function deckForInspector() {
  if (watcher || !deckLoc.dir) return interpretDeckState(lastRead, Date.now())
  return readDeckState(path.join(deckLoc.dir, STATE_FILE), Date.now(), { root: deckLoc.root })
}

const pushProjectOptions = () => inspector.push((id: string) => projectOptions(deckForInspector(), projectKeys.get(id) ?? {}))

@action({ UUID: 'local.ai-status-deck.project' })
class ProjectAction extends SingletonAction<ProjectSettings> {
  override onWillAppear(ev: WillAppearEvent<ProjectSettings>) {
    handles.set(ev.action.id, ev.action as unknown as KeyHandle)
    projectKeys.set(ev.action.id, sanitizeProjectSettings(ev.payload.settings))
    ensureWatcher()
    void paintProjects()
  }
  override onWillDisappear(ev: WillDisappearEvent<ProjectSettings>) {
    const id = ev.action.id
    handles.delete(id)
    projectKeys.delete(id)
    downAt.delete(id)
    painter.forget(id)
    inspector.disappear(id)
    stopWatcherIfUnused()
    void paintProjects()
  }
  override onDidReceiveSettings(ev: DidReceiveSettingsEvent<ProjectSettings>) {
    if (!handles.has(ev.action.id)) return // settings of a key that is not (or no longer) visible
    projectKeys.set(ev.action.id, sanitizeProjectSettings(ev.payload.settings))
    void paintProjects()
  }
  override async onPropertyInspectorDidAppear(ev: PropertyInspectorDidAppearEvent<ProjectSettings>) {
    inspector.appear(ev.action.id) // the SDK has already made this the current inspector
    await pushProjectOptions() // delivers a getProjects that arrived before this event
  }
  override onPropertyInspectorDidDisappear(ev: PropertyInspectorDidDisappearEvent<ProjectSettings>) {
    inspector.disappear(ev.action.id)
  }
  override async onSendToPlugin(ev: SendToPluginEvent<JsonValue, ProjectSettings>) {
    const p = ev.payload as { event?: unknown } | null
    if (!p || typeof p !== 'object' || p.event !== PROJECT_SOURCE_EVENT) return
    inspector.request(ev.action.id) // never moves the target: answered now if shown, else when it is shown
    await pushProjectOptions()
  }
  override onKeyDown(ev: KeyDownEvent<ProjectSettings>) {
    downAt.set(ev.action.id, Date.now())
  }
  override onKeyUp(ev: KeyUpEvent<ProjectSettings>) {
    // Phase 1 is read-only: a press forces a re-send of the current image (no focus/write).
    downAt.delete(ev.action.id)
    painter.forget(ev.action.id)
    void paintProjects()
  }
}

// ---------- usage keys: three local sources, only while a usage key is visible ----------
const usageCache = createUsageCache()
const codexCache = new Map<string, unknown>()
const usageInFlight = new Map<string, Promise<unknown>>()
const usage: Record<string, { windows: Record<'5h' | '7d', unknown> }> = {}
let usageTimer: ReturnType<typeof setTimeout> | null = null

const usageSettings = (s: UsageSettings) => ({
  provider: PROVIDERS.includes(s.provider as Provider) ? (s.provider as Provider) : 'claude',
  window: s.window === '7d' ? '7d' : '5h',
  mode: s.mode === 'used' ? 'used' : 'remaining'
}) as Required<UsageSettings>

const paintUsage = createSerialRunner(
  async () => {
    const now = Date.now()
    for (const [id, raw] of usageKeys) {
      const s = usageSettings(raw)
      const img = renderUsageKey({ provider: s.provider, window: s.window, mode: s.mode, usage: usage[s.provider]?.windows?.[s.window] ?? null, now })
      await painter.paint(id, img)
    }
  },
  (e: Error) => log.error(`usage repaint failed: ${codeOf(e)}`)
)

const refreshUsage = createSerialRunner(
  async () => {
    if (usageTimer) clearTimeout(usageTimer)
    usageTimer = null
    const needed = usageProvidersNeeded([...usageKeys.values()].map(usageSettings))
    if (needed.size === 0) return
    void paintUsage()
    await readAllUsage({
      now: Date.now(), cache: usageCache, only: needed, codexCache, inFlight: usageInFlight,
      onResult: (name: string, result: { windows: Record<'5h' | '7d', unknown> }) => {
        usage[name] = result
        void paintUsage()
      }
    })
    if (usageKeys.size > 0) usageTimer = setTimeout(() => void refreshUsage(), nextUsageTickMs(Date.now()))
  },
  (e: Error) => log.error(`usage refresh failed: ${codeOf(e)}`)
)

@action({ UUID: 'local.ai-status-deck.usage' })
class UsageAction extends SingletonAction<UsageSettings> {
  override onWillAppear(ev: WillAppearEvent<UsageSettings>) {
    handles.set(ev.action.id, ev.action as unknown as KeyHandle)
    usageKeys.set(ev.action.id, ev.payload.settings ?? {})
    void refreshUsage()
  }
  override onWillDisappear(ev: WillDisappearEvent<UsageSettings>) {
    const id = ev.action.id
    handles.delete(id)
    usageKeys.delete(id)
    downAt.delete(id)
    painter.forget(id)
    void refreshUsage() // stops the timer when it was the last one
  }
  override onDidReceiveSettings(ev: DidReceiveSettingsEvent<UsageSettings>) {
    if (!handles.has(ev.action.id)) return // settings of a key that is not (or no longer) visible
    usageKeys.set(ev.action.id, ev.payload.settings ?? {})
    void refreshUsage()
  }
  override onKeyDown(ev: KeyDownEvent<UsageSettings>) {
    downAt.set(ev.action.id, Date.now())
  }
  override async onKeyUp(ev: KeyUpEvent<UsageSettings>) {
    const s = usageSettings(ev.payload.settings ?? {})
    const held = Date.now() - (downAt.get(ev.action.id) ?? Date.now())
    downAt.delete(ev.action.id)
    if (held >= LONG_PRESS_MS) s.mode = s.mode === 'remaining' ? 'used' : 'remaining' // long: remaining <-> used
    else s.window = s.window === '5h' ? '7d' : '5h' // short: 5h <-> 7d
    usageKeys.set(ev.action.id, s)
    try {
      await ev.action.setSettings(s)
    } catch (e) {
      log.warn(`setSettings failed: ${codeOf(e)}`)
    }
    void refreshUsage()
  }
}

// ---------- wiring ----------
streamDeck.actions.registerAction(new ProjectAction())
streamDeck.actions.registerAction(new UsageAction())

// After sleep the device may have lost its images: resend everything once.
streamDeck.system.onSystemDidWakeUp(() => {
  for (const id of handles.keys()) painter.forget(id)
  void paintProjects()
  void refreshUsage()
})
process.on('unhandledRejection', (e: unknown) => log.error(`unhandled rejection: ${codeOf(e)}`))

void streamDeck.connect()
