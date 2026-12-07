// Usage key settings, the two user boundaries per display mode and the blink threshold. Pure.
//
// Remaining mode (r = remaining %):  r >= remSafe safe, remDanger <= r < remSafe warn, r < remDanger danger
// Used mode      (u = used %):       u <= usedSafe safe, usedSafe < u <= usedDanger warn, u > usedDanger danger
// Blink threshold: r <= remBlinkAt (remaining) or u >= usedBlinkAt (used).
// sanitizeBands: blank / NaN -> default, decimals rounded, clamped to 1..99, an inverted pair is swapped
// for use (the stored settings stay as written), safe == danger gives a two-colour key.
//
// Values are the displayed (rounded) percentages from normalizeWindow, so a colour always matches what
// the ring shows. A window whose reset has passed is shown corrected: 100 % left / 0 % used (safe).

export const DEFAULT_BANDS = Object.freeze({
  remSafe: 51,
  remDanger: 20,
  remBlinkAt: 20,
  usedSafe: 49,
  usedDanger: 80,
  usedBlinkAt: 80,
  blinkEnabled: true
})
const BAND_KEYS = ['remSafe', 'remDanger', 'remBlinkAt', 'usedSafe', 'usedDanger', 'usedBlinkAt']
export const BAND_RANK = Object.freeze({ none: -1, safe: 0, warn: 1, danger: 2 })
const PROVIDERS = new Set(['claude', 'codex', 'gemini'])

function pct(value, fallback) {
  if (value === null || value === undefined || typeof value === 'boolean') return fallback
  if (typeof value === 'string' && value.trim() === '') return fallback
  const n = typeof value === 'string' ? Number(value) : value
  if (typeof n !== 'number' || !Number.isFinite(n)) return fallback
  return Math.min(99, Math.max(1, Math.round(n)))
}

const bool = (value, fallback) => (value === true || value === 'true' ? true : value === false || value === 'false' ? false : fallback)

/** @returns {Readonly<typeof DEFAULT_BANDS>} */
export function sanitizeBands(settings) {
  const s = settings && typeof settings === 'object' ? settings : {}
  const out = {}
  for (const k of BAND_KEYS) out[k] = pct(s[k], DEFAULT_BANDS[k])
  if (out.remSafe < out.remDanger) [out.remSafe, out.remDanger] = [out.remDanger, out.remSafe]
  if (out.usedSafe > out.usedDanger) [out.usedSafe, out.usedDanger] = [out.usedDanger, out.usedSafe]
  out.blinkEnabled = bool(s.blinkEnabled, DEFAULT_BANDS.blinkEnabled)
  return Object.freeze(out)
}

/**
 * What a key shows for one normalized window.
 * @returns {{state: 'ok'|'stale'|'reset'|'none', remaining: number|null, used: number|null, usedExact: number|null, resetsAt: number|null, dashed: boolean}}
 */
export function usageView(win) {
  if (!win || typeof win !== 'object' || win.state === 'none' || typeof win.used_pct !== 'number') {
    return { state: 'none', remaining: null, used: null, usedExact: null, resetsAt: null, dashed: false }
  }
  if (win.state === 'reset') return { state: 'reset', remaining: 100, used: 0, usedExact: 0, resetsAt: win.resets_at, dashed: true }
  const exact = typeof win.used_exact === 'number' ? win.used_exact : win.used_pct
  return { state: win.state === 'stale' ? 'stale' : 'ok', remaining: 100 - win.used_pct, used: win.used_pct, usedExact: exact, resetsAt: win.resets_at, dashed: win.state === 'stale' }
}

/** 'safe' | 'warn' | 'danger' | 'none' for one normalized window in a display mode. */
export function bandOf(win, mode, bands = DEFAULT_BANDS) {
  const v = usageView(win)
  if (v.state === 'none') return 'none'
  if (mode === 'used') {
    if (v.used <= bands.usedSafe) return 'safe'
    if (v.used <= bands.usedDanger) return 'warn'
    return 'danger'
  }
  if (v.remaining >= bands.remSafe) return 'safe'
  if (v.remaining >= bands.remDanger) return 'warn'
  return 'danger'
}

/** True when the shown value is at or past the user's blink threshold. */
export function inBlinkZone(win, mode, bands = DEFAULT_BANDS) {
  const v = usageView(win)
  if (v.state === 'none') return false
  return mode === 'used' ? v.used >= bands.usedBlinkAt : v.remaining <= bands.remBlinkAt
}

/**
 * Stored key settings -> what the plugin uses. `chatgpt` is accepted as an alias of the stored `codex`.
 * @returns {{provider: 'claude'|'codex'|'gemini', window: '5h'|'7d', mode: 'remaining'|'used', bgStyle: 'e1'|'e2', trafficBg: boolean, bands: Readonly<typeof DEFAULT_BANDS>}}
 */
export function sanitizeUsageSettings(raw) {
  const s = raw && typeof raw === 'object' ? raw : {}
  let provider = typeof s.provider === 'string' ? s.provider.trim().toLowerCase() : ''
  if (provider === 'chatgpt') provider = 'codex'
  return {
    provider: PROVIDERS.has(provider) ? provider : 'claude',
    window: s.window === '7d' ? '7d' : '5h',
    mode: s.mode === 'used' ? 'used' : 'remaining',
    bgStyle: s.bgStyle === 'e2' ? 'e2' : 'e1',
    trafficBg: bool(s.trafficBg, false),
    bands: sanitizeBands(s)
  }
}

/** Identity of everything that decides colours and blinking (not the look: bgStyle, trafficBg). */
export function settingsHash(s) {
  const b = s.bands ?? DEFAULT_BANDS
  return [s.provider, s.window, s.mode, ...BAND_KEYS.map((k) => b[k]), b.blinkEnabled ? 1 : 0].join('|')
}
