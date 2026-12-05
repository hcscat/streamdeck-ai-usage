// Writes the Phase 0 SVG samples (and a manifest for the PNG twin generator) from core/render.mjs.
// Output: streamdeck/samples/*.svg (reference only; Phase 1 no longer ships samples inside the plugin)
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderProjectKey, renderUsageKey } from '../core/render.mjs'
import { normalizeWindow } from '../core/usage.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const NOW = Date.UTC(2026, 11, 3, 3, 0, 0)
const MIN = 60_000
const HOUR = 60 * MIN
const w5 = (over) => normalizeWindow({ used_pct: 37, resets_at: NOW + 2 * HOUR + 15 * MIN, captured_at: NOW - MIN, ...over }, '5h', NOW)

const samples = {
  'project-attention': renderProjectKey({ label: '웹앱', deck_state: 'attention', counts: { working: 1, attention: 1, done: 0 }, attentionSince: NOW - 20_000, now: NOW, connected: true }),
  'project-working': renderProjectKey({ label: 'ai덱', deck_state: 'working', counts: { working: 2, attention: 0, done: 0 }, now: NOW, connected: true }),
  'project-done': renderProjectKey({ label: 'docs', deck_state: 'done_unread', counts: { working: 0, attention: 0, done: 1 }, now: NOW, connected: true }),
  'project-failure': renderProjectKey({ label: 'api', deck_state: 'failure', counts: { working: 0, attention: 0, done: 1 }, now: NOW, connected: true }),
  'project-offline': renderProjectKey({ label: '웹앱', deck_state: 'working', counts: { working: 1, attention: 0, done: 0 }, now: NOW, connected: false }),
  'usage-high': renderUsageKey({ provider: 'codex', window: '5h', mode: 'remaining', usage: w5({ used_pct: 12 }), now: NOW }),
  'usage-low': renderUsageKey({ provider: 'claude', window: '7d', mode: 'remaining', usage: normalizeWindow({ used_pct: 86, resets_at: NOW + 2 * 24 * HOUR, captured_at: NOW - MIN }, '7d', NOW), now: NOW }),
  'usage-claude-5h': renderUsageKey({ provider: 'claude', window: '5h', mode: 'remaining', usage: w5({}), now: NOW }),
  'usage-codex-7d-used': renderUsageKey({ provider: 'codex', window: '7d', mode: 'used', usage: normalizeWindow({ used_pct: 83, resets_at: NOW + 3 * 24 * HOUR, captured_at: NOW - MIN }, '7d', NOW), now: NOW }),
  'usage-reset': renderUsageKey({ provider: 'gemini', window: '5h', mode: 'remaining', usage: w5({ resets_at: NOW - MIN }), now: NOW }),
  'usage-stale': renderUsageKey({ provider: 'claude', window: '5h', mode: 'remaining', usage: w5({ captured_at: NOW - 45 * MIN }), now: NOW }),
  'usage-none': renderUsageKey({ provider: 'gemini', window: '7d', mode: 'remaining', usage: normalizeWindow(null, '7d', NOW), now: NOW })
}

const outs = [path.join(ROOT, 'streamdeck', 'samples')]
for (const dir of outs) {
  fs.mkdirSync(dir, { recursive: true })
  for (const [name, img] of Object.entries(samples)) fs.writeFileSync(path.join(dir, `${name}.svg`), img.svg)
}
console.log(`wrote ${Object.keys(samples).length} SVG samples x ${outs.length} folders`)
