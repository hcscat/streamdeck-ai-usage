// Reference SVG samples of the E design v2 usage key, rendered by core/render.mjs (not shipped in the
// plugin). tools/gen-png-samples.ps1 rasterizes some of them (and key-default.svg -> imgs/keys/usage*.png).
// Usage: node tools/gen-samples.mjs        (writes streamdeck/samples/*.svg, removes stale *.svg)
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderUsageKey } from '../core/render.mjs'
import { normalizeWindow } from '../core/usage.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const NOW = Date.UTC(2026, 11, 7, 3, 0, 0)
const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const w5 = (used, over = {}) => normalizeWindow({ used_pct: used, resets_at: NOW + HOUR + 49 * MIN + 30_000, captured_at: NOW - MIN, ...over }, '5h', NOW)
const w7 = (used, over = {}) => normalizeWindow({ used_pct: used, resets_at: NOW + 3 * DAY + 2 * HOUR + 30_000, captured_at: NOW - MIN, ...over }, '7d', NOW)
const key = (o) => renderUsageKey({ window: '5h', mode: 'remaining', now: NOW, ...o })

/** name -> { svg, hash } */
export function buildSamples() {
  const none = key({ provider: 'claude', usage: null })
  return {
    'usage-e1-claude-safe': key({ provider: 'claude', usage: w5(37) }),
    'usage-e1-codex-7d-used': key({ provider: 'codex', window: '7d', mode: 'used', usage: w7(62) }),
    'usage-e2-claude-safe': key({ provider: 'claude', bgStyle: 'e2', usage: w5(37) }),
    'usage-e2-codex-warn': key({ provider: 'codex', bgStyle: 'e2', usage: w5(62) }),
    'usage-e2-gemini-danger': key({ provider: 'gemini', bgStyle: 'e2', usage: w5(88) }),
    'usage-e3-claude-warn': key({ provider: 'claude', trafficBg: true, usage: w5(62) }),
    'usage-e3-gemini-danger': key({ provider: 'gemini', trafficBg: true, usage: w5(88) }),
    'usage-blink-off': key({ provider: 'codex', usage: w5(88), frame: 'off' }),
    'usage-stale': key({ provider: 'claude', usage: w5(37, { captured_at: NOW - 45 * MIN }) }),
    'usage-reset': key({ provider: 'gemini', usage: w5(80, { resets_at: NOW - MIN }) }),
    'usage-none': key({ provider: 'gemini', window: '7d', usage: normalizeWindow(null, '7d', NOW) }),
    // default key image before the plugin paints (no brand icon: the provider is not known yet)
    'key-default': { svg: none.svg.replace(/<defs>[\s\S]*?<\/defs>/, '').replace(/<g transform="translate\(49 33\)[^"]*">[\s\S]*?<\/g>/, '').replace('>5H --<', '>AI USAGE<'), hash: '' }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = path.join(ROOT, 'streamdeck', 'samples')
  fs.mkdirSync(dir, { recursive: true })
  const samples = buildSamples()
  for (const n of fs.readdirSync(dir)) if (n.endsWith('.svg') && !samples[n.slice(0, -4)]) fs.rmSync(path.join(dir, n))
  for (const [name, img] of Object.entries(samples)) fs.writeFileSync(path.join(dir, `${name}.svg`), img.svg)
  console.log(`wrote ${Object.keys(samples).length} SVG samples`)
}
