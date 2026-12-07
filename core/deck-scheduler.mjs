// When the Stream Deck plugin reads usage, so it runs no timer it does not need: only the providers
// some visible key shows, at the next minute boundary (countdowns have minute resolution) or after the
// 15 s refresh, whichever is first. The 400 ms blink tick lives in core/usage-alert.mjs and runs only
// while a key blinks.
const VALID = new Set(['claude', 'codex', 'gemini'])
export const USAGE_REFRESH_MS = 15_000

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
