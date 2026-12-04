// Vendors sdpi-components v4 into the Property Inspector folder and guards it at build time.
// This script never downloads anything: the file is fetched once in an approved Part B step from the
// commit-pinned URL in streamdeck/vendor.lock.json, then handed over with --from.
//
// Integrity: the lock pins the git blob SHA-1 and size of dist/sdpi-components.js at tag v4.0.1
// (commit-pinned raw URL). A git blob id is SHA-1("blob <size>\0" + bytes), so the downloaded file
// can be checked without trusting the transport. --record then pins its SHA-256 as well.
//
//   node tools/vendor-sdpi.mjs --from <downloaded.js> [--record]   verify + copy into ui/
//   node tools/vendor-sdpi.mjs --check                              verify ui/ copy (first step of build/watch)
//   --lock <file> --plugin <sdPlugin dir>                           other locations (tests)
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { SDPI_ENTRY, readPin, problemsOf, verifyVendored, sha256 } from './vendor-lib.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const opt = (name, fallback) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? path.resolve(args[i + 1]) : fallback
}
const lockFile = opt('--lock', path.join(root, 'streamdeck', 'vendor.lock.json'))
const pluginDir = opt('--plugin', path.join(root, 'streamdeck', 'local.ai-status-deck.sdPlugin'))
const from = opt('--from', null)

let lock
let pin
try {
  ;({ lock, pin } = readPin(lockFile))
} catch (e) {
  console.error(e.message)
  process.exit(1)
}

if (args.includes('--check')) {
  const p = verifyVendored({ lockFile, pluginDir })
  if (p.length) {
    console.error(p.join('\n'))
    process.exit(1)
  }
  console.log(`${SDPI_ENTRY} ok (v${pin.version}, sha256 ${pin.sha256})`)
  process.exit(0)
}

if (!from) {
  console.error('usage: vendor-sdpi.mjs --from <downloaded file> [--record] | --check')
  process.exit(2)
}
const buf = fs.readFileSync(from)
const p = problemsOf(buf, pin)
if (p.length) {
  console.error(`refused: ${p.join('; ')}`)
  process.exit(1)
}
const target = path.join(pluginDir, ...SDPI_ENTRY.split('/'))
fs.mkdirSync(path.dirname(target), { recursive: true })
const tmp = `${target}.${process.pid}.tmp`
fs.writeFileSync(tmp, buf, { flag: 'wx' })
fs.renameSync(tmp, target)
if (args.includes('--record') && !pin.sha256) {
  pin.sha256 = sha256(buf)
  fs.writeFileSync(lockFile, `${JSON.stringify(lock, null, 2)}\n`)
}
console.log(`vendored ${SDPI_ENTRY} v${pin.version} sha256 ${sha256(buf)}`)
