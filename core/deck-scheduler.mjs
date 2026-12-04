// When the Stream Deck plugin needs to wake up, so it runs no timer it does not need:
//   - project keys: a 500 ms tick only while a visible "확인필요" key is still in its 12 s blink;
//     otherwise one wake-up at the heartbeat expiry (to show "연결 끊김"), no timer without visible keys
//   - usage keys: read only the providers some visible key shows; wake at the next minute boundary
//     (countdowns have minute resolution) or after the 15 s refresh, whichever is first
import { BLINK_MS } from './render.mjs'
import { EXPIRE_MS } from './state.mjs'

const PHASE_MS = 500
const MAX_IDLE_MS = 60_000
export const USAGE_REFRESH_MS = 15_000
const VALID = new Set(['claude', 'codex', 'gemini'])

/**
 * @param {{visible: {deck_state: string, attentionSince: number|null}[], deck: {connected: boolean, heartbeatAt: number|null}, now: number}} p
 * @returns {number|null} delay in ms, or null when nothing needs a timer
 */
export function nextProjectTickMs({ visible, deck, now }) {
  if (!visible || visible.length === 0) return null
  let delay = MAX_IDLE_MS
  for (const k of visible) {
    if (k.deck_state !== 'attention') continue
    const since = typeof k.attentionSince === 'number' ? k.attentionSince : now
    const t = now - since
    if (t < BLINK_MS) delay = Math.min(delay, PHASE_MS - (((t % PHASE_MS) + PHASE_MS) % PHASE_MS) || PHASE_MS)
  }
  if (deck?.connected && typeof deck.heartbeatAt === 'number') {
    const untilExpiry = deck.heartbeatAt + EXPIRE_MS - now
    if (untilExpiry > 0) delay = Math.min(delay, untilExpiry + 1)
  }
  return Math.max(1, delay)
}

/** Providers that at least one visible usage key shows (missing/unknown provider = the default). */
export function usageProvidersNeeded(keys) {
  const out = new Set()
  for (const k of keys ?? []) out.add(VALID.has(k?.provider) ? k.provider : 'claude')
  return out
}

/** Delay to the next usage repaint: the next minute boundary or the refresh period. */
export function nextUsageTickMs(now) {
  const toMinute = 60_000 - (now % 60_000) + 50
  return Math.min(toMinute, USAGE_REFRESH_MS)
}
