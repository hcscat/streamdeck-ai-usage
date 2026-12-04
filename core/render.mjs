// 144x144 key images as SVG strings (Stream Deck setImage accepts data:image/svg+xml).
// Pure: inputs in, { svg, hash } out. The hash is of the SVG text only, so heartbeat-only state
// changes and sub-minute clock ticks produce the same hash and the plugin can skip setImage.
import { formatDuration, formatAge } from './usage.mjs'

export const COLORS = Object.freeze({
  attention: '#E8590C',
  attentionOff: '#5C2405',
  failure: '#C92A2A',
  working: '#1971C2',
  done_unread: '#2F9E44',
  done: '#24352A',
  idle: '#343A40',
  unknown: '#495057',
  offline: '#212529',
  text: '#FFFFFF',
  subtext: '#CED4DA',
  barOk: '#2F9E44',
  barWarn: '#E8590C',
  barLow: '#C92A2A',
  track: '#495057'
})

const STATE_TEXT = Object.freeze({
  attention: '확인필요',
  failure: '실패',
  working: '작업중',
  done_unread: '완료',
  done: '완료',
  idle: '대기',
  unknown: '미확인'
})

const PROVIDER = Object.freeze({ claude: 'Claude', codex: 'Codex', gemini: 'Gemini' })
const FONT = "'Malgun Gothic','Segoe UI',sans-serif"
export const BLINK_MS = 12_000

export function escapeXml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c])
}

/** FNV-1a 32-bit, hex. */
export function fnv1a(text) {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

/** 1 Hz blink (on/off 500 ms) for the first 12 s of attention, then steady. */
export function attentionPhase(since, now) {
  const t = now - since
  if (!Number.isFinite(t) || t < 0) return 'on'
  if (t >= BLINK_MS) return 'steady'
  return Math.floor(t / 500) % 2 === 0 ? 'on' : 'off'
}

function truncate(s, max) {
  const chars = [...String(s ?? '')]
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : chars.join('')
}

const text = (x, y, size, fill, body, extra = '') =>
  `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${size}" font-weight="700" fill="${fill}" text-anchor="middle"${extra}>${escapeXml(body)}</text>`

function frame(fill, inner, border = '') {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144"><rect x="0" y="0" width="144" height="144" rx="16" fill="${fill}"${border}/>${inner}</svg>`
  return { svg, hash: fnv1a(svg) }
}

/**
 * @param {{label: string, deck_state: string, counts?: {working:number, attention:number, done:number}, attentionSince?: number|null, now: number, connected: boolean}} p
 */
export function renderProjectKey({ label, deck_state, counts = { working: 0, attention: 0, done: 0 }, attentionSince = null, now, connected }) {
  const state = STATE_TEXT[deck_state] ? deck_state : 'idle'
  let fill = COLORS[state]
  let border = ''
  if (state === 'attention') {
    const phase = attentionPhase(attentionSince ?? now, now)
    if (phase === 'off') fill = COLORS.attentionOff
    if (phase === 'steady') border = ' stroke="#FFFFFF" stroke-width="6"'
  }
  const parts = []
  if (counts.working) parts.push(`작업 ${counts.working}`)
  if (counts.attention) parts.push(`확인 ${counts.attention}`)
  const foot = parts.join(' · ')
  if (!connected) {
    const inner = `<g opacity="0.45">${text(72, 44, 26, COLORS.text, truncate(label, 7))}${text(72, 84, 24, COLORS.subtext, STATE_TEXT[state])}</g>${text(72, 124, 20, COLORS.text, '연결 끊김')}`
    return frame(COLORS.offline, inner)
  }
  const inner = `${text(72, 44, 26, COLORS.text, truncate(label, 7))}${text(72, 88, 30, COLORS.text, STATE_TEXT[state])}${foot ? text(72, 126, 18, COLORS.subtext, foot) : ''}`
  return frame(fill, inner, border)
}

/** The three text lines of a usage key for one normalized window. */
export function usageLines(usage, mode, now) {
  const showUsed = mode === 'used'
  if (!usage || usage.state === 'none') return { big: '--', sub: '', foot: '값 없음', dim: false, pct: null }
  if (usage.state === 'reset') return { big: '리셋됨', sub: '', foot: '갱신 대기', dim: false, pct: null }
  const pct = showUsed ? usage.used_pct : usage.remaining_pct
  const big = `${pct}%`
  const sub = showUsed ? '사용' : '남음'
  if (usage.state === 'stale') return { big, sub, foot: formatAge(now - usage.captured_at) || '오래됨', dim: true, pct: usage.remaining_pct }
  return { big, sub, foot: formatDuration(usage.resets_at - now), dim: false, pct: usage.remaining_pct }
}

/**
 * @param {{provider: 'claude'|'codex'|'gemini', window: '5h'|'7d', mode: 'remaining'|'used', usage: object, now: number}} p
 */
export function renderUsageKey({ provider, window, mode, usage, now }) {
  const l = usageLines(usage, mode, now)
  const title = `${PROVIDER[provider] ?? provider} ${window}`
  const value = `${text(72, 80, l.big.length > 4 ? 30 : 40, COLORS.text, l.big)}${l.sub ? text(72, 104, 16, COLORS.subtext, l.sub) : ''}`
  let bar = ''
  if (l.pct !== null) {
    const color = l.pct >= 25 ? COLORS.barOk : l.pct >= 10 ? COLORS.barWarn : COLORS.barLow
    const w = Math.round((116 * l.pct) / 100)
    bar = `<rect x="14" y="110" width="116" height="6" rx="3" fill="${COLORS.track}"/><rect x="14" y="110" width="${w}" height="6" rx="3" fill="${color}"/>`
  }
  const body = `${text(72, 30, 20, COLORS.subtext, title)}${value}${bar}${text(72, 136, 16, COLORS.subtext, l.foot)}`
  const inner = l.dim ? `<g opacity="0.45">${body}</g>` : body
  return frame('#111418', inner)
}
