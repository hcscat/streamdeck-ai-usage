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
import { isPinnedVolumePath } from '../../core/atomic-file.mjs'

export const PATCH_MARKER = 'AI Status Deck: fail-open local usage mirror'

const ANCHORS = [
  { name: 'function', re: /^\(async \(\) => \{\r?$/gm },
  { name: 'data', re: /^ *let data = \{\};\r?$/gm },
  { name: 'call', re: /^( *)await Promise\.all\(\[printed, orcaP\]\);\r?$/gm }
]
const MIRROR_NAME = 'ai-status-deck-usage-mirror.mjs'
const reviewDigest = createHash('sha256').update(fs.readFileSync(new URL(MIRROR_NAME, import.meta.url))).digest('hex')
const RESERVED = ['mirrorUsageForDeck', 'isPinnedVolumePath', 'readDeckMirrorSource', 'DECK_MIRROR_SHA256', 'DECK_MIRROR_BUDGET_MS']

// This function is included verbatim in the installed statusline. It uses only its arguments and
// the approved-volume predicate, which is included with it.
async function readDeckMirrorSource(fsp, path, root) {
  const volume = path.parse(root).root;
  let dir = volume;
  for (const part of root.slice(volume.length).split(path.sep)) {
    dir = path.join(dir, part);
    const stat = await fsp.lstat(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return;
  }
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
  ...isPinnedVolumePath.toString().split(/\r?\n/),
  ...readDeckMirrorSource.toString().split(/\r?\n/),
  'function mirrorUsageForDeck(data) {',
  '  const budget = new Promise((r) => setTimeout(r, DECK_MIRROR_BUDGET_MS));',
  '  const work = Promise.resolve().then(async () => {',
  '    const rate_limits = {};',
  "    for (const name of ['five_hour', 'seven_day']) {",
  '      const w = data?.rate_limits?.[name];',
  '      if (Number.isFinite(w?.used_percentage) && Number.isFinite(w?.resets_at)) rate_limits[name] = { used_percentage: w.used_percentage, resets_at: w.resets_at };',
  '    }',
  '    if (!Object.keys(rate_limits).length) return;',
  '    const config = process.env.AI_STATUS_DECK_LOCAL_ROOTS;',
  '    if (!config || config.length > 8192) return;',
  '    const roots = JSON.parse(config);',
  '    if (roots?.schema !== 1 || !isPinnedVolumePath(roots.claude) || !isPinnedVolumePath(roots.deck)) return;',
  '    const src = await readDeckMirrorSource(fs.promises, path, roots.claude);',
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
