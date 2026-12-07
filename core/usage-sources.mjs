// Reads the three usage sources with their own trusted roots and isolates their failures:
// a provider that throws, finds a junction, an UNC path or a locked file reports its own error code
// and "no value"; the other providers are read as usual. With a cache (core/usage-cache.mjs) a
// transient failure keeps the last valid value per window. Providers may be async (Codex is).
// createUsageRefresher is what the plugin uses: one shared operation per provider (periodic refresh and
// key presses join the read in flight), each operation applied to the cache exactly once.
import { readApprovedClaudeUsage } from './claude.mjs'
import { readCodexUsage } from './codex.mjs'
import { readApprovedAgyUsage } from './agy.mjs'
import { normalizeWindows } from './usage.mjs'

export const PROVIDER_NAMES = Object.freeze(['claude', 'codex', 'gemini'])

export const PROVIDERS = Object.freeze({
  claude: readApprovedClaudeUsage,
  codex: (env, now, extra) => readCodexUsage({ env, now, cache: extra.codexCache }),
  gemini: readApprovedAgyUsage
})

/**
 * @param {{env?: object, now: number, cache?: ReturnType<import('./usage-cache.mjs').createUsageCache>,
 *   providers?: Partial<typeof PROVIDERS>, only?: Set<string>, codexCache?: Map<string, unknown>,
 *   timeoutMs?: number, inFlight?: Map<string, Promise<unknown>>,
 *   onResult?: (name: string, result: any) => void}} opts
 * @returns {Promise<Record<string, {provider: string, error?: string, windows: object}>>}
 */
export async function readAllUsage({
  env = process.env, now, cache, providers = {}, only, codexCache,
  timeoutMs = 2000, inFlight = new Map(), onResult
} = {}) {
  const out = {}
  const run = async (name) => {
    const failed = (error) => ({ provider: name, error, raws: { '5h': null, '7d': null } })
    let timer
    let result
    try {
      if (inFlight.has(name)) {
        result = failed('timeout')
      } else {
        const read = providers[name] ?? PROVIDERS[name]
        const work = Promise.resolve().then(() => read(env, now, { codexCache }))
        const forget = () => { if (inFlight.get(name) === work) inFlight.delete(name) }
        inFlight.set(name, work)
        void work.then(forget, forget)
        const expiry = new Promise((resolve) => { timer = setTimeout(() => resolve(failed('timeout')), timeoutMs) })
        result = await Promise.race([work, expiry])
      }
      if (!result || typeof result !== 'object') result = failed('exception')
    } catch {
      result = failed('exception')
    } finally {
      clearTimeout(timer)
    }
    out[name] = cache ? cache.apply(name, result, now) : { ...result, windows: result.windows ?? normalizeWindows(result.raws ?? null, now) }
    onResult?.(name, out[name])
  }
  await Promise.allSettled(PROVIDER_NAMES.filter((name) => !only || only.has(name)).map(run))
  return out
}

/**
 * Shared per-provider refresh. Calls for a provider while its operation runs get the same promise
 * (one read, one cache update). A provider read that outlives `timeoutMs` yields a 'timeout' result
 * (held values stay) and no second read of that provider starts until the first one settles.
 * @param {{env?: object, cache: ReturnType<import('./usage-cache.mjs').createUsageCache>, providers?: Partial<typeof PROVIDERS>,
 *   codexCache?: Map<string, unknown>, timeoutMs?: number, now?: () => number, onResult?: (name: string, result: any) => void}} opts
 */
export function createUsageRefresher({ env = process.env, cache, providers = {}, codexCache, timeoutMs = 2000, now = Date.now, onResult } = {}) {
  const ops = new Map()
  const raw = new Map()
  const failed = (name, error) => ({ provider: name, error, raws: { '5h': null, '7d': null } })

  async function readOnce(name) {
    if (raw.has(name)) return failed(name, 'timeout')
    const read = providers[name] ?? PROVIDERS[name]
    if (typeof read !== 'function') return failed(name, 'unknown_provider')
    const work = Promise.resolve().then(() => read(env, now(), { codexCache }))
    raw.set(name, work)
    const forget = () => { if (raw.get(name) === work) raw.delete(name) }
    void work.then(forget, forget)
    let timer
    try {
      const expiry = new Promise((resolve) => { timer = setTimeout(() => resolve(failed(name, 'timeout')), timeoutMs) })
      const result = await Promise.race([work, expiry])
      return result && typeof result === 'object' ? result : failed(name, 'exception')
    } catch {
      return failed(name, 'exception')
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    /** @returns {Promise<{provider: string, error?: string, windows: object}>} */
    refresh(name) {
      if (!PROVIDER_NAMES.includes(name)) return Promise.resolve(cache.apply(name, failed(name, 'unknown_provider'), now()))
      const running = ops.get(name)
      if (running) return running
      const op = (async () => {
        const result = await readOnce(name)
        const applied = cache.apply(name, result, now())
        try {
          onResult?.(name, applied)
        } catch {
          // a listener error never breaks the refresh
        }
        return applied
      })().finally(() => {
        if (ops.get(name) === op) ops.delete(name)
      })
      ops.set(name, op)
      return op
    }
  }
}
