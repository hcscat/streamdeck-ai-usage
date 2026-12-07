// Property Inspector logic for the AI Usage key: the two colour boundaries and the blink threshold per
// display mode, saved together. Local file, no network, no remote code.
//
// sdpi-components saves the whole settings object from one shared store. The six band fields are bound
// with useSettings(name, onRemote, 0, false): typing only updates the local preview ('input'), and on
// change / blur / Apply the six values are put into the store without saving, then ONE save happens
// through the 'bandsSig' field (a signature of the six values; unchanged values do not save at all).
// So a half-typed value is never stored and the key never flickers through intermediate colours.
// sanitizeBands mirrors core/usage-bands.mjs (TC-UP02 compares both).
(function () {
  'use strict'
  const FIELDS = ['remSafe', 'remDanger', 'remBlinkAt', 'usedSafe', 'usedDanger', 'usedBlinkAt']
  const DEFAULTS = { remSafe: 51, remDanger: 20, remBlinkAt: 20, usedSafe: 49, usedDanger: 80, usedBlinkAt: 80, blinkEnabled: true }
  const COLORS = { safe: '#22c55e', warn: '#eab308', danger: '#ef4444' }

  function pct(value, fallback) {
    if (value === null || value === undefined || typeof value === 'boolean') return fallback
    if (typeof value === 'string' && value.trim() === '') return fallback
    const n = typeof value === 'string' ? Number(value) : value
    if (typeof n !== 'number' || !Number.isFinite(n)) return fallback
    return Math.min(99, Math.max(1, Math.round(n)))
  }
  const bool = (value, fallback) => (value === true || value === 'true' ? true : value === false || value === 'false' ? false : fallback)

  function sanitizeBands(settings) {
    const s = settings && typeof settings === 'object' ? settings : {}
    const out = {}
    for (const k of FIELDS) out[k] = pct(s[k], DEFAULTS[k])
    if (out.remSafe < out.remDanger) [out.remSafe, out.remDanger] = [out.remDanger, out.remSafe]
    if (out.usedSafe > out.usedDanger) [out.usedSafe, out.usedDanger] = [out.usedDanger, out.usedSafe]
    out.blinkEnabled = bool(s.blinkEnabled, DEFAULTS.blinkEnabled)
    return out
  }

  window.AIUsageDeckPI = { sanitizeBands, DEFAULTS }

  if (typeof document === 'undefined') return
  const sdpi = window.SDPIComponents
  if (!sdpi || typeof sdpi.useSettings !== 'function') return

  const input = (name) => document.getElementById(name)

  function readInputs() {
    const out = {}
    for (const name of FIELDS) {
      const el = input(name)
      const text = el ? String(el.value).trim() : ''
      const n = text === '' ? null : Number(text)
      out[name] = n === null || !Number.isFinite(n) ? null : n
    }
    return out
  }

  function clear(el) {
    while (el.firstChild) el.removeChild(el.firstChild)
  }

  function row(box, label, bandAt, blinkAt) {
    const title = document.createElement('div')
    title.textContent = label
    box.appendChild(title)
    const strip = document.createElement('div')
    strip.className = 'row'
    for (let i = 0; i < 20; i++) {
      const v = i * 5 + 2.5
      const cell = document.createElement('div')
      cell.className = blinkAt(v) ? 'cell blink' : 'cell'
      cell.style.background = COLORS[bandAt(v)]
      cell.title = `${Math.round(v)}%`
      strip.appendChild(cell)
    }
    box.appendChild(strip)
  }

  function preview() {
    const box = input('bandPreview')
    if (!box) return
    const b = sanitizeBands(readInputs())
    clear(box)
    row(box, `Remaining: green >= ${b.remSafe}%, red < ${b.remDanger}%, blink <= ${b.remBlinkAt}%`,
      (r) => (r >= b.remSafe ? 'safe' : r >= b.remDanger ? 'warn' : 'danger'), (r) => r <= b.remBlinkAt)
    row(box, `Used: green <= ${b.usedSafe}%, red > ${b.usedDanger}%, blink >= ${b.usedBlinkAt}%`,
      (u) => (u <= b.usedSafe ? 'safe' : u <= b.usedDanger ? 'warn' : 'danger'), (u) => u >= b.usedBlinkAt)
  }

  const onRemote = (name) => (value) => {
    const el = input(name)
    if (el && document.activeElement !== el) el.value = value === null || value === undefined ? '' : String(value)
    preview()
  }

  const bound = {}
  for (const name of FIELDS) bound[name] = sdpi.useSettings(name, onRemote(name), 0, false)
  const saveSig = sdpi.useSettings('bandsSig', undefined, 0, true)[1]

  async function commit() {
    const values = readInputs()
    preview()
    try {
      for (const name of FIELDS) await bound[name][1](values[name])
      await saveSig(FIELDS.map((name) => (values[name] === null ? '' : String(values[name]))).join('/'))
    } catch {
      // the next change, blur or Apply tries again
    }
  }

  async function start() {
    for (const name of FIELDS) {
      const el = input(name)
      if (!el) continue
      el.placeholder = String(DEFAULTS[name])
      el.addEventListener('input', preview)
      el.addEventListener('change', commit)
      el.addEventListener('blur', commit)
    }
    const apply = input('applyBands')
    if (apply) apply.addEventListener('click', commit)
    preview()
    for (const name of FIELDS) {
      const el = input(name)
      if (!el) continue
      try {
        const value = await bound[name][0]() // resolves once Stream Deck delivered the settings
        if (document.activeElement !== el) el.value = value === null || value === undefined ? '' : String(value)
      } catch {
        // keep the field empty (defaults shown as placeholders)
      }
    }
    preview()
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => void start())
  else void start()
})()
