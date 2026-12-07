// Removes a stale V8 compile cache (bin/node-compile-cache) that the Stream Deck Node runtime leaves next to a
// linked development build, so `streamdeck pack` never ships machine-local cache files. Only that one folder
// under the given bin/ directory is touched; a locked cache is reported (tools/inspect-pack.mjs then refuses
// the package) instead of failing the build.
import fs from 'node:fs'
import path from 'node:path'

/** @returns {{removed: boolean, code?: string}} */
export function cleanCompileCache(binDir, fsx = fs) {
  const target = path.join(binDir, 'node-compile-cache')
  if (!fsx.existsSync(target)) return { removed: false }
  try {
    fsx.rmSync(target, { recursive: true, force: true })
    return { removed: true }
  } catch (e) {
    return { removed: false, code: e?.code ?? 'error' }
  }
}

/** Rollup plugin: clean before the bundle is written. */
export function compileCacheCleaner(binDir) {
  return {
    name: 'clean-node-compile-cache',
    buildStart() {
      const r = cleanCompileCache(binDir)
      if (r.code) this.warn(`could not remove ${binDir}/node-compile-cache (${r.code}); the package check will refuse it`)
    }
  }
}
