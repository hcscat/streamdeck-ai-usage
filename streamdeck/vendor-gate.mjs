// Rollup plugin: refuses to build unless the vendored Property Inspector files match
// vendor.lock.json (size, git blob SHA-1, recorded SHA-256). Second gate next to the
// `node ../tools/vendor-sdpi.mjs --check && rollup ...` prefix of the npm scripts, because
// ignore-scripts=true (.npmrc) also skips npm pre-scripts.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { verifyVendored } from '../tools/vendor-lib.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

/** @param {{lockFile?: string, pluginDir?: string}} [opts] */
export function vendorGate(opts = {}) {
  const lockFile = opts.lockFile ?? path.join(here, 'vendor.lock.json')
  const pluginDir = opts.pluginDir ?? path.join(here, 'local.ai-status-deck.sdPlugin')
  return {
    name: 'ai-status-deck-vendor-gate',
    buildStart() {
      const problems = verifyVendored({ lockFile, pluginDir })
      if (problems.length) this.error(`vendored PI files do not match vendor.lock.json:\n${problems.join('\n')}`)
    }
  }
}
