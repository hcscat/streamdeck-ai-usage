// Shared verification of vendored Property Inspector files against streamdeck/vendor.lock.json.
// Used by tools/vendor-sdpi.mjs (CLI, first step of `npm run build`/`watch`) and by the Rollup
// `vendorGate` plugin (streamdeck/vendor-gate.mjs, buildStart hook). Two gates on purpose:
// `.npmrc` sets ignore-scripts=true, which also skips npm pre-scripts such as `prebuild`.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

export const SDPI_ENTRY = 'ui/sdpi-components.js'

export const blobSha1 = (buf) => crypto.createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${buf.length}\0`), buf])).digest('hex')
export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex')

export function readPin(lockFile, entry = SDPI_ENTRY) {
  const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'))
  const pin = lock.files?.[entry]
  if (!pin) throw new Error(`no ${entry} entry in ${path.basename(lockFile)}`)
  return { lock, pin }
}

/** Problems of `buf` against the pin (empty when it matches). */
export function problemsOf(buf, pin) {
  const out = []
  if (buf.length !== pin.size) out.push(`size ${buf.length} != pinned ${pin.size}`)
  if (blobSha1(buf) !== pin.git_blob_sha1) out.push('git blob SHA-1 differs from the pin')
  if (pin.sha256 && sha256(buf) !== pin.sha256) out.push('SHA-256 differs from the recorded value')
  return out
}

/**
 * Checks the vendored copy inside the plugin folder.
 * @returns {string[]} problems; empty means the build may continue
 */
export function verifyVendored({ lockFile, pluginDir, entry = SDPI_ENTRY }) {
  const { pin } = readPin(lockFile, entry)
  const target = path.join(pluginDir, ...entry.split('/'))
  if (!fs.existsSync(target)) return [`${entry} is not vendored yet (Part B: fetch the pinned file, then vendor-sdpi.mjs --from)`]
  const p = problemsOf(fs.readFileSync(target), pin)
  if (!pin.sha256) p.push('SHA-256 not recorded yet (run vendor-sdpi.mjs --from <file> --record)')
  return p.map((x) => `${entry}: ${x}`)
}
