// Last-good cache for usage windows, per provider and per window.
// A single failed read (file locked by the writer, log rotation, a half-written snapshot) must not
// blank a key that showed a valid value a moment ago. Held values keep their own capture time, so
// they still turn stale (with their age) or "reset" exactly as a fresh value would.
//
// Rules for each window:
//   - a fresh valid observation replaces the stored one unless the stored one is newer
//   - an error, a missing window or an invalid value keeps the stored one (`held: true`)
//   - a window the source marks `disabled` clears the stored value
//
// Account generation: a reader that knows which account its values belong to (Codex) attaches a
// private key under the ACCOUNT_GENERATION symbol. Symbols are not serialized (JSON, Object.keys), so
// the key never reaches logs, the Property Inspector or state files. When it changes, or the reader
// reports `account_unverified`, both windows of that provider are dropped at once. apply() hands the
// current generation on under the same symbol (core/usage-alert.mjs re-baselines without blinking).
import { normalizeWindow } from './usage.mjs'

const WINDOW_KEYS = ['5h', '7d']
export const ACCOUNT_GENERATION = Symbol('ai-status-deck.account-generation')

export function createUsageCache() {
  /** provider -> window -> raw */
  const store = new Map()
  /** provider -> account generation of the stored values */
  const generations = new Map()

  return {
    /**
     * @param {string} provider
     * @param {{error?: string, raws?: Record<string, object|null>}} result a provider read
     * @param {number} now
     */
    apply(provider, result, now) {
      const gen = result?.[ACCOUNT_GENERATION]
      const accountChanged = typeof gen === 'string' && generations.has(provider) && generations.get(provider) !== gen
      if (result?.error === 'account_unverified' || accountChanged) {
        store.delete(provider)
        generations.delete(provider)
      }
      if (typeof gen === 'string') generations.set(provider, gen)
      let mine = store.get(provider)
      if (!mine) store.set(provider, (mine = {}))
      const windows = {}
      for (const w of WINDOW_KEYS) {
        const fresh = result?.error ? null : (result?.raws?.[w] ?? null)
        if (fresh && fresh.disabled === true) {
          delete mine[w]
          windows[w] = { ...normalizeWindow(fresh, w, now), held: false }
          continue
        }
        const freshOk = fresh && normalizeWindow(fresh, w, now).state !== 'none'
        const stored = mine[w]
        if (freshOk && (!stored || !(stored.captured_at > fresh.captured_at))) mine[w] = fresh
        const shown = mine[w] ?? fresh
        windows[w] = { ...normalizeWindow(shown, w, now), held: Boolean(mine[w]) && shown !== fresh }
      }
      const out = { provider, ...(result?.error ? { error: result.error } : {}), windows }
      // handed on (not serialized) so the blink state machine can re-baseline on an account switch
      if (generations.has(provider)) out[ACCOUNT_GENERATION] = generations.get(provider)
      return out
    },
    clear(provider) {
      if (provider) {
        store.delete(provider)
        generations.delete(provider)
      } else {
        store.clear()
        generations.clear()
      }
    }
  }
}
