// Produces the patched ~/.claude/statusline-command.js text: two anchored insertions, nothing else.
//
// The mirror call is placed AFTER `await Promise.all([printed, orcaP]);`, i.e. after the screen line
// was flushed and the Orca hook (and ThinkLine, awaited before printing) finished, and BEFORE
// `process.exit(0)`. Only the two quota windows are passed to the mirror. The helper starts a
// timer before opening the installed source and imports only bounded, hash-verified bytes.
//
// Anchors, each required exactly once and in this order:
//   1. `(async () => {`                         -> helper block inserted on the line before
//   2. `let data = {};`                          (sanity: the parsed payload variable exists)
//   3. `await Promise.all([printed, orcaP]);`    -> call inserted on the line after
//
// CLI (never edits in place):  node patch.mjs <original.js> <output.js>
//   exit 0 patched, 2 usage / same path / output exists, 3 already patched (nothing written),
//   4 anchors missing, duplicated or out of order.
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { directoryVolume, isPinnedVolumePath, sameWindowsDeckDirectory, windowsSystemLocation } from '../../core/atomic-file.mjs'

export const PATCH_MARKER = 'AI Status Deck: fail-open local usage mirror'

const ANCHORS = [
  { name: 'function', re: /^\(async \(\) => \{\r?$/gm },
  { name: 'data', re: /^ *let data = \{\};\r?$/gm },
  { name: 'call', re: /^( *)await Promise\.all\(\[printed, orcaP\]\);\r?$/gm }
]
const MIRROR_NAME = 'ai-status-deck-usage-mirror.mjs'
const reviewDigest = createHash('sha256').update(fs.readFileSync(new URL(MIRROR_NAME, import.meta.url))).digest('hex')
const MIRROR_HELPERS = [isPinnedVolumePath, windowsSystemLocation, directoryVolume, sameWindowsDeckDirectory,
  mirrorEnv, defaultMirrorRoot, defaultMirrorRoots, trustedMirrorFolder, readDeckMirrorSource]
const RESERVED = ['mirrorUsageForDeck', ...MIRROR_HELPERS.map((fn) => fn.name), 'DECK_MIRROR_SHA256', 'DECK_MIRROR_BUDGET_MS']

function mirrorEnv(env, name) {
  const keys = Object.keys(env ?? {}).filter((key) => key.toLowerCase() === name.toLowerCase())
  return keys.length === 1 ? env[keys[0]] : undefined
}

function defaultMirrorRoot(base, leaf, system) {
  if (!system?.root || typeof base !== 'string' || base.length > 1024 || /[\x00-\x1f*?"<>|]/.test(base) || !/^[A-Za-z]:[\\/]/.test(base)) return null
  if (base[0].toUpperCase() !== system.letter) return null
  const parts = base.slice(3).split(/[\\/]+/).filter(Boolean)
  if (!parts.length || parts.some((part) => part === '.' || part === '..' || part.includes(':'))) return null
  return base.slice(0, 2) + '\\' + parts.join('\\') + '\\' + leaf
}

/**
 * Zero-config roots of the installed statusline: { claude: <USERPROFILE>\.claude, deck:
 * <LOCALAPPDATA>\AIStatusDeck } when AI_STATUS_DECK_LOCAL_ROOTS is unset or blank, else null (a set value
 * goes through the volume GUID rule, a broken one is fail-closed). Lexical only: both bases must be
 * drive paths on the Windows system drive (SystemDrive/SystemRoot/windir values that exist agree),
 * with a SystemRoot or windir, without `.`/`..` segments and not a drive root.
 */
export function defaultMirrorRoots(env) {
  const config = mirrorEnv(env, 'AI_STATUS_DECK_LOCAL_ROOTS')
  if (config !== undefined && (typeof config !== 'string' || config.trim() !== '')) return null
  const system = windowsSystemLocation(env)
  const claude = defaultMirrorRoot(mirrorEnv(env, 'USERPROFILE'), '.claude', system)
  const deck = defaultMirrorRoot(mirrorEnv(env, 'LOCALAPPDATA'), 'AIStatusDeck', system)
  return claude && deck ? { claude, deck } : null
}

async function trustedMirrorFolder(fsp, path, root, system) {
  const volume = path.parse(root).root
  const pinned = isPinnedVolumePath(root)
  if (!pinned) {
    if (!system?.root || root[0].toUpperCase() !== system.letter) return
    const dev = directoryVolume(await fsp.lstat(system.root))
    if (dev === null || directoryVolume(await fsp.lstat(volume)) !== dev) return
  }
  let dir = volume
  let stat
  for (const part of root.slice(volume.length).split(path.sep)) {
    dir = path.join(dir, part)
    stat = await fsp.lstat(dir, { bigint: true })
    if (!stat.isDirectory() || stat.isSymbolicLink()) return
  }
  if (!pinned && (await fsp.realpath(root)).toLowerCase() !== root.toLowerCase()) return
  return stat
}

async function readDeckMirrorSource(fsp, path, root, system) {
  if (!(await trustedMirrorFolder(fsp, path, root, system))) return
  const file = path.join(root, 'ai-status-deck-usage-mirror.mjs');
  const before = await fsp.lstat(file, { bigint: true });
  if (!before.isFile() || before.isSymbolicLink() || before.ino === 0n || before.size <= 0n || before.size > 262144n) return;
  const handle = await fsp.open(file, 'r');
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile() || opened.ino !== before.ino || opened.dev !== before.dev || opened.size !== before.size) return;
    const buf = Buffer.alloc(Number(opened.size));
    let offset = 0;
    while (offset < buf.length) {
      const { bytesRead } = await handle.read(buf, offset, buf.length - offset, offset);
      if (!bytesRead) return;
      offset += bytesRead;
    }
    if ((await handle.stat({ bigint: true })).size === opened.size) return buf;
  } finally {
    await handle.close();
  }
}

const BLOCK = [
  `// ${PATCH_MARKER}. Runs after the screen line and both forwards finished;`,
  '// Reads and verifies the installed mirror before executing it.',
  `const DECK_MIRROR_SHA256 = '${reviewDigest}';`,
  'const DECK_MIRROR_BUDGET_MS = 150;',
  ...MIRROR_HELPERS.flatMap((fn) => fn.toString().split(/\r?\n/)),
  'function mirrorUsageForDeck(data) {',
  '  const budget = new Promise((r) => setTimeout(r, DECK_MIRROR_BUDGET_MS));',
  '  const work = Promise.resolve().then(async () => {',
  '    const rate_limits = {};',
  "    for (const name of ['five_hour', 'seven_day']) {",
  '      const w = data?.rate_limits?.[name];',
  '      if (Number.isFinite(w?.used_percentage) && Number.isFinite(w?.resets_at)) rate_limits[name] = { used_percentage: w.used_percentage, resets_at: w.resets_at };',
  '    }',
  '    if (!Object.keys(rate_limits).length) return;',
  '    const system = windowsSystemLocation(process.env);',
  '    let roots = defaultMirrorRoots(process.env);',
  '    if (!roots) {',
  '      const config = process.env.AI_STATUS_DECK_LOCAL_ROOTS;',
  '      if (!config || config.length > 8192) return;',
  '      roots = JSON.parse(config);',
  '      if (roots?.schema !== 1 || !isPinnedVolumePath(roots.claude) || !isPinnedVolumePath(roots.deck)) return;',
  '      if (process.env.LOCALAPPDATA !== undefined) {',
  "        const expected = defaultMirrorRoot(process.env.LOCALAPPDATA, 'AIStatusDeck', system);",
  '        if (!expected || roots.deck.slice(path.parse(roots.deck).root.length).toLowerCase() !== expected.slice(3).toLowerCase()) return;',
  '        const left = await trustedMirrorFolder(fs.promises, path, expected, system);',
  '        const right = await trustedMirrorFolder(fs.promises, path, roots.deck, system);',
  '        if (!left || !right || !sameWindowsDeckDirectory(expected, await fs.promises.realpath(roots.deck), left, right)) return;',
  '      }',
  '    }',
  '    const src = await readDeckMirrorSource(fs.promises, path, roots.claude, system);',
  "    if (!src || require('node:crypto').createHash('sha256').update(src).digest('hex') !== DECK_MIRROR_SHA256) return;",
  "    const m = await import('data:text/javascript;base64,' + src.toString('base64'));",
  '    await m.mirror({ rate_limits }, { dir: roots.deck, budgetMs: DECK_MIRROR_BUDGET_MS });',
  '  }).catch(() => {});',
  '  return Promise.race([work, budget]);',
  '}'
]
const CALL = 'await mirrorUsageForDeck(data); // AI Status Deck'

/** Lines added to the original file (block + call). */
export const INSERTED_LINES = BLOCK.length + 1

class AnchorError extends Error {}

function findOnce(src, { name, re }) {
  const hits = [...src.matchAll(re)]
  if (hits.length === 0) throw new AnchorError(`statusline-command.js anchor not found (${name}): refusing to patch`)
  if (hits.length > 1) throw new AnchorError(`statusline-command.js anchor "${name}" must appear exactly once (found ${hits.length})`)
  return hits[0]
}

export function patchStatusline(src) {
  if (src.includes(PATCH_MARKER)) return { patched: src, changed: false }
  for (const name of RESERVED) {
    if (new RegExp(`\\b${name}\\b`).test(src)) throw new AnchorError(`statusline-command.js already defines ${name}: refusing to patch`)
  }
  const [fn, data, call] = ANCHORS.map((a) => findOnce(src, a))
  if (!(fn.index < data.index && data.index < call.index)) throw new AnchorError('statusline-command.js anchors are out of order: refusing to patch')
  const eol = src.includes('\r\n') ? '\r\n' : '\n'
  // Insert the call first (it lies after the function anchor), then the helper block.
  const callLineEnd = src.indexOf('\n', call.index)
  const callInsertAt = callLineEnd === -1 ? src.length : callLineEnd + 1
  const callText = `${callLineEnd === -1 ? eol : ''}${call[1]}${CALL}${eol}`
  let out = src.slice(0, callInsertAt) + callText + src.slice(callInsertAt)
  out = out.slice(0, fn.index) + BLOCK.join(eol) + eol + out.slice(fn.index)
  return { patched: out, changed: true }
}

/** Real path of `p`, or of its existing parent joined with the rest. */
function realOrIntended(p) {
  const abs = path.resolve(p)
  try {
    return fs.realpathSync.native(abs)
  } catch {
    try {
      return path.join(fs.realpathSync.native(path.dirname(abs)), path.basename(abs))
    } catch {
      return abs
    }
  }
}
const samePath = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b)

function cli(argv) {
  const [input, output] = argv
  if (!input || !output) {
    console.error('usage: node patch.mjs <original.js> <output.js>')
    return 2
  }
  if (samePath(realOrIntended(input), realOrIntended(output))) {
    console.error('refusing: output is the same file as input')
    return 2
  }
  if (fs.existsSync(output)) {
    console.error('refusing: output already exists')
    return 2
  }
  let result
  try {
    result = patchStatusline(fs.readFileSync(input, 'utf8'))
  } catch (e) {
    console.error(e instanceof AnchorError ? e.message : `cannot read input: ${e.code ?? e.message}`)
    return e instanceof AnchorError ? 4 : 2
  }
  if (!result.changed) {
    console.error('already patched: nothing written')
    return 3
  }
  fs.writeFileSync(output, result.patched, { flag: 'wx' })
  console.log(`patched (+${INSERTED_LINES} lines) -> ${path.basename(output)}`)
  return 0
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  process.exitCode = cli(process.argv.slice(2))
}
