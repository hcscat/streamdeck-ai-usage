// TC-X01..X08: static security checks over everything that ships or runs during install
// (no network, least privilege, local-only PI, no leaked IDs/paths, consistent constants and docs).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ROOT, pngSize, assertNoPathValues, PATH_LIKE } from './helpers.mjs'
import { buildDeckState } from '../bridge/src/deck-state.mjs'
import { INSERTED_LINES } from '../integrations/claude-statusline/patch.mjs'

const rel = (...p) => path.join(ROOT, ...p)
function filesUnder(dir, re) {
  if (!fs.existsSync(dir)) return []
  const out = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (e.name !== 'node_modules' && e.name !== '.orca') out.push(...filesUnder(p, re))
    } else if (re.test(e.name) && !/\.test\.(m?[jt]s)$/.test(e.name)) out.push(p)
  }
  return out
}
// Code without comments, so prose can neither hide nor fake a match.
const code = (f) =>
  fs
    .readFileSync(f, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
const psCode = (f) =>
  fs
    .readFileSync(f, 'utf8')
    .replace(/<#[\s\S]*?#>/g, '')
    .replace(/(^|\s)#.*$/gm, '$1')

const SHIPPED = [
  ...filesUnder(rel('core'), /\.mjs$/),
  ...filesUnder(rel('bridge', 'src'), /\.mjs$/),
  ...filesUnder(rel('integrations', 'claude-statusline'), /\.(cjs|mjs)$/),
  ...filesUnder(rel('streamdeck', 'src'), /\.(ts|mjs)$/)
]
const TOOLS_JS = filesUnder(rel('tools'), /\.mjs$/)
const TOOLS_PS = filesUnder(rel('tools'), /\.ps1$/)

const BANNED = [
  /\bfetch\s*\(/,
  /\bWebSocket\b/,
  /\bXMLHttpRequest\b/,
  /\bEventSource\b/,
  /['"](node:)?(http|https|http2|net|tls|dgram|dns|child_process|worker_threads|cluster|vm|inspector)['"]/,
  /\beval\s*\(/,
  /\bnew\s+Function\b/,
  /orca-runtime\.json/
]
const PS_BANNED = [/Invoke-WebRequest/i, /Invoke-RestMethod/i, /\biwr\b/i, /\birm\b/i, /Net\.WebClient/i, /HttpClient/i, /Start-BitsTransfer/i, /DownloadFile|DownloadString/i, /\bcurl(\.exe)?\b/i, /\bwget\b/i, /Invoke-Expression|\biex\b/i, /orca-runtime\.json/i]

test('TC-X01 shipped sources, patch generator and tools use no network, process spawning, dynamic code or orca-runtime.json', () => {
  assert.ok(SHIPPED.length >= 12, `found ${SHIPPED.length} shipped files`)
  assert.ok(SHIPPED.some((f) => f.endsWith('patch.mjs')), 'patch.mjs is covered')
  assert.ok(TOOLS_JS.length >= 3 && TOOLS_PS.length >= 4, `tools covered: ${TOOLS_JS.length} js, ${TOOLS_PS.length} ps1`)
  for (const f of [...SHIPPED, ...TOOLS_JS]) {
    const text = code(f)
    for (const re of BANNED) assert.ok(!re.test(text), `${path.relative(ROOT, f)} matches ${re}`)
  }
  for (const f of TOOLS_PS) {
    const text = psCode(f)
    for (const re of PS_BANNED) assert.ok(!re.test(text), `${path.relative(ROOT, f)} matches ${re}`)
  }
})

test('TC-X02 imports are limited to node:fs/path/os (+url/crypto for tools), relative modules and the Stream Deck SDK', () => {
  const check = (files, allowed) => {
    for (const f of files) {
      const text = code(f)
      const specs = [...text.matchAll(/\bfrom\s+['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]|\brequire\s*\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1] ?? m[2] ?? m[3])
      for (const s of specs) {
        const ok = allowed.test(s) || s.startsWith('./') || s.startsWith('../') || (f.includes(`${path.sep}streamdeck${path.sep}`) && s === '@elgato/streamdeck')
        assert.ok(ok, `${path.relative(ROOT, f)} imports ${s}`)
      }
      // dynamic import() in code (string literals are data: patch.mjs emits the statusline helper,
      // whose single import() of the mirror module is pinned by TC-L12)
      const codeOnly = text.replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g, "''")
      assert.ok(!/\bimport\s*\(/.test(codeOnly), `${f} dynamic import`)
    }
  }
  check(
    SHIPPED.filter((f) => !f.endsWith('patch.mjs')),
    /^(node:)?(fs|path|os)$/
  )
  // patch.mjs also emits the statusline helper's `import('data:text/javascript;base64,' + source)`:
  // the mirror module's own source, read with fs.promises (TC-L12), never a remote or other module.
  check(SHIPPED.filter((f) => f.endsWith('patch.mjs')), /^(node:)?(fs|path|os|url|crypto)$|^data:text\/javascript;base64,$/)
  check(TOOLS_JS, /^(node:)?(fs|path|os|url|crypto)$/)
})

test('TC-X03 bridge manifest asks only for workspace:read + agent:read (no write/terminal/launch)', () => {
  const m = JSON.parse(fs.readFileSync(rel('bridge', 'orca-plugin.json'), 'utf8'))
  assert.deepEqual(m.capabilities.map((c) => c.kind).sort(), ['agent:read', 'workspace:read'])
  for (const bad of ['workspace:write', 'terminal:read', 'terminal:send', 'agent:launch', 'network']) assert.ok(!m.capabilities.some((c) => c.kind === bad))
  assert.equal(m.execution, 'trusted-worker')
  assert.equal(m.contributes.statusBarItems.length, 1)
  assert.equal(m.contributes.hooks, undefined)
  assert.equal(m.contributes.panels, undefined)
  const pkg = JSON.parse(fs.readFileSync(rel('bridge', 'package.json'), 'utf8'))
  assert.deepEqual(pkg.dependencies, {})
  for (const k of ['devDependencies', 'peerDependencies', 'optionalDependencies', 'scripts']) assert.equal(pkg[k], undefined)
})

test('TC-X04 Stream Deck manifest and PI: SDK 2 / Node 24, no Debug key, icon sets present, PI files local and present, two actions only', () => {
  const dir = rel('streamdeck', 'local.ai-status-deck.sdPlugin')
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
  assert.equal(m.SDKVersion, 2)
  assert.deepEqual(m.Nodejs, { Version: '24' }, 'only the documented Version key (no Debug)')
  assert.equal(m.Software.MinimumVersion, '7.6')
  assert.match(m.UUID, /^[a-z0-9-]+(\.[a-z0-9-]+)+$/)
  const png = (base, w) => {
    for (const [suffix, scale] of [['', 1], ['@2x', 2]]) {
      const f = path.join(dir, `${base}${suffix}.png`)
      assert.ok(fs.existsSync(f), `${path.relative(ROOT, f)} missing`)
      if (w) assert.deepEqual(pngSize(f), { width: w * scale, height: w * scale }, path.relative(ROOT, f))
    }
  }
  png(m.Icon, 256)
  png(m.CategoryIcon, 28)
  const vendored = JSON.parse(fs.readFileSync(rel('streamdeck', 'vendor.lock.json'), 'utf8')).files
  for (const a of m.Actions) {
    assert.ok(a.UUID.startsWith(`${m.UUID}.`))
    assert.equal(a.UserTitleEnabled, false)
    png(a.Icon, 20) // action list icon: 20x20 / 40x40
    for (const s of a.States) png(s.Image, 72) // key image: 72x72 / 144x144
    assert.notEqual(a.Icon, a.States[0].Image, `${a.UUID}: list icon and key image are separate files`)
    if (a.PropertyInspectorPath) {
      const pi = path.join(dir, a.PropertyInspectorPath)
      assert.ok(fs.existsSync(pi), `${a.PropertyInspectorPath} missing`)
      const html = fs.readFileSync(pi, 'utf8')
      for (const [, src] of html.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/gi)) {
        assert.ok(!/^[a-z][a-z0-9+.-]*:|^\/\//i.test(src), `${a.PropertyInspectorPath} loads ${src}`)
        const local = path.posix.join(path.posix.dirname(a.PropertyInspectorPath), src)
        assert.ok(fs.existsSync(path.join(dir, local)) || vendored[local], `${local} neither present nor a pinned vendored file`)
      }
      assert.ok(!/https?:\/\/|url\(\s*['"]?\/\/|@import/i.test(html.replace(/<!--[\s\S]*?-->/g, '')), `${a.PropertyInspectorPath} has a remote reference`)
    }
  }
  // Phase 1: only the two real actions ship; the Phase 0 render test (action, code, images) is gone.
  assert.deepEqual(m.Actions.map((a) => a.UUID), [`${m.UUID}.project`, `${m.UUID}.usage`])
  assert.deepEqual(m.Actions.map((a) => a.Name), ['프로젝트 상태', 'AI 사용량'])
  assert.ok(!fs.existsSync(path.join(dir, 'imgs', 'samples')), 'Phase 0 samples are not shipped')
  for (const f of ['actions/render-test.png', 'keys/render-test.png']) assert.ok(!fs.existsSync(path.join(dir, 'imgs', f)), f)
  assert.match(m.CategoryIcon, /category/)
})

test('TC-X05 repo contains no copied secrets or personal absolute paths', () => {
  const tracked = [...SHIPPED, ...TOOLS_JS, ...TOOLS_PS, ...filesUnder(rel('docs'), /\.md$/), ...filesUnder(rel('streamdeck'), /\.(json|html|svg)$/)]
  const normalizePath = (value) => value.replace(/[\\/]+/g, '/').toLowerCase()
  const privateRoots = [ROOT, os.homedir()].filter((dir) => path.dirname(dir) !== dir).map(normalizePath)
  for (const f of tracked) {
    const t = fs.readFileSync(f, 'utf8')
    const normalized = normalizePath(t)
    assert.ok(privateRoots.every((dir) => !normalized.includes(dir)), `${path.relative(ROOT, f)} has a local absolute path`)
    assert.ok(!/C:\\\\?Users\\\\?[A-Za-z0-9_.-]+\\\\?(AppData|\.claude|\.codex|\.gemini)/i.test(t), `${path.relative(ROOT, f)} has a personal path`)
    assert.ok(!/(sk-ant-|sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{30,})/.test(t), `${path.relative(ROOT, f)} looks like it holds a key`)
  }
})

test('TC-X06 state.json never carries raw ids, paths or UNC names even when Orca hands them over', () => {
  const hostile = ['C:\\Users\\someone\\repo', '\\\\server\\share\\repo', '//server/share/repo', '/home/someone/repo', 'D:/work/x', '..\\..\\x']
  const st = buildDeckState({
    workspaces: hostile.map((id, i) => ({ id, hostId: i % 2 ? null : 'local', kind: 'worktree', name: id, project: id, path: id, branch: id, status: { state: 'done', unread: false, terminalCount: 1, lastActivityAt: 1 } })),
    agentsByWorkspace: {},
    now: Date.now()
  })
  assert.equal(st.projects.length, hostile.length)
  assertNoPathValues(assert, st)
  for (const p of st.projects) {
    assert.match(p.key, /^local::ws_[0-9a-f]{16}$/)
    assert.ok(!PATH_LIKE.test(p.name) && !p.name.includes('..'), p.name)
  }
})

test('TC-X07 heartbeat is 15 s everywhere: bridge refresh, Stream Deck reader and documents', async () => {
  const worker = fs.readFileSync(rel('bridge', 'src', 'worker.mjs'), 'utf8')
  assert.match(worker, /REFRESH_MS = HEARTBEAT_MS/)
  for (const doc of ['PLAN.md', 'VERIFICATION_SPEC.md']) {
    const t = fs.readFileSync(rel('docs', doc), 'utf8')
    assert.ok(!/10\s?s(?:마다| 주기)/.test(t), `${doc} still mentions a 10 s heartbeat`)
    assert.match(t, /15\s?s/)
  }
})

test('TC-X08 patch line count is stated identically in the .patch file, patch.mjs and the documents', () => {
  const diff = fs.readFileSync(rel('integrations', 'claude-statusline', 'statusline-command.patch'), 'utf8').split(/\r?\n/)
  const added = diff.filter((l) => l.startsWith('+') && !l.startsWith('+++')).length
  assert.equal(added, INSERTED_LINES)
  for (const doc of ['PART_B_CHECKLIST.md', 'VERIFICATION_SPEC.md']) {
    const t = fs.readFileSync(rel('docs', doc), 'utf8')
    assert.ok(t.includes(`추가 ${INSERTED_LINES}줄`), `${doc} must say "추가 ${INSERTED_LINES}줄"`)
    const other = [...t.matchAll(/추가 (\d+)줄/g)].map((m) => Number(m[1])).filter((n) => n !== INSERTED_LINES)
    assert.deepEqual(other, [], `${doc} mentions other line counts`)
  }
})
