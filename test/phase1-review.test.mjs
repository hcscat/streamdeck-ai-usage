// Codex review fixes for Phase 1 (docs/specs/phase1/VERIFICATION.md, last table):
// TC-X11 vendored PI file survives core.autocrlf=true, TC-X12/X13 PHASE1_SETUP.md PowerShell parses and stops
// on failures, TC-I09 single settings writer (PI), TC-I10..I12 inspector channel, TC-R11 rounding boundaries.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { tempDir, rmrf, ROOT, MIN, HOUR } from './helpers.mjs'
import { renderUsageKey, usageLines } from '../core/render.mjs'
import { normalizeWindow } from '../core/usage.mjs'
import { projectView, projectLabel, sanitizeProjectSettings, PROJECT_SOURCE_EVENT } from '../core/project-settings.mjs'
import { createInspectorChannel } from '../core/project-inspector.mjs'

const win = process.platform === 'win32'
const PLUGIN = path.join(ROOT, 'streamdeck', 'local.ai-status-deck.sdPlugin')
const SETUP = path.join(ROOT, 'docs', 'PHASE1_SETUP.md')

// ---------- X11: CRLF-safe vendored file ----------

function autocrlfCheckout(withAttributes) {
  const dir = tempDir('crlf-')
  try {
    const ui = path.join(dir, 'streamdeck', 'local.ai-status-deck.sdPlugin', 'ui')
    fs.mkdirSync(ui, { recursive: true })
    fs.copyFileSync(path.join(PLUGIN, 'ui', 'sdpi-components.js'), path.join(ui, 'sdpi-components.js'))
    if (withAttributes) fs.copyFileSync(path.join(PLUGIN, 'ui', '.gitattributes'), path.join(ui, '.gitattributes'))
    fs.copyFileSync(path.join(ROOT, 'streamdeck', 'vendor.lock.json'), path.join(dir, 'streamdeck', 'vendor.lock.json'))
    const git = (...args) => {
      const r = spawnSync('git', ['-c', 'core.autocrlf=true', '-c', 'core.safecrlf=false', ...args], { cwd: dir, encoding: 'utf8', windowsHide: true })
      assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`)
      return r.stdout
    }
    git('init', '-q')
    git('add', '-A')
    // fresh checkout from the index, as a clone on a core.autocrlf=true machine would do (no commit needed)
    fs.rmSync(path.join(ui, 'sdpi-components.js'))
    git('checkout-index', '-f', '--all')
    const size = fs.statSync(path.join(ui, 'sdpi-components.js')).size
    const check = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'vendor-sdpi.mjs'), '--check', '--lock', path.join(dir, 'streamdeck', 'vendor.lock.json'), '--plugin', path.join(dir, 'streamdeck', 'local.ai-status-deck.sdPlugin')], { encoding: 'utf8', windowsHide: true })
    return { size, status: check.status, out: check.stdout + check.stderr }
  } finally {
    rmrf(dir)
  }
}

test('TC-X11 sdpi-components.js keeps its exact bytes on a core.autocrlf=true checkout (ui/.gitattributes -text)', () => {
  const attrs = path.join(PLUGIN, 'ui', '.gitattributes')
  assert.ok(fs.existsSync(attrs), 'ui/.gitattributes present')
  assert.match(fs.readFileSync(attrs, 'utf8'), /^sdpi-components\.js\s+-text\s*$/m)
  assert.ok(!fs.existsSync(path.join(ROOT, '.gitattributes')), 'no new file at the repository root')
  const pinned = JSON.parse(fs.readFileSync(path.join(ROOT, 'streamdeck', 'vendor.lock.json'), 'utf8')).files['ui/sdpi-components.js'].size
  const kept = autocrlfCheckout(true)
  assert.equal(kept.size, pinned)
  assert.equal(kept.status, 0, kept.out)
  const control = autocrlfCheckout(false)
  assert.notEqual(control.size, pinned, 'without the rule the checkout changes the bytes')
  assert.notEqual(control.status, 0, 'and the build gate refuses it')
})

// ---------- X12/X13: PHASE1_SETUP.md PowerShell ----------

function powershellBlocks() {
  const md = fs.readFileSync(SETUP, 'utf8').replace(/\r\n/g, '\n')
  return [...md.matchAll(/^([ \t]*)```powershell\n([\s\S]*?)^\1```/gm)].map((m) =>
    m[2]
      .split('\n')
      .map((l) => (l.startsWith(m[1]) ? l.slice(m[1].length) : l))
      .join('\n')
  )
}

test('TC-X12 every PowerShell block in PHASE1_SETUP.md parses without errors (Parser.ParseInput)', { skip: !win }, () => {
  const blocks = powershellBlocks()
  assert.ok(blocks.length >= 6, `found ${blocks.length} blocks`)
  const dir = tempDir('ps-parse-')
  try {
    const input = path.join(dir, 'blocks.json')
    fs.writeFileSync(input, JSON.stringify(blocks))
    const script = `$b = [IO.File]::ReadAllText('${input.replace(/'/g, "''")}') | ConvertFrom-Json; $out = @(); $i = 0; foreach ($s in $b) { $t = $null; $e = $null; [void][System.Management.Automation.Language.Parser]::ParseInput([string]$s, [ref]$t, [ref]$e); foreach ($x in $e) { $out += ('block ' + $i + ' line ' + $x.Extent.StartLineNumber + ': ' + $x.ErrorId) }; $i++ }; 'ERRORS ' + $out.Count; $out`
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /^ERRORS 0\s*$/m, r.stdout)
  } finally {
    rmrf(dir)
  }
})

test('TC-X20 the setup location guard accepts a bridge-only distribution and requires its manifest', { skip: !win }, () => {
  const dir = tempDir('setup-location-')
  try {
    const run = () => spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', powershellBlocks()[0]], {
      cwd: dir, encoding: 'utf8', windowsHide: true
    }).status
    fs.mkdirSync(path.join(dir, 'bridge'))
    fs.copyFileSync(path.join(ROOT, 'bridge', 'orca-plugin.json'), path.join(dir, 'bridge', 'orca-plugin.json'))
    assert.equal(run(), 0, 'no docs directory is needed when the bridge manifest is present')
    fs.rmSync(path.join(dir, 'bridge', 'orca-plugin.json'))
    fs.mkdirSync(path.join(dir, 'docs'))
    fs.copyFileSync(SETUP, path.join(dir, 'docs', 'PHASE1_SETUP.md'))
    assert.equal(run(), 1, 'the installation document does not replace the manifest')
  } finally {
    rmrf(dir)
  }
})

test('TC-R12 the 63% Claude PNG and SVG samples use the same green background', { skip: !win }, () => {
  const sample = path.join(ROOT, 'streamdeck', 'samples', 'usage-claude-5h')
  const svg = fs.readFileSync(sample + '.svg', 'utf8')
  assert.match(svg, /<rect[^>]*fill="#1B7A43"/)
  const script = [
    'Add-Type -AssemblyName System.Drawing',
    '$bmp = [System.Drawing.Bitmap]::new($env:AI_STATUS_DECK_TEST_PNG)',
    'try { $bmp.GetPixel(10, 72).ToArgb().ToString("X8") } finally { $bmp.Dispose() }'
  ].join('\n')
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, AI_STATUS_DECK_TEST_PNG: sample + '.png' }, encoding: 'utf8', windowsHide: true
  })
  assert.equal(r.status, 0)
  assert.equal(r.stdout.trim(), 'FF1B7A43')
})

test('TC-X13 every external command in PHASE1_SETUP.md checks $LASTEXITCODE; rollback never overwrites the work tree', () => {
  const md = fs.readFileSync(SETUP, 'utf8')
  let commands = 0
  for (const block of powershellBlocks()) {
    for (const raw of block.split('\n')) {
      const line = raw.trim()
      if (!/^(\$\w+\s*=\s*)?(&|orca\s|npm\s|streamdeck\s)/.test(line)) continue
      commands++
      const guard = line.startsWith('streamdeck link $prevPlugin;') ? /\$LASTEXITCODE -ne 0\) \{$/ : /\$LASTEXITCODE -ne \d+\) \{ (Pop-Location; )?throw/
      assert.match(line, guard, `no exit-code guard: ${line}`)
      if (/orca plugin install\b/.test(line) && !/--approve/.test(line)) assert.match(line, /\$LASTEXITCODE -ne 3\)/, 'approval preview expects exit 3')
    }
  }
  assert.ok(commands >= 12, `checked ${commands} commands`)
  assert.ok(!/git checkout/.test(md), 'no work-tree overwrite in rollback')
  assert.match(md, /streamdeck link /, 'rollback links the backed-up plugin folder')
  assert.match(md, /새 PowerShell|다시 로그인|재부팅/, 'apps must start from a parent that has the new environment')
  assert.ok(!/<[^>\n]*>/.test(powershellBlocks().join('\n').replace(/'[^'\n]*'/g, "''")), 'no unquoted <placeholder>')
})

// X14 (changed for zero-config): same assertions; the rollback moved from step 3 to advanced option C and
// the name-persistence note from step 4 to step 2.
const section = (md, start) => {
  const from = md.indexOf(start)
  assert.ok(from >= 0, `section ${start}`)
  const next = md.slice(from + start.length).search(/^## /m)
  return next < 0 ? md.slice(from) : md.slice(from, from + start.length + next)
}

test('TC-X14 rollback target is the previously verified build (commit 26a82da), checked before the link switches', () => {
  const md = fs.readFileSync(SETUP, 'utf8')
  const step3 = section(md, '## 고급 C. ')
  assert.match(step3, /26a82da/)
  assert.ok(step3.includes('git -C $repo archive'))
  assert.ok(!step3.includes('-LiteralPath "$repo\\streamdeck\\local.ai-status-deck.sdPlugin" -Destination'), 'never backs up the current (already Phase 1) folder')
  const verify = step3.indexOf('streamdeck validate $prevPlugin')
  const link = step3.indexOf('streamdeck link $prevPlugin')
  assert.ok(verify > 0 && link > verify, 'backup verified before linking it')
  const recovery = step3.slice(link)
  assert.match(recovery, /streamdeck link \$phase1Plugin[\s\S]+streamdeck restart local\.ai-status-deck[\s\S]+throw/, 'failed Phase 0 link restores and restarts the Phase 1 plugin')
  assert.match(step3, /render-test/, 'identifies the Phase 0 build by its test action')
  const step2 = section(md, '## 2. ')
  assert.match(step2, /메모리에서만/, 'states how long the latest name persists')
})

// ---------- I09: one settings writer ----------

const key = 'local::ws_00000000000000aa'
const proj = (name) => ({ key, name })

test('TC-I09 the PI is the only settings writer: renames update an in-memory view, stored settings stay as written', () => {
  const stored = Object.freeze(sanitizeProjectSettings({ projectKey: key, projectName: 'old' }))
  const view = projectView(stored, proj('new'))
  assert.equal(view.projectName, 'new')
  assert.equal(stored.projectName, 'old', 'stored settings not mutated')
  assert.equal(projectLabel(view, proj('new')), 'new')
  // PI writes a stale snapshot after the rename (cross order): the view still follows the live name
  const late = sanitizeProjectSettings({ projectKey: key, projectName: 'old', alias: '' })
  assert.equal(projectView(late, proj('new')).projectName, 'new')
  // project gone: last in-memory name only while the plugin runs, the stored snapshot otherwise
  assert.equal(projectLabel(projectView(stored, null), null), 'old')
  assert.equal(projectView(stored, proj('old')), stored, 'no change -> same object')
  const src = fs.readFileSync(path.join(ROOT, 'streamdeck', 'src', 'plugin.ts'), 'utf8')
  const projectAction = src.slice(src.indexOf('class ProjectAction'), src.indexOf('// ---------- usage keys'))
  assert.ok(projectAction.length > 200)
  assert.ok(!/setSettings/.test(projectAction), 'ProjectAction never writes settings')
  assert.ok(!/saveProjectSettings|projectSnapshot\(/.test(src), 'no plugin-side snapshot write')
})

// ---------- I10..I12: inspector channel ----------

function harness() {
  const sent = []
  let active = null
  const pending = []
  let failNext = false
  const ch = createInspectorChannel({
    activeId: () => active,
    send: (payload) => {
      const to = active
      if (failNext) {
        failNext = false
        return Promise.reject(new Error('socket closed'))
      }
      return new Promise((resolve) => pending.push(() => {
        sent.push({ to, payload })
        resolve()
      }))
    }
  })
  return {
    ch,
    sent,
    setActive: (id) => (active = id),
    failNext: () => (failNext = true),
    flush: async () => {
      while (pending.length) pending.shift()()
      await new Promise((r) => setImmediate(r))
    }
  }
}
const itemsOf = (id) => [{ label: `items-of-${id}`, value: '' }]

test('TC-I10 fast key switch: items of A never reach B; a late A send does not update the cache', async () => {
  const h = harness()
  h.setActive('A')
  h.ch.appear('A')
  const a = h.ch.push(itemsOf)
  h.setActive('B') // SDK switched before our handler saw B
  assert.equal(await h.ch.push(itemsOf), 'not_active', 'A items are not sent while B is the SDK action')
  h.ch.appear('B')
  await h.flush()
  assert.equal(await a, 'stale', 'A send finished after the switch')
  const b = h.ch.push(itemsOf)
  await h.flush()
  assert.equal(await b, 'sent')
  assert.deepEqual(h.sent.map((s) => [s.to, s.payload.items[0].label]), [['A', 'items-of-A'], ['B', 'items-of-B']])
  assert.equal(h.sent[1].payload.event, PROJECT_SOURCE_EVENT)
  assert.equal(await h.ch.push(itemsOf), 'unchanged')
})

test('TC-I11 a getProjects request before didAppear is answered once the inspector is current', async () => {
  const h = harness()
  h.ch.request('A') // nothing is shown yet: the request waits, it does not pick the target
  assert.equal(await h.ch.push(itemsOf), 'idle')
  assert.equal(h.sent.length, 0)
  h.setActive('A')
  h.ch.appear('A')
  const p = h.ch.push(itemsOf)
  await h.flush()
  assert.equal(await p, 'sent')
  assert.equal(h.sent.length, 1)
  // a second request for the same, unchanged list is still answered (the PI is waiting for it)
  h.ch.request('A')
  const again = h.ch.push(itemsOf)
  await h.flush()
  assert.equal(await again, 'sent')
  assert.equal(h.sent.length, 2)
})

test('TC-I13 a late request from A while B is shown never changes the target; B keeps updating, A is answered when shown', async () => {
  const h = harness()
  let list = 'v1'
  const itemsNow = (id) => [{ label: `${id}-${list}`, value: '' }]
  h.setActive('B')
  h.ch.appear('B')
  let p = h.ch.push(itemsNow)
  await h.flush()
  assert.equal(await p, 'sent')
  h.ch.request('A') // late, from an inspector that is no longer shown
  assert.equal(h.ch.state().visible, 'B', 'request() does not move the target')
  assert.equal(await h.ch.push(itemsNow), 'unchanged', 'nothing is sent for A')
  list = 'v2'
  p = h.ch.push(itemsNow)
  await h.flush()
  assert.equal(await p, 'sent', 'B still gets list updates')
  h.setActive('A')
  h.ch.appear('A')
  p = h.ch.push(itemsNow)
  await h.flush()
  assert.equal(await p, 'sent')
  assert.deepEqual(h.sent.map((x) => [x.to, x.payload.items[0].label]), [['B', 'B-v1'], ['B', 'B-v2'], ['A', 'A-v2']])
})

test('TC-I12 a failed send keeps the cache empty, so the same items are sent again next time', async () => {
  const h = harness()
  h.setActive('A')
  h.ch.appear('A')
  h.failNext()
  assert.equal(await h.ch.push(itemsOf), 'failed')
  const p = h.ch.push(itemsOf)
  await h.flush()
  assert.equal(await p, 'sent')
  assert.equal(h.sent.length, 1)
  h.ch.disappear('A')
  assert.equal(await h.ch.push(itemsOf), 'idle')
})

// ---------- R11: rounding boundaries ----------

test('TC-R11 (changed) colour uses the displayed (rounded) remaining %: 19.5 -> 19 red, 19.51 -> 20 yellow, 50.5 -> 50 yellow, 50.51 -> 51 green', () => {
  const NOW = Date.UTC(2026, 11, 6, 3, 0, 0)
  const cases = [
    [19.5, '19%', '#C92A2A'],
    [19.51, '20%', '#EAB308'],
    [50.5, '50%', '#EAB308'],
    [50.51, '51%', '#1B7A43']
  ]
  for (const [remaining, shown, bg] of cases) {
    const usage = normalizeWindow({ used_pct: 100 - remaining, resets_at: NOW + 2 * HOUR, captured_at: NOW - MIN }, '5h', NOW)
    assert.equal(usageLines(usage, 'remaining', NOW).big, shown, `raw remaining ${remaining}`)
    const svg = renderUsageKey({ provider: 'claude', window: '5h', mode: 'remaining', usage, now: NOW }).svg
    assert.ok(svg.includes(`fill="${bg}"`), `raw remaining ${remaining} -> ${bg}`)
  }
  const usageSrc = fs.readFileSync(path.join(ROOT, 'core', 'usage.mjs'), 'utf8')
  assert.ok(!/dimmed/.test(usageSrc), 'usage.mjs no longer describes stale as dimmed')
  assert.match(usageSrc, /dashed border/)
})
