// Claude Code usage. Claude Code passes `rate_limits.{five_hour,seven_day}.{used_percentage,
// resets_at (epoch seconds)}` to the statusLine command (Pro/Max/Ultra, after the first API
// response; a window disappears once its reset passes). The statusLine script mirrors only those
// fields, each window with its own capture time, to claude-usage.json
// (integrations/claude-statusline/ai-status-deck-usage-mirror.mjs). This module parses the payload
// shape and reads the mirror file.
//
// Mirror file (schema 1):
//   { schema: 1, source: 'claude-statusline', written_at: ISO,
//     windows: { '5h'?: { used_pct, resets_at: epoch s, captured_at: ISO }, '7d'?: {...} } }
import path from 'node:path'
import { readJsonSafe, readJsonSafeAsync } from './atomic-file.mjs'
import { normalizeWindows, toEpochMs } from './usage.mjs'
import { deckLocation } from './deck-dir.mjs'

export const CLAUDE_MIRROR_FILE = 'claude-usage.json'
export const CLAUDE_MIRROR_MAX_BYTES = 16 * 1024
const SOURCE_KEYS = Object.freeze({ '5h': 'five_hour', '7d': 'seven_day' })

export function claudeLocation(env = process.env) {
  const d = deckLocation(env)
  return { file: d.dir ? path.join(d.dir, CLAUDE_MIRROR_FILE) : null, root: d.root }
}
export const defaultClaudeMirrorPath = (env = process.env) => claudeLocation(env).file

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** Raw windows from a statusLine stdin payload, or null when it carries no rate_limits. */
export function claudeWindowsFromStatusline(data, capturedAt) {
  const rl = data && typeof data === 'object' ? data.rate_limits : null
  if (!rl || typeof rl !== 'object') return null
  const out = {}
  for (const [key, src] of Object.entries(SOURCE_KEYS)) {
    const w = rl[src]
    out[key] = w && typeof w === 'object' ? { used_pct: num(w.used_percentage), resets_at: toEpochMs(w.resets_at), captured_at: capturedAt } : null
  }
  return out
}

const empty = () => ({ '5h': null, '7d': null })

export async function readApprovedClaudeUsage(env, now) {
  const { file, root } = claudeLocation(env)
  if (!file) return normalizeMirror({ ok: false, code: 'unapproved_root' }, now)
  return normalizeMirror(await readJsonSafeAsync(file, { schema: 1, maxBytes: CLAUDE_MIRROR_MAX_BYTES, root }), now)
}

/**
 * Normalized windows from the mirror file.
 * @param {{root?: string}} [opts] trusted root (the deck folder)
 */
export function readClaudeUsage(file, now, opts = {}) {
  return normalizeMirror(readJsonSafe(file, { schema: 1, maxBytes: CLAUDE_MIRROR_MAX_BYTES, root: opts.root }), now)
}

function normalizeMirror(r, now) {
  if (!r.ok) return { provider: 'claude', error: r.code, raws: empty(), windows: normalizeWindows(null, now) }
  const snap = r.value
  if (snap.source !== 'claude-statusline' || !snap.windows || typeof snap.windows !== 'object' || Array.isArray(snap.windows)) {
    return { provider: 'claude', error: 'schema_mismatch', raws: empty(), windows: normalizeWindows(null, now) }
  }
  const raws = empty()
  for (const k of ['5h', '7d']) {
    const w = snap.windows[k]
    if (!w || typeof w !== 'object') continue
    // resets_at is epoch seconds in the file; anything else is refused rather than guessed
    const resetsSec = Number.isInteger(w.resets_at) && w.resets_at > 0 && w.resets_at < 1e11 ? w.resets_at : null
    raws[k] = { used_pct: num(w.used_pct), resets_at: resetsSec === null ? null : resetsSec * 1000, captured_at: toEpochMs(w.captured_at) }
  }
  return { provider: 'claude', raws, windows: normalizeWindows(raws, now) }
}
