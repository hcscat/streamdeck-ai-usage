// Keeps bridge/src/atomic-file.mjs a byte-identical copy of core/atomic-file.mjs (the single source).
// The Orca bridge is loaded from its own folder, so it cannot import ../core at runtime.
//
//   node tools/sync-bridge-copy.mjs           copy core -> bridge (only when they differ)
//   node tools/sync-bridge-copy.mjs --check   exit 1 when the copy drifted (used by TC-S08)
//   --core <file> --bridge <file>             other files (tests)
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const opt = (name, fallback) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? path.resolve(args[i + 1]) : fallback
}
const core = opt('--core', path.join(root, 'core', 'atomic-file.mjs'))
const bridge = opt('--bridge', path.join(root, 'bridge', 'src', 'atomic-file.mjs'))
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex')

const src = fs.readFileSync(core)
const cur = fs.existsSync(bridge) ? fs.readFileSync(bridge) : null
const same = cur !== null && sha(src) === sha(cur)

if (args.includes('--check')) {
  console.log(same ? `in sync sha256=${sha(src)}` : `DRIFT core=${sha(src)} bridge=${cur ? sha(cur) : 'missing'}`)
  process.exit(same ? 0 : 1)
}
if (!same) {
  const tmp = `${bridge}.${process.pid}.tmp`
  fs.writeFileSync(tmp, src, { flag: 'wx' })
  fs.renameSync(tmp, bridge)
}
console.log(`${same ? 'unchanged' : 'copied'} sha256=${sha(src)}`)
