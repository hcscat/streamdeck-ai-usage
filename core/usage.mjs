// Usage normalization shared by every provider (Claude Code, Codex, Gemini via agy).
// Pure functions only: no I/O, no clock reads (callers pass `now`).
//
// Four display states:
//   ok     value is current
//   reset  resets_at <= now: the window has rolled over; keys show it corrected (100 % left, "--", dashed ring)
//   stale  value older than the window's freshness limit (5h: 30 min, 7d: 6 h), shown with a dashed ring
//   none   no trustworthy value ("--"): missing/non-numeric usage, missing/1970 reset,
//          reset further away than the window allows, capture time missing or in the future

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

export const WINDOWS = Object.freeze({
  '5h': Object.freeze({ lengthMs: 5 * HOUR, staleMs: 30 * MIN, horizonMs: 6 * HOUR }),
  '7d': Object.freeze({ lengthMs: 7 * DAY, staleMs: 6 * HOUR, horizonMs: 8 * DAY })
})

/** Anything earlier is treated as "no reset time" (agy reports unused pools as 1970-01-01). */
export const MIN_VALID_EPOCH_MS = Date.UTC(2020, 0, 1)
/** A capture time further in the future than this means the clock went backwards. */
export const CLOCK_SKEW_MS = 5 * MIN

/** Epoch seconds, epoch milliseconds or an ISO string -> epoch ms, else null. */
export function toEpochMs(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) return null
    return value < 1e12 ? Math.round(value * 1000) : Math.round(value)
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const ms = Date.parse(value)
    return Number.isFinite(ms) ? ms : null
  }
  return null
}

/** A percentage clamped to 0..100 without rounding, or null when it is not a number. */
export function exactPct(value) {
  if (value === null || value === undefined || typeof value === 'boolean') return null
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  if (typeof n !== 'number' || !Number.isFinite(n)) return null
  return Math.min(100, Math.max(0, n))
}

/** A percentage rounded and clamped to 0..100, or null when it is not a number. */
export function clampPct(value) {
  const n = exactPct(value)
  return n === null ? null : Math.round(n)
}

function result(window, state, reason, used, resetsAt, capturedAt, exact = null) {
  const keep = state !== 'none'
  return {
    window,
    state,
    reason,
    used_pct: keep ? used : null,
    used_exact: keep ? exact : null,
    remaining_pct: keep ? 100 - used : null,
    resets_at: keep ? resetsAt : null,
    captured_at: capturedAt ?? null
  }
}

/**
 * @param {{used_pct?: unknown, resets_at?: number|null, captured_at?: number|null}|null} raw  times in epoch ms
 * @param {'5h'|'7d'} window
 * @param {number} now epoch ms
 */
export function normalizeWindow(raw, window, now) {
  const spec = WINDOWS[window]
  if (!spec) return result(window, 'none', 'unknown_window', null, null, null)
  if (!raw || typeof raw !== 'object') return result(window, 'none', 'missing', null, null, null)
  if (raw.disabled === true) return result(window, 'none', 'disabled', null, null, null)

  const used = clampPct(raw.used_pct)
  if (used === null) return result(window, 'none', 'no_value', null, null, null)
  // Alerts need the original number to distinguish a genuine zero from a clamped reading.
  const exact = Number(raw.used_pct)

  const capturedAt = typeof raw.captured_at === 'number' && Number.isFinite(raw.captured_at) ? raw.captured_at : null
  if (capturedAt === null || capturedAt < MIN_VALID_EPOCH_MS) return result(window, 'none', 'no_capture_time', null, null, null)
  if (capturedAt > now + CLOCK_SKEW_MS) return result(window, 'none', 'clock_backwards', null, null, capturedAt)

  const resetsAt = typeof raw.resets_at === 'number' && Number.isFinite(raw.resets_at) ? raw.resets_at : null
  if (resetsAt === null || resetsAt < MIN_VALID_EPOCH_MS) return result(window, 'none', 'invalid_reset', null, null, capturedAt)
  if (resetsAt > now + spec.horizonMs) return result(window, 'none', 'reset_too_far', null, null, capturedAt)

  if (resetsAt <= now) return result(window, 'reset', 'reset_passed', used, resetsAt, capturedAt, exact)
  if (now - capturedAt > spec.staleMs) return result(window, 'stale', 'stale', used, resetsAt, capturedAt, exact)
  return result(window, 'ok', 'ok', used, resetsAt, capturedAt, exact)
}

/** Both windows of one provider. `raws` is `{ '5h'?: raw, '7d'?: raw }`. */
export function normalizeWindows(raws, now) {
  return {
    '5h': normalizeWindow(raws?.['5h'] ?? null, '5h', now),
    '7d': normalizeWindow(raws?.['7d'] ?? null, '7d', now)
  }
}

/** Time until a reset in short form: 4d 10h, 3d, 4h 31m, 2h, 45m, <1m. */
export function formatDuration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return ''
  const totalMin = Math.floor(ms / MIN)
  if (totalMin < 1) return '<1m'
  const d = Math.floor(totalMin / (24 * 60))
  const h = Math.floor((totalMin % (24 * 60)) / 60)
  const m = totalMin % 60
  if (d > 0) return h > 0 ? `${d}d ${h}h` : `${d}d`
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`
  return `${m}m`
}

/** Age of a stale value as the key's footer shows it: 방금, 31분 전, 2시간 전, 3일 전. */
export function formatAge(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return ''
  const min = Math.floor(ms / MIN)
  if (min < 1) return '방금'
  if (min < 60) return `${min}분 전`
  const h = Math.floor(min / 60)
  if (h < 48) return `${h}시간 전`
  return `${Math.floor(h / 24)}일 전`
}
