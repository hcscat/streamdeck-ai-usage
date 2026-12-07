// AI Usage Deck: bundled Claude Code statusLine for a NEW setup (no statusLine of your own yet).
// Built into the plugin as bin/claude-statusline.mjs; one line in %USERPROFILE%\.claude\settings.json:
//   "statusLine": { "type": "command", "command": "node \"<plugin folder>/bin/claude-statusline.mjs\"" }
// (Already using a statusLine? Keep it and use the reviewed patch instead: docs/PHASE1_SETUP.md advanced B.)
//
// Reads the statusLine JSON from stdin (at most 1 MiB, 2 s), prints one line ("Claude · 5H 63% · 7D 88% left"),
// then hands ONLY rate_limits.{five_hour,seven_day}.{used_percentage,resets_at} to the reviewed mirror,
// which writes claude-usage.json into the approved deck folder (<LOCALAPPDATA>\AIStatusDeck; an explicit
// AI_STATUS_DECK_LOCAL_ROOTS deck must be that same folder). The mirror never creates folders (the
// Stream Deck plugin creates the deck folder when a Claude key appears) and has a 150 ms budget.
// Fail-open: any error still prints the line and exits 0. No network, no child process.
import { mirror } from './ai-status-deck-usage-mirror.mjs'
import { approvedLocalRoot } from '../../core/atomic-file.mjs'

const MAX_INPUT = 1024 * 1024
const READ_TIMEOUT_MS = 2000
const MIRROR_BUDGET_MS = 150

function readStdin() {
  return new Promise((resolve) => {
    const chunks = []
    let size = 0
    let done = false
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(size > MAX_INPUT ? '' : Buffer.concat(chunks).toString('utf8'))
    }
    const timer = setTimeout(finish, READ_TIMEOUT_MS)
    process.stdin.on('data', (chunk) => {
      size += chunk.length
      if (size <= MAX_INPUT) chunks.push(chunk)
      else finish()
    })
    process.stdin.on('end', finish)
    process.stdin.on('error', finish)
  })
}

const finite = (v) => typeof v === 'number' && Number.isFinite(v)

/** The two quota windows only, with only the two fields the mirror needs. */
export function quotaOnly(data) {
  const rl = data && typeof data === 'object' ? data.rate_limits : null
  const out = {}
  for (const name of ['five_hour', 'seven_day']) {
    const w = rl && typeof rl === 'object' ? rl[name] : null
    if (w && finite(w.used_percentage) && finite(w.resets_at)) out[name] = { used_percentage: w.used_percentage, resets_at: w.resets_at }
  }
  return out
}

/** The printed status line: remaining % per window, nothing else from the payload. */
export function statusText(data) {
  const q = quotaOnly(data)
  const left = (w) => `${Math.max(0, Math.min(100, Math.round(100 - w.used_percentage)))}%`
  const parts = []
  if (q.five_hour) parts.push(`5H ${left(q.five_hour)}`)
  if (q.seven_day) parts.push(`7D ${left(q.seven_day)}`)
  return parts.length ? `Claude · ${parts.join(' · ')} left` : 'Claude'
}

async function main() {
  let data = null
  try {
    const text = await readStdin()
    data = JSON.parse(text.replace(/^﻿/, ''))
  } catch {
    data = null
  }
  await new Promise((resolve) => process.stdout.write(`${statusText(data)}\n`, () => resolve()))
  const rate_limits = quotaOnly(data)
  if (!Object.keys(rate_limits).length) return
  let dir = null
  try {
    dir = approvedLocalRoot('deck', process.env)
  } catch {
    dir = null
  }
  if (!dir) return
  let timer
  const budget = new Promise((resolve) => { timer = setTimeout(resolve, MIRROR_BUDGET_MS + 50) })
  try {
    await Promise.race([mirror({ rate_limits }, { dir, budgetMs: MIRROR_BUDGET_MS }), budget])
  } finally {
    clearTimeout(timer)
  }
}

main().catch(() => {}).finally(() => process.exit(0))
