// 144x144 usage key images (E design v2) as SVG strings; Stream Deck setImage accepts
// data:image/svg+xml. Pure: inputs in, { svg, hash } out. The hash is of the SVG text only, so
// sub-minute clock ticks produce the same hash and the plugin can skip setImage.
//
// Layout: circular progress ring (centre 72,56, outer radius 47, fixed 1.5x stroke 13.5 -> R 40.25,
// inner radius 33.5) starting at 12 o'clock, a dark medallion (r 34.5) behind the official brand
// icon (inline 24x24 path scaled to 46 px by a root-level <g transform>; no external URL), and one bottom line "5H 1h 49m" (window and time
// to reset only: no %, no model name, English only).
// Styles: E1 dark brand tint + traffic-light ring (default), E2 vivid brand colour + high-contrast ring,
// E3 (trafficBg) the whole key in the band colour. Stale and reset-passed values use a dashed ring.
// The blink OFF frame keeps ring, icon and time on #0f172a with an 8 px border in the state colour.
// Qt6Svg compatibility (Stream Deck renders setImage SVG with Qt6Svg): one root <svg> only, because Qt6Svg
// 6.11 skips a nested <svg> and everything inside it (QTBUG-121981); gradients in a root-level <defs>; icon
// path data emitted as absolute M/L/C/A/Z commands with single-space separators and stand-alone arc flags.
import { formatDuration } from './usage.mjs'
import { usageView, bandOf, DEFAULT_BANDS } from './usage-bands.mjs'

export const RING = Object.freeze({ cx: 72, cy: 56, outer: 47, stroke: 13.5, r: 40.25, inner: 33.5, medallion: 34.5, iconPx: 46 })
const MEDALLION_FILL = '#12151d'
const DASH = '10 6'
const FONT = "'Segoe UI',Arial,sans-serif"

/** Official brand icons, 24x24 view box (used only to identify the subscription; not affiliated). */
export const ICONS = Object.freeze({
  claude: Object.freeze({
    paths: [{ d: 'M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z', fill: '#D97757', rule: 'nonzero' }],
    gradients: []
  }),
  codex: Object.freeze({
    paths: [{ d: 'M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z', fill: '#FFFFFF', rule: 'evenodd' }],
    gradients: []
  }),
  gemini: (() => {
    const d = 'M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z'
    return Object.freeze({
      paths: [{ d, fill: '#3186FF' }, { d, fill: 'url(#gem-0)' }, { d, fill: 'url(#gem-1)' }, { d, fill: 'url(#gem-2)' }],
      gradients: [
        { id: 'gem-0', x1: 7, y1: 15.5, x2: 11, y2: 12, color: '#08B962', offset: 1 },
        { id: 'gem-1', x1: 8, y1: 5.5, x2: 11.5, y2: 11, color: '#F94543', offset: 1 },
        { id: 'gem-2', x1: 3.5, y1: 13.5, x2: 17.5, y2: 12, color: '#FABC12', offset: 0.46 }
      ]
    })
  })()
})

/** Key colours per style. E1 background tints, E2 brand colours, ring colours per band. */
export const STYLE = Object.freeze({
  e1: Object.freeze({
    bg: Object.freeze({ claude: '#231612', codex: '#10201d', gemini: '#131a2e' }),
    ring: Object.freeze({ safe: '#22c55e', warn: '#eab308', danger: '#ef4444' }),
    fg: '#ffffff',
    border: true
  }),
  e2: Object.freeze({
    bg: Object.freeze({ claude: '#9a4322', codex: '#0f766e', gemini: '#1d4ed8' }),
    ring: Object.freeze({ safe: '#ffffff', warn: '#fef08a', danger: '#fecaca' }),
    fg: '#ffffff',
    border: false
  })
})
/** E3: the whole key in the band colour (trafficBg). */
export const TRAFFIC_BG = Object.freeze({
  safe: Object.freeze({ bg: '#15803d', fg: '#ffffff' }),
  warn: Object.freeze({ bg: '#eab308', fg: '#111827' }),
  danger: Object.freeze({ bg: '#dc2626', fg: '#ffffff' })
})
/** State colour of the blink OFF frame border (and of its ring in E3). */
export const STATE_COLOR = STYLE.e1.ring
export const BLINK_OFF_BG = '#0f172a'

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

const num = (n) => String(Math.round(n * 1000) / 1000)

const ICON_SCALE = RING.iconPx / 24
const ICON_TRANSFORM = `translate(${RING.cx - RING.iconPx / 2} ${RING.cy - RING.iconPx / 2}) scale(${ICON_SCALE})`

const n4 = (v) => {
  const r = Math.round(v * 1e4) / 1e4
  return Object.is(r, -0) ? '0' : String(r)
}

/**
 * Official compact path data -> the same geometry as absolute "M x y L x y C ... A rx ry rot large sweep x y Z"
 * with one space between tokens (H/V become L, implicit repeats get their letter, arc flags stand alone).
 * Throws on commands the brand icons do not use (S, Q, T), so a new icon cannot slip through unconverted.
 */
export function normalizePathData(d) {
  const ARGS = { M: 2, L: 2, H: 1, V: 1, C: 6, A: 7, Z: 0 }
  const out = []
  let i = 0
  let cmd = ''
  let x = 0, y = 0, sx = 0, sy = 0
  const skip = () => { while (i < d.length && /[\s,]/.test(d[i])) i++ }
  const NUM = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y
  const number = () => {
    skip()
    NUM.lastIndex = i
    const m = NUM.exec(d)
    if (!m) throw new Error(`path number expected at ${i}`)
    i = NUM.lastIndex
    return Number(m[0])
  }
  const flag = () => {
    skip()
    if (d[i] !== '0' && d[i] !== '1') throw new Error(`arc flag expected at ${i}`)
    return d[i++]
  }
  for (;;) {
    skip()
    if (i >= d.length) break
    if (/[A-Za-z]/.test(d[i])) cmd = d[i++]
    else if (!cmd || cmd === 'Z' || cmd === 'z') throw new Error(`path command expected at ${i}`)
    const up = cmd.toUpperCase()
    if (!(up in ARGS)) throw new Error(`unsupported path command ${cmd}`)
    const ox = cmd === up ? 0 : x
    const oy = cmd === up ? 0 : y
    switch (up) {
      case 'Z': out.push('Z'); x = sx; y = sy; break
      case 'M': x = ox + number(); y = oy + number(); sx = x; sy = y; out.push(`M ${n4(x)} ${n4(y)}`); cmd = cmd === up ? 'L' : 'l'; break
      case 'L': x = ox + number(); y = oy + number(); out.push(`L ${n4(x)} ${n4(y)}`); break
      case 'H': x = ox + number(); out.push(`L ${n4(x)} ${n4(y)}`); break
      case 'V': y = oy + number(); out.push(`L ${n4(x)} ${n4(y)}`); break
      case 'C': {
        const c = [ox + number(), oy + number(), ox + number(), oy + number(), ox + number(), oy + number()]
        x = c[4]; y = c[5]
        out.push(`C ${c.map(n4).join(' ')}`)
        break
      }
      case 'A': {
        const rx = number(), ry = number(), rot = number(), large = flag(), sweep = flag()
        x = ox + number(); y = oy + number()
        out.push(`A ${n4(rx)} ${n4(ry)} ${n4(rot)} ${large} ${sweep} ${n4(x)} ${n4(y)}`)
        break
      }
    }
  }
  return out.join(' ')
}

/** Per provider: root-level <defs> (Gemini gradients, in the 24x24 icon user space) and the icon group. */
const ICON_MARKUP = Object.freeze(Object.fromEntries(Object.entries(ICONS).map(([name, icon]) => {
  const defs = icon.gradients.length
    ? `<defs>${icon.gradients.map((g) => `<linearGradient id="${g.id}" gradientUnits="userSpaceOnUse" x1="${g.x1}" y1="${g.y1}" x2="${g.x2}" y2="${g.y2}"><stop offset="0" stop-color="${g.color}"/><stop offset="${g.offset}" stop-color="${g.color}" stop-opacity="0"/></linearGradient>`).join('')}</defs>`
    : ''
  const paths = icon.paths.map((p) => `<path d="${normalizePathData(p.d)}" fill="${p.fill}"${p.rule ? ` fill-rule="${p.rule}"` : ''}/>`).join('')
  return [name, Object.freeze({ defs, group: `<g transform="${ICON_TRANSFORM}">${paths}</g>` })]
})))

function ringSvg(pct, color, trackColor, dashed) {
  const { cx, cy, r, stroke } = RING
  const dash = dashed ? ` stroke-dasharray="${DASH}"` : ''
  const track = `<circle class="track" cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${trackColor}" stroke-opacity="0.22" stroke-width="${stroke}"${dash}/>`
  if (pct === null || pct <= 0) return track
  const rotate = ` transform="rotate(-90 ${cx} ${cy})"`
  if (pct >= 100) return `${track}<circle class="arc" cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${color}" stroke-width="${stroke}"${dash}${rotate} data-pct="100"/>`
  const a = (2 * Math.PI * pct) / 100
  const d = `M ${num(cx + r)} ${num(cy)} A ${r} ${r} 0 ${pct > 50 ? 1 : 0} 1 ${num(cx + r * Math.cos(a))} ${num(cy + r * Math.sin(a))}`
  const cap = dashed ? '' : ' stroke-linecap="round"'
  return `${track}<path class="arc" d="${d}" fill="none" stroke="${color}" stroke-width="${stroke}"${cap}${dash}${rotate} data-pct="${pct}"/>`
}

/** The bottom line: "5H 1h 49m", "7D 3d 2h", "5H <1m" or "5H --". */
export function footText(window, view, now) {
  const label = window === '7d' ? '7D' : '5H'
  if (view.state === 'none' || view.state === 'reset') return `${label} --`
  const t = formatDuration(view.resetsAt - now)
  return `${label} ${t || '--'}`
}

/**
 * @param {{provider: 'claude'|'codex'|'gemini', window: '5h'|'7d', mode: 'remaining'|'used', usage: object|null,
 *   now: number, bgStyle?: 'e1'|'e2', trafficBg?: boolean, bands?: object, frame?: 'steady'|'off'}} p
 */
export function renderUsageKey({ provider, window, mode, usage, now, bgStyle = 'e1', trafficBg = false, bands = DEFAULT_BANDS, frame = 'steady' }) {
  const style = STYLE[bgStyle] ?? STYLE.e1
  const prov = ICONS[provider] ? provider : 'claude'
  // A paint can run between provider refreshes, including at the exact reset time.
  const resetPassed = Number.isFinite(usage?.resets_at) && usage.resets_at <= now
  const display = resetPassed && (usage.state === 'ok' || usage.state === 'stale')
    ? { ...usage, state: 'reset' }
    : usage
  const view = usageView(display)
  const band = bandOf(display, mode, bands)
  const pct = view.state === 'none' ? null : mode === 'used' ? view.used : view.remaining
  const off = frame === 'off'
  const traffic = trafficBg && band !== 'none' ? TRAFFIC_BG[band] : null

  let bg = style.bg[prov]
  let fg = style.fg
  let ring = band === 'none' ? fg : style.ring[band]
  let frameRect
  if (off) {
    bg = BLINK_OFF_BG
    fg = '#ffffff'
    if (traffic) ring = STATE_COLOR[band]
    const border = band === 'none' ? '#ffffff' : STATE_COLOR[band]
    frameRect = `<rect width="144" height="144" rx="18" fill="${bg}"/><rect x="4" y="4" width="136" height="136" rx="14" fill="none" stroke="${border}" stroke-width="8"/>`
  } else {
    if (traffic) {
      bg = traffic.bg
      fg = traffic.fg
      ring = traffic.fg
    }
    const border = style.border && !traffic ? ' stroke="#ffffff" stroke-opacity="0.16" stroke-width="2"' : ''
    frameRect = `<rect width="144" height="144" rx="18" fill="${bg}"${border}/>`
  }
  const medallion = `<circle cx="${RING.cx}" cy="${RING.cy}" r="${RING.medallion}" fill="${MEDALLION_FILL}"/>`
  const text = `<text x="72" y="131" font-family="${FONT}" font-size="21" font-weight="700" fill="${fg}" text-anchor="middle">${escapeXml(footText(window, view, now))}</text>`
  const icon = ICON_MARKUP[prov]
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">${icon.defs}${frameRect}${ringSvg(pct, ring, fg, view.dashed)}${medallion}${icon.group}${text}</svg>`
  return { svg, hash: fnv1a(svg) }
}
