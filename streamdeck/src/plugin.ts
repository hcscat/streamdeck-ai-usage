// Stream Deck plugin (SDK @elgato/streamdeck 3.x, manifest SDKVersion 2, Node 24): AI Usage Deck v2.
// One action: a usage key for Claude / ChatGPT (Codex) / Gemini, 5H or 7D. Reads only local files below
// their trusted roots (core/atomic-file.mjs); no network, no child process. All timing and delivery logic
// lives in SDK-free core modules that are unit-tested in Node (docs/specs/usage-only/VERIFICATION.md):
//   - core/render.mjs          E design ring key (E1 / E2 / E3 traffic background, blink OFF frame)
//   - core/usage-bands.mjs     settings, user boundaries, blink threshold
//   - core/usage-sources.mjs   shared per-provider refresh (periodic and key press join one read)
//   - core/usage-alert.mjs     blink triggers, 400 ms blink timer, key press flow
//   - core/key-painter.mjs     per-key serialized setImage, hash recorded only after success
//   - core/deck-dir.mjs        <LOCALAPPDATA>\AIStatusDeck, created only for Claude keys
// Settings have ONE writer, the Property Inspector; the plugin never calls setSettings.
import streamDeck, {
  action,
  SingletonAction,
  type DidReceiveSettingsEvent,
  type KeyUpEvent,
  type WillAppearEvent,
  type WillDisappearEvent
} from '@elgato/streamdeck'
import { createUsageRefresher } from '../../core/usage-sources.mjs'
import { createUsageCache, ACCOUNT_GENERATION } from '../../core/usage-cache.mjs'
import { renderUsageKey } from '../../core/render.mjs'
import { sanitizeUsageSettings, settingsHash } from '../../core/usage-bands.mjs'
import { createUsageAlert, createBlinkScheduler, createClickController } from '../../core/usage-alert.mjs'
import { createKeyPainter, createSerialRunner } from '../../core/key-painter.mjs'
import { createDeckDirGuard } from '../../core/deck-dir.mjs'
import { usageProvidersNeeded, nextUsageTickMs } from '../../core/deck-scheduler.mjs'

type Provider = 'claude' | 'codex' | 'gemini'
type Win = '5h' | '7d'
type RawSettings = { [key: string]: string | number | boolean | null | undefined }
type KeySettings = ReturnType<typeof sanitizeUsageSettings>
type KeyHandle = { id: string; isKey(): boolean; setImage(image?: string): Promise<void>; showOk(): Promise<void>; showAlert(): Promise<void> }
type UsageResult = { provider: string; error?: string; windows: Record<Win, any>; [ACCOUNT_GENERATION]?: string }

const svgUrl = (svg: string) => `data:image/svg+xml;charset=utf8,${encodeURIComponent(svg)}`
const log = streamDeck.logger.createScope('ai-usage-deck')
const codeOf = (e: unknown) => {
  const c = (e as { code?: unknown } | null)?.code
  return typeof c === 'string' && /^[A-Za-z_]{1,40}$/.test(c) ? c : 'error'
}

// ---------- visible keys (willAppear .. willDisappear) ----------
const handles = new Map<string, KeyHandle>()
const keys = new Map<string, KeySettings>()
const usage: Partial<Record<Provider, UsageResult>> = {}
let usageTimer: ReturnType<typeof setTimeout> | null = null

const painter = createKeyPainter({
  setImage: async (id: string, svg: string) => {
    const a = handles.get(id)
    if (!a || !a.isKey()) throw Object.assign(new Error('key gone'), { code: 'gone' })
    await a.setImage(svgUrl(svg))
  },
  onError: (e: unknown) => log.warn(`setImage failed: ${codeOf(e)}`)
})

const deckGuard = createDeckDirGuard()
const alert = createUsageAlert()

function imageFor(id: string, frame: 'steady' | 'off' = 'steady') {
  const s = keys.get(id)
  if (!s) return null
  return renderUsageKey({
    provider: s.provider, window: s.window, mode: s.mode, usage: usage[s.provider]?.windows?.[s.window] ?? null,
    now: Date.now(), bgStyle: s.bgStyle, trafficBg: s.trafficBg, bands: s.bands, frame
  })
}

async function paintKey(id: string, frame?: 'steady' | 'off') {
  // the blink scheduler's 'on' frame is the normal (steady) face
  const img = imageFor(id, frame ?? (blinker.frame(id) === 'off' ? 'off' : 'steady'))
  if (img) await painter.paint(id, img)
}

const blinker = createBlinkScheduler({
  onTick: (ids: string[]) => {
    for (const id of ids) void paintKey(id)
  }
})

const paintAll = createSerialRunner(
  async () => {
    for (const id of keys.keys()) await paintKey(id)
  },
  (e: Error) => log.error(`usage repaint failed: ${codeOf(e)}`)
)

/** A new provider result: decide blinking per key (core/usage-alert.mjs), then repaint. */
function onProviderResult(name: string, result: UsageResult) {
  usage[name as Provider] = result
  const now = Date.now()
  for (const [id, s] of keys) {
    if (s.provider !== name) continue
    const fire = alert.observe(id, {
      view: result.windows?.[s.window] ?? null, mode: s.mode, bands: s.bands,
      cfgHash: settingsHash(s), accountGen: result[ACCOUNT_GENERATION] ?? null, now
    })
    if (fire && !clicks.isFeedbackPending(id)) blinker.start(id)
  }
  void paintAll()
}

const refresher = createUsageRefresher({ cache: createUsageCache(), codexCache: new Map(), onResult: onProviderResult })

const refreshUsage = createSerialRunner(
  async () => {
    if (usageTimer) clearTimeout(usageTimer)
    usageTimer = null
    const needed = usageProvidersNeeded([...keys.values()])
    if (needed.size === 0) return
    void paintAll()
    await Promise.allSettled([...needed].map((p) => refresher.refresh(p)))
    if (keys.size > 0) usageTimer = setTimeout(() => void refreshUsage(), nextUsageTickMs(Date.now()))
  },
  (e: Error) => log.error(`usage refresh failed: ${codeOf(e)}`)
)

async function sendSteadyFrame(id: string) {
  painter.forget(id)
  await paintKey(id, 'steady')
}

const clicks = createClickController({
  refresh: (provider: string) => refresher.refresh(provider),
  cancelBlink: (id: string) => blinker.cancel(id),
  paintSteady: sendSteadyFrame,
  forceRepaint: sendSteadyFrame,
  showOk: async (id: string) => handles.get(id)?.showOk().catch((e: unknown) => log.warn(`showOk failed: ${codeOf(e)}`)),
  showAlert: async (id: string) => handles.get(id)?.showAlert().catch((e: unknown) => log.warn(`showAlert failed: ${codeOf(e)}`))
})

/** Logs only the code when the deck folder for Claude keys could not be prepared (no paths). */
function reportDeck(r: { ok: boolean; code?: string }) {
  if (!r.ok) log.warn(`deck folder not ready: ${codeOf(r)}`)
}

@action({ UUID: 'local.ai-status-deck.usage' })
class UsageAction extends SingletonAction<RawSettings> {
  override onWillAppear(ev: WillAppearEvent<RawSettings>) {
    const id = ev.action.id
    handles.set(id, ev.action as unknown as KeyHandle)
    const s = sanitizeUsageSettings(ev.payload.settings)
    keys.set(id, s)
    alert.forget(id) // the first value after appearing is a baseline, never a blink
    if (s.provider === 'claude') reportDeck(deckGuard.onClaudeKey()) // one non-recursive mkdir at most
    void refreshUsage()
  }
  override onWillDisappear(ev: WillDisappearEvent<RawSettings>) {
    const id = ev.action.id
    handles.delete(id)
    keys.delete(id)
    blinker.cancel(id)
    alert.forget(id)
    clicks.forget(id)
    painter.forget(id)
    void refreshUsage() // stops the timer when it was the last key
  }
  override onDidReceiveSettings(ev: DidReceiveSettingsEvent<RawSettings>) {
    const id = ev.action.id
    if (!handles.has(id)) return // settings of a key that is not (or no longer) visible
    const before = keys.get(id)
    const s = sanitizeUsageSettings(ev.payload.settings)
    keys.set(id, s)
    if (s.provider === 'claude' && before?.provider !== 'claude') reportDeck(deckGuard.onClaudeKey()) // PI switched to Claude
    if (!before || settingsHash(before) !== settingsHash(s)) blinker.cancel(id)
    void refreshUsage()
  }
  override async onKeyUp(ev: KeyUpEvent<RawSettings>) {
    const id = ev.action.id
    const s = keys.get(id) ?? sanitizeUsageSettings(ev.payload.settings)
    await clicks.press(id, s)
  }
}

// ---------- wiring ----------
streamDeck.actions.registerAction(new UsageAction())

// After sleep the device may have lost its images and the values are old: re-baseline and resend once.
streamDeck.system.onSystemDidWakeUp(() => {
  alert.rebaselineAll()
  for (const id of handles.keys()) {
    blinker.cancel(id)
    painter.forget(id)
  }
  void refreshUsage()
})
process.on('unhandledRejection', (e: unknown) => log.error(`unhandled rejection: ${codeOf(e)}`))

void streamDeck.connect()
