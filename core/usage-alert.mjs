// Background-inverting blink for usage keys: when to blink (createUsageAlert), the shared 400 ms frame
// timer (createBlinkScheduler) and the key press flow (createClickController). SDK-free and clock-
// injected so every rule is unit-tested (docs/specs/usage-only/VERIFICATION.md, TC-UA / TC-UC).
//
// Triggers, per key, each at most once per reset period (resetsAt):
//   1. the colour band gets worse (safe -> warn, warn -> danger, safe -> danger), once per {resetsAt, band}
//   2. the value first enters the user's blink threshold (remaining <= remBlinkAt / used >= usedBlinkAt)
//   3. a reset completes: resets_at passed (shown corrected), or a later resetsAt arrives with a raw
//      used value of exactly 0 (a rounded 0.4 % is not a reset), unless the previous value was already
//      reset / 0 %. A reset already reported by the clock correction consumes the late real value.
// No blink (only a new baseline): the first value of a key (load, restart, willAppear), a changed
// configuration (settings hash, mode), a changed account generation (Codex account switch), after
// none / null (baseline dropped) and after wake from sleep. Stale, held and invalid percentages
// never change the baseline or raise an alert.
import { bandOf, inBlinkZone, usageView, BAND_RANK } from './usage-bands.mjs'

export const BLINK_HALF_MS = 400
export const BLINK_FRAMES = 6 // 3 cycles of off/on, about 2.4 s
/** resets_at values closer than this belong to the same period (providers may jitter by seconds). */
export const PERIOD_TOLERANCE_MS = 10 * 60_000
const validPct = (value) => Number.isFinite(value) && value >= 0 && value <= 100

export function createUsageAlert({ toleranceMs = PERIOD_TOLERANCE_MS } = {}) {
  const keys = new Map()

  return {
    /**
     * @param {string} id
     * @param {{view: object|null, mode: 'remaining'|'used', bands: object, cfgHash: string, accountGen?: string|null, now: number}} o
     * @returns {boolean} true when the key should start blinking now
     */
    observe(id, o) {
      const win = o?.view
      if (win?.state === 'stale' || win?.held) return false
      if (win && win.state !== 'none' &&
        (!validPct(win.used_pct) || (win.used_exact != null && !validPct(win.used_exact)))) return false
      const v = usageView(win)
      if (v.state === 'none' || !Number.isFinite(v.resetsAt)) {
        keys.delete(id)
        return false
      }
      const cfg = `${o.cfgHash}|${o.mode}`
      const gen = o.accountGen ?? null
      const cur = {
        cfg,
        gen,
        period: v.resetsAt,
        band: bandOf(win, o.mode, o.bands),
        zone: inBlinkZone(win, o.mode, o.bands),
        zeroed: v.state === 'reset' || v.usedExact === 0,
        firedBands: new Set(),
        zoneFired: false,
        resetFor: null
      }
      const prev = keys.get(id)
      if (!prev || prev.cfg !== cfg || prev.gen !== gen) {
        keys.set(id, cur)
        return false
      }
      const newer = cur.period > prev.period + toleranceMs
      const same = Math.abs(cur.period - prev.period) <= toleranceMs
      let fire = false

      if (v.state === 'reset') {
        if (same && !prev.zeroed && prev.resetFor !== prev.period) {
          fire = true
          cur.resetFor = cur.period
        } else cur.resetFor = prev.resetFor
      } else if (newer && v.usedExact === 0 && !prev.zeroed && prev.resetFor !== prev.period) {
        fire = true
      }

      if (same) {
        cur.firedBands = prev.firedBands
        cur.zoneFired = prev.zoneFired
        if (v.state !== 'reset') cur.resetFor = prev.resetFor
        if (v.state === 'ok') {
          if (BAND_RANK[cur.band] > BAND_RANK[prev.band] && !cur.firedBands.has(cur.band)) {
            fire = true
            cur.firedBands.add(cur.band)
          }
          if (cur.zone && !prev.zone && !cur.zoneFired) {
            fire = true
            cur.zoneFired = true
          }
        }
      } else if (!newer) {
        // older data than the baseline (a stale value came back): keep the newer baseline
        return false
      }
      keys.set(id, cur)
      return fire && o.bands?.blinkEnabled !== false
    },
    forget(id) {
      keys.delete(id)
    },
    rebaselineAll() {
      keys.clear()
    },
    size: () => keys.size
  }
}

/**
 * One timer for all blinking keys, running only while at least one key blinks.
 * @param {{now?: () => number, setTimeout?: Function, clearTimeout?: Function, onTick: (ids: string[]) => void}} io
 */
export function createBlinkScheduler({ now = Date.now, setTimeout: setT = setTimeout, clearTimeout: clearT = clearTimeout, onTick }) {
  const started = new Map()
  let timer = null

  const stop = () => {
    if (timer !== null) clearT(timer)
    timer = null
  }
  const arm = () => {
    if (timer === null && started.size > 0) timer = setT(tick, BLINK_HALF_MS)
  }
  function tick() {
    timer = null
    const t = now()
    const ids = [...started.keys()]
    for (const id of ids) if (t - started.get(id) >= BLINK_HALF_MS * BLINK_FRAMES) started.delete(id)
    arm()
    try {
      onTick(ids)
    } catch {
      // the painter reports its own errors
    }
  }

  return {
    start(id) {
      started.set(id, now())
      arm()
    },
    /** @returns {boolean} true when the key was blinking */
    cancel(id) {
      const was = started.delete(id)
      if (started.size === 0) stop()
      return was
    },
    /** 'off' | 'on' while blinking (OFF first), null when steady. */
    frame(id) {
      if (!started.has(id)) return null
      const i = Math.floor((now() - started.get(id)) / BLINK_HALF_MS)
      if (i < 0 || i >= BLINK_FRAMES) return null
      return i % 2 === 0 ? 'off' : 'on'
    },
    isBlinking: (id) => started.has(id),
    size: () => started.size,
    dispose() {
      started.clear()
      stop()
    }
  }
}

/** True when a click refresh of the selected window succeeded (showOk), false for showAlert. */
export function clickFeedback(result, window) {
  if (!result || typeof result !== 'object' || result.error) return false
  const w = result.windows?.[window]
  return Boolean(w) && w.state !== 'none'
}

/**
 * Key press: re-read only that provider. A press while blinking stops the blink and sends the steady
 * frame first; presses within `repeatMs` of the previous one only force a re-render.
 * @param {{now?: () => number, refresh: (provider: string) => Promise<object>, cancelBlink: (id: string) => boolean,
 *   paintSteady: (id: string) => Promise<unknown>, forceRepaint: (id: string) => Promise<unknown>,
 *   showOk: (id: string) => Promise<unknown>, showAlert: (id: string) => Promise<unknown>, repeatMs?: number}} deps
 */
export function createClickController({ now = Date.now, refresh, cancelBlink, paintSteady, forceRepaint, showOk, showAlert, repeatMs = 1000 }) {
  const keys = new Map()
  return {
    async press(id, settings) {
      const t = now()
      let state = keys.get(id)
      if (!state) keys.set(id, (state = { lastAt: undefined, pending: 0 }))
      const prev = state.lastAt
      state.lastAt = t
      const wasBlinking = cancelBlink(id)
      if (prev !== undefined && t - prev >= 0 && t - prev < repeatMs) {
        await forceRepaint(id)
        return 'repaint'
      }
      state.pending++
      try {
        if (wasBlinking) await paintSteady(id)
        let result = null
        try {
          result = await refresh(settings.provider)
        } catch {
          // A rejected refresh gets the same alert as a provider error.
        }
        const ok = clickFeedback(result, settings.window)
        await (ok ? showOk(id) : showAlert(id))
        return ok ? 'ok' : 'alert'
      } finally {
        state.pending--
      }
    },
    isFeedbackPending(id) {
      return (keys.get(id)?.pending ?? 0) > 0
    },
    forget(id) {
      keys.delete(id)
    }
  }
}
