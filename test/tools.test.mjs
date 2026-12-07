// TC-T01..T07, T09..T11: Part B tooling, exercised only against throw-away folders under .tmp/ (never the real
// %USERPROFILE%\.claude or %LOCALAPPDATA%): atomic apply/rollback of the statusline patch, explicit deck
// folder initialisation with a user-only DACL, and sdpi-components vendoring.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { repoTempDir as tempDir, rmrf, ROOT } from './helpers.mjs'

const win = process.platform === 'win32'
const PS = (script, args) => {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'tools', script), ...args], {
    encoding: 'utf8',
    timeout: 60_000,
    windowsHide: true
  })
  const line = (r.stdout || '').split(/\r?\n/).reverse().find((l) => l.startsWith('RESULT '))
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, result: line ? JSON.parse(line.slice(7)) : null }
}
const sha256 = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex').toUpperCase()

const SYNTHETIC = [
  "'use strict';",
  "const fs = require('fs');",
  "const os = require('os');",
  "const path = require('path');",
  'const HOME = os.homedir();',
  '(async () => {',
  '  let data = {};',
  '  const printed = Promise.resolve();',
  '  const orcaP = Promise.resolve();',
  '  await Promise.all([printed, orcaP]);',
  '  process.exit(0);',
  '})().catch(() => {});',
  ''
].join('\r\n')

function fakeClaude() {
  const dir = tempDir('partb-')
  const claude = path.join(dir, '.claude')
  fs.mkdirSync(claude)
  fs.writeFileSync(path.join(claude, 'statusline-command.js'), SYNTHETIC)
  return { dir, claude, target: path.join(claude, 'statusline-command.js'), mirror: path.join(claude, 'ai-status-deck-usage-mirror.mjs') }
}

test('TC-T12 a planned record cannot undo a later successful install', { skip: !win }, () => {
  const f = fakeClaude()
  try {
    const args = ['-ClaudeDir', f.claude, '-ExpectedSha256', sha256(f.target)]
    const dry = PS('partb/apply-claude-mirror.ps1', args)
    const apply = PS('partb/apply-claude-mirror.ps1', [...args, '-Apply'])
    assert.equal(dry.status, 0, dry.stderr)
    assert.equal(apply.status, 0, apply.stderr)
    const after = sha256(f.target)
    const mirror = sha256(f.mirror)
    const undo = PS('partb/rollback-claude-mirror.ps1', ['-Stage', dry.result.stage])
    assert.equal(undo.status, 0, undo.stderr)
    assert.equal(sha256(f.target), after)
    assert.equal(sha256(f.mirror), mirror)
  } finally {
    rmrf(f.dir)
  }
})

test('TC-T13 an existing usage mirror with a foreign write ACE is preserved and blocks apply', { skip: !win }, () => {
  const dir = tempDir('child-acl-')
  try {
    const deck = path.join(dir, 'AIStatusDeck')
    fs.mkdirSync(deck)
    const mirror = path.join(deck, 'claude-usage.json')
    fs.writeFileSync(mirror, '{}')
    const acl = spawnSync('icacls.exe', [mirror, '/grant', '*S-1-1-0:(W)'], { encoding: 'utf8', windowsHide: true })
    assert.equal(acl.status, 0)
    const originalAcl = spawnSync('icacls.exe', [mirror], { encoding: 'utf8', windowsHide: true }).stdout
    const init = PS('init-deck-dir.ps1', ['-Path', deck, '-RecordDir', dir, '-Apply'])
    assert.equal(init.status, 35)
    assert.equal(init.result.code, 'foreign_writer_child')
    assert.equal(fs.readFileSync(mirror, 'utf8'), '{}')
    assert.equal(spawnSync('icacls.exe', [mirror], { encoding: 'utf8', windowsHide: true }).stdout, originalAcl)
  } finally {
    rmrf(dir)
  }
})

test('TC-T14 a different existing owner blocks before staging or changing ACLs', { skip: !win }, () => {
  const dir = tempDir('owner-')
  try {
    const deck = path.join(dir, 'AIStatusDeck')
    fs.mkdirSync(deck)
    const source = fs.readFileSync(path.join(ROOT, 'tools', 'init-deck-dir.ps1'), 'utf8')
    const gate = /^if \(\$exists\) \{\r?\n  if \(-not \(Get-Report \$full\)\.owner_ok\)/m
    assert.match(source, gate)
    const script = path.join(dir, 'different-owner.ps1')
    // A different owner does not require elevating the test runner.
    fs.writeFileSync(script, source.replace(gate, (line) => 'function Get-Report { return @{ owner_ok = $false } }\n' + line))
    const r = PS(path.relative(path.join(ROOT, 'tools'), script), ['-Path', deck, '-RecordDir', dir, '-Apply'])
    assert.equal(r.status, 33)
    assert.equal(r.result.code, 'foreign_owner')
    assert.deepEqual(fs.readdirSync(dir).sort(), ['AIStatusDeck', 'different-owner.ps1'])
  } finally {
    rmrf(dir)
  }
})

test('TC-T15 preflight returns volume paths for the four roles and rejects a reparse root', { skip: !win }, () => {
  const dir = tempDir('local-roots-')
  try {
    const deck = path.join(dir, 'AIStatusDeck')
    const sources = ['claude', 'codex', 'gemini'].map((name) => path.join(dir, name))
    for (const source of sources) {
      const initialized = PS('init-deck-dir.ps1', ['-Path', source, '-RecordDir', dir, '-Apply'])
      assert.equal(initialized.status, 0)
    }
    const applied = PS('init-deck-dir.ps1', ['-Path', deck, '-RecordDir', dir, '-Apply'])
    assert.equal(applied.status, 0)
    const args = ['-PrepareRoots', '-Path', deck, '-ClaudeDir', sources[0], '-CodexDir', sources[1], '-GeminiDir', sources[2]]
    const fixed = PS('init-deck-dir.ps1', args)
    assert.equal(fixed.status, 0, fixed.result?.reason)
    for (const role of ['deck', 'claude', 'codex', 'gemini']) {
      assert.match(fixed.result.configuration[role], /^\\\\\?\\Volume\{[0-9a-f-]+\}\\/i)
    }
    const linked = path.join(dir, 'alias')
    fs.symlinkSync(sources[2], linked, 'junction')
    args[args.length - 1] = linked
    assert.equal(PS('init-deck-dir.ps1', args).status, 30)
  } finally {
    rmrf(dir)
  }
})

test('TC-T01 apply (dry run by default): wrong hash aborts before staging; dry run changes nothing', { skip: !win }, () => {
  const f = fakeClaude()
  try {
    const bad = PS('partb/apply-claude-mirror.ps1', ['-ClaudeDir', f.claude, '-ExpectedSha256', '0'.repeat(64)])
    assert.equal(bad.status, 10, bad.stdout + bad.stderr)
    assert.deepEqual(fs.readdirSync(f.claude), ['statusline-command.js'], 'no stage folder created')

    const before = sha256(f.target)
    const dry = PS('partb/apply-claude-mirror.ps1', ['-ClaudeDir', f.claude, '-ExpectedSha256', before])
    assert.equal(dry.status, 0, dry.stdout + dry.stderr)
    assert.equal(dry.result.applied, false)
    assert.equal(sha256(f.target), before, 'target untouched')
    assert.equal(fs.existsSync(f.mirror), false)
    assert.equal(dry.result.diff_exit, 1, 'git diff --no-index exit 1 = differences found')
    assert.equal(dry.result.added_lines > 0, true)
    assert.equal(dry.result.removed_lines, 0)
    assert.equal(dry.result.node_check, 0)
  } finally {
    rmrf(f.dir)
  }
})

test('TC-T02 apply: unique stage, both backups, manifest with full hashes, atomic replace; rollback restores only what it installed', { skip: !win }, () => {
  const f = fakeClaude()
  try {
    fs.writeFileSync(f.mirror, '// an older mirror module the person already had\n')
    const mirrorBefore = sha256(f.mirror)
    const before = sha256(f.target)
    const r = PS('partb/apply-claude-mirror.ps1', ['-ClaudeDir', f.claude, '-ExpectedSha256', before, '-Apply'])
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(r.result.applied, true)
    const stage = r.result.stage
    assert.ok(stage.startsWith(f.claude), 'stage on the same volume as the target')
    const m = JSON.parse(fs.readFileSync(path.join(stage, 'manifest.json'), 'utf8').replace(/^﻿/, ''))
    assert.equal(m.target_sha256_before, before)
    assert.equal(m.target_sha256_after, sha256(f.target))
    assert.equal(m.mirror_existed, true)
    assert.equal(m.mirror_sha256_before, mirrorBefore)
    assert.equal(m.mirror_sha256_after, sha256(f.mirror))
    assert.equal(sha256(path.join(stage, 'statusline-command.js.orig')), before)
    assert.equal(sha256(path.join(stage, 'ai-status-deck-usage-mirror.mjs.orig')), mirrorBefore)
    assert.ok(fs.readFileSync(f.target, 'utf8').includes('AI Status Deck'))

    const again = PS('partb/apply-claude-mirror.ps1', ['-ClaudeDir', f.claude, '-ExpectedSha256', before, '-Apply'])
    assert.equal(again.status, 10, 'a second apply sees a different hash and stops')

    const rb = PS('partb/rollback-claude-mirror.ps1', ['-Stage', stage])
    assert.equal(rb.status, 0, rb.stdout + rb.stderr)
    assert.equal(sha256(f.target), before)
    assert.equal(sha256(f.mirror), mirrorBefore, 'pre-existing mirror module restored, not deleted')
    const rb2 = PS('partb/rollback-claude-mirror.ps1', ['-Stage', stage])
    assert.equal(rb2.status, 0, 'second rollback is a no-op')
    assert.equal(rb2.result.already, true)
  } finally {
    rmrf(f.dir)
  }
})

test('TC-T03 rollback refuses to touch files changed after the apply; removes a mirror it created', { skip: !win }, () => {
  const f = fakeClaude()
  try {
    const before = sha256(f.target)
    const r = PS('partb/apply-claude-mirror.ps1', ['-ClaudeDir', f.claude, '-ExpectedSha256', before, '-Apply'])
    assert.equal(r.status, 0, r.stdout + r.stderr)
    fs.appendFileSync(f.target, '// edited by the person later\n')
    const edited = sha256(f.target)
    const rb = PS('partb/rollback-claude-mirror.ps1', ['-Stage', r.result.stage])
    assert.equal(rb.status, 20, rb.stdout + rb.stderr)
    assert.equal(sha256(f.target), edited, 'left as the person changed it')

    const f2 = fakeClaude()
    try {
      const b2 = sha256(f2.target)
      const r2 = PS('partb/apply-claude-mirror.ps1', ['-ClaudeDir', f2.claude, '-ExpectedSha256', b2, '-Apply'])
      assert.equal(r2.status, 0, r2.stdout + r2.stderr)
      assert.equal(fs.existsSync(f2.mirror), true)
      const rb2 = PS('partb/rollback-claude-mirror.ps1', ['-Stage', r2.result.stage])
      assert.equal(rb2.status, 0, rb2.stdout + rb2.stderr)
      assert.equal(fs.existsSync(f2.mirror), false, 'mirror module it installed is removed')
      assert.equal(sha256(f2.target), b2)
    } finally {
      rmrf(f2.dir)
    }
  } finally {
    rmrf(f.dir)
  }
})

test('TC-T04 deck folder init: explicit, user-only DACL and owner, idempotent; refuses junction ancestors and UNC', { skip: !win }, (t) => {
  const dir = tempDir('init-')
  try {
    const deck = path.join(dir, 'Local', 'AIStatusDeck')
    fs.mkdirSync(path.dirname(deck))
    const check = PS('init-deck-dir.ps1', ['-Path', deck])
    assert.equal(check.status, 0, check.stdout + check.stderr)
    assert.equal(check.result.exists, false)
    assert.equal(fs.existsSync(deck), false, 'check mode creates nothing')

    const r = PS('init-deck-dir.ps1', ['-Path', deck, '-Apply', '-RecordDir', dir])
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(r.result.ok, true)
    assert.equal(r.result.owner_ok, true)
    assert.deepEqual(r.result.extra_writers, [])
    assert.equal(r.result.inheritance_protected, true)
    const again = PS('init-deck-dir.ps1', ['-Path', deck, '-Apply', '-RecordDir', dir])
    assert.equal(again.status, 0)
    assert.equal(again.result.ok, true)

    const real = path.join(dir, 'real')
    fs.mkdirSync(real)
    const j = path.join(dir, 'J')
    try {
      fs.symlinkSync(real, j, 'junction')
    } catch (e) {
      return t.skip(`cannot create junction: ${e.code}`)
    }
    const viaJ = PS('init-deck-dir.ps1', ['-Path', path.join(j, 'AIStatusDeck'), '-Apply', '-RecordDir', dir])
    assert.equal(viaJ.status, 31, viaJ.stdout + viaJ.stderr)
    assert.equal(fs.existsSync(path.join(real, 'AIStatusDeck')), false)
    const unc = PS('init-deck-dir.ps1', ['-Path', '\\\\server\\share\\AIStatusDeck', '-Apply'])
    assert.equal(unc.status, 30)

    // a child junction inside an existing folder: refused before any ACL change
    const withLink = path.join(dir, 'Local3', 'AIStatusDeck')
    fs.mkdirSync(withLink, { recursive: true })
    fs.symlinkSync(real, path.join(withLink, 'evil'), 'junction')
    const child = PS('init-deck-dir.ps1', ['-Path', withLink, '-Apply', '-RecordDir', dir])
    assert.equal(child.status, 31, child.stdout + child.stderr)
    assert.equal(child.result.code, 'reparse_point_child')
  } finally {
    rmrf(dir)
  }
})

const gitBlobSha1 = (buf) => crypto.createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${buf.length}\0`), buf])).digest('hex')

test('TC-T05 sdpi vendoring: accepts only the pinned git blob (size + SHA-1), records SHA-256, --check guards the build', () => {
  const dir = tempDir('vendor-')
  try {
    const good = Buffer.from('/* pretend sdpi-components v4 */\nexport {}\n')
    const lock = path.join(dir, 'vendor.lock.json')
    fs.writeFileSync(lock, JSON.stringify({ files: { 'ui/sdpi-components.js': { package: 'sdpi-components', version: '4.0.1', source: 'https://example.invalid/pinned', git_blob_sha1: gitBlobSha1(good), size: good.length, sha256: null } } }, null, 2))
    const out = path.join(dir, 'plugin')
    fs.mkdirSync(path.join(out, 'ui'), { recursive: true })
    const tool = path.join(ROOT, 'tools', 'vendor-sdpi.mjs')
    const run = (...a) => spawnSync(process.execPath, [tool, '--lock', lock, '--plugin', out, ...a], { encoding: 'utf8' })

    assert.equal(run('--check').status, 1, 'nothing vendored yet')
    const evil = path.join(dir, 'evil.js')
    fs.writeFileSync(evil, Buffer.concat([good, Buffer.from('fetch("https://x")')]))
    assert.equal(run('--from', evil).status, 1, 'wrong content refused')
    assert.equal(fs.existsSync(path.join(out, 'ui', 'sdpi-components.js')), false)

    const ok = path.join(dir, 'download.js')
    fs.writeFileSync(ok, good)
    const v = run('--from', ok, '--record')
    assert.equal(v.status, 0, v.stderr)
    const rec = JSON.parse(fs.readFileSync(lock, 'utf8')).files['ui/sdpi-components.js']
    assert.equal(rec.sha256, crypto.createHash('sha256').update(good).digest('hex'))
    assert.equal(run('--check').status, 0)
    fs.appendFileSync(path.join(out, 'ui', 'sdpi-components.js'), '//tampered')
    assert.equal(run('--check').status, 1, 'tampered vendored file fails the build check')
  } finally {
    rmrf(dir)
  }
})

test('TC-T06 the repo pins sdpi-components v4.0.1 by commit and git blob, and the build runs the vendor check first', () => {
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'streamdeck', 'vendor.lock.json'), 'utf8'))
  const e = lock.files['ui/sdpi-components.js']
  assert.equal(e.version, '4.0.1')
  assert.match(e.source, /^https:\/\/raw\.githubusercontent\.com\/GeekyEggo\/sdpi-components\/[0-9a-f]{40}\/dist\/sdpi-components\.js$/)
  assert.match(e.git_blob_sha1, /^[0-9a-f]{40}$/)
  assert.equal(typeof e.size, 'number')
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'streamdeck', 'package.json'), 'utf8'))
  assert.equal(pkg.scripts.prebuild, undefined, 'pre-scripts do not run under ignore-scripts=true')
  for (const name of ['build', 'watch']) assert.match(pkg.scripts[name], /^node \.\.\/tools\/vendor-sdpi\.mjs --check && rollup /, `${name} runs the vendor check first`)
  for (const [name, v] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) assert.match(v, /^\d+\.\d+\.\d+$/, `${name} pinned exactly (${v})`)
  assert.ok(pkg.devDependencies['@rollup/plugin-commonjs'], 'commonjs plugin for ws (CJS behind an ESM wrapper)')
  const npmrc = fs.readFileSync(path.join(ROOT, 'streamdeck', '.npmrc'), 'utf8')
  assert.match(npmrc, /ignore-scripts=true/)
  assert.match(npmrc, /save-exact=true/)
})

test('TC-T06b npm run build with ignore-scripts=true still fails when the PI bundle is missing or altered', { skip: !win }, () => {
  const dir = tempDir('npmgate-')
  try {
    const sd = path.join(dir, 'streamdeck')
    fs.mkdirSync(path.join(sd, 'local.ai-status-deck.sdPlugin', 'ui'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'tools'))
    for (const f of ['package.json', '.npmrc', 'vendor.lock.json']) fs.copyFileSync(path.join(ROOT, 'streamdeck', f), path.join(sd, f))
    for (const f of ['vendor-sdpi.mjs', 'vendor-lib.mjs']) fs.copyFileSync(path.join(ROOT, 'tools', f), path.join(dir, 'tools', f))
    const npm = (...a) => spawnSync('npm', a, { cwd: sd, shell: true, encoding: 'utf8', timeout: 120_000, windowsHide: true })
    const r = npm('run', 'build', '--ignore-scripts=true')
    assert.notEqual(r.status, 0)
    assert.match(r.stdout + r.stderr, /not vendored yet/, 'stopped by the vendor gate, before rollup')
    fs.writeFileSync(path.join(sd, 'local.ai-status-deck.sdPlugin', 'ui', 'sdpi-components.js'), 'tampered')
    const r2 = npm('run', 'build', '--ignore-scripts=true')
    assert.notEqual(r2.status, 0)
    assert.match(r2.stdout + r2.stderr, /size \d+ != pinned|differs from the pin/)
  } finally {
    rmrf(dir)
  }
})

test('TC-T07 rollup config bundles CommonJS deps, resolves for node, and emits bin/package.json {type: module}', async () => {
  const text = fs.readFileSync(path.join(ROOT, 'streamdeck', 'rollup.config.mjs'), 'utf8')
  assert.match(text, /from '@rollup\/plugin-commonjs'/)
  assert.match(text, /commonjs\(/)
  assert.match(text, /exportConditions:\s*\['node'\]/)
  assert.match(text, /preferBuiltins:\s*true/)
  assert.match(text, /fileName:\s*'package\.json'/)
  assert.match(text, /"type":\s*"module"|\\"type\\": \\"module\\"|type: 'module'/)
  assert.match(text, /plugins: \[\s*vendorGate\(/, 'the vendor gate is the first plugin')

  const { vendorGate } = await import(pathToFileURL(path.join(ROOT, 'streamdeck', 'vendor-gate.mjs')).href)
  const dir = tempDir('gate-')
  try {
    const good = Buffer.from('/* pretend v4 */\n')
    const lockFile = path.join(dir, 'vendor.lock.json')
    fs.writeFileSync(lockFile, JSON.stringify({ files: { 'ui/sdpi-components.js': { version: '4.0.1', git_blob_sha1: gitBlobSha1(good), size: good.length, sha256: crypto.createHash('sha256').update(good).digest('hex') } } }))
    const pluginDir = path.join(dir, 'plugin')
    fs.mkdirSync(path.join(pluginDir, 'ui'), { recursive: true })
    const ctx = { error: (m) => { throw new Error(m) } }
    const gate = vendorGate({ lockFile, pluginDir })
    await assert.rejects(async () => gate.buildStart.call(ctx), /not vendored/)
    fs.writeFileSync(path.join(pluginDir, 'ui', 'sdpi-components.js'), good)
    await gate.buildStart.call(ctx)
    fs.appendFileSync(path.join(pluginDir, 'ui', 'sdpi-components.js'), 'x')
    await assert.rejects(async () => gate.buildStart.call(ctx), /SHA-1|size/)
  } finally {
    rmrf(dir)
  }
})

test('TC-T09 deck folder init keeps existing files, backs up the old ACL, and rolls back only what it changed', { skip: !win }, () => {
  const dir = tempDir('init-')
  try {
    // existing folder with a file of the person's
    const existing = path.join(dir, 'Local', 'AIStatusDeck')
    fs.mkdirSync(existing, { recursive: true })
    fs.writeFileSync(path.join(existing, 'keep.txt'), 'mine')
    const r = PS('init-deck-dir.ps1', ['-Path', existing, '-Apply', '-RecordDir', dir])
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(r.result.created, false)
    assert.equal(fs.readFileSync(path.join(existing, 'keep.txt'), 'utf8'), 'mine', 'existing file untouched')
    const record = JSON.parse(fs.readFileSync(r.result.record, 'utf8').replace(/^\uFEFF/, ''))
    assert.equal(record.created, false)
    assert.ok(record.sddl_before.startsWith('D:'), 'record contains the changed DACL section')
    const back = PS('init-deck-dir.ps1', ['-Rollback', '-RecordFile', r.result.record])
    assert.equal(back.status, 0, back.stdout + back.stderr)
    assert.equal(back.result.acl_restored, true)
    assert.equal(back.result.removed, false)
    assert.equal(fs.readFileSync(path.join(existing, 'keep.txt'), 'utf8'), 'mine', 'rollback never deletes existing files')

    // folder created by this run: rollback removes it (only the deck's own files may be inside)
    const fresh = path.join(dir, 'Local2', 'AIStatusDeck')
    fs.mkdirSync(path.dirname(fresh))
    const c = PS('init-deck-dir.ps1', ['-Path', fresh, '-Apply', '-RecordDir', dir])
    assert.equal(c.status, 0, c.stdout + c.stderr)
    assert.equal(c.result.created, true)
    fs.writeFileSync(path.join(fresh, 'claude-usage.json'), '{}')
    fs.writeFileSync(path.join(fresh, 'note-from-person.txt'), 'x')
    const refuse = PS('init-deck-dir.ps1', ['-Rollback', '-RecordFile', c.result.record])
    assert.equal(refuse.status, 36, 'a foreign file inside: the folder is kept')
    assert.equal(fs.existsSync(path.join(fresh, 'note-from-person.txt')), true)
    fs.rmSync(path.join(fresh, 'note-from-person.txt'))
    const rm = PS('init-deck-dir.ps1', ['-Rollback', '-RecordFile', c.result.record])
    assert.equal(rm.status, 0, rm.stdout + rm.stderr)
    assert.equal(rm.result.removed, true)
    assert.equal(fs.existsSync(fresh), false)
  } finally {
    rmrf(dir)
  }
})

test('TC-T09A deck rollback preserves files from the former project status feature', { skip: !win }, () => {
  const dir = tempDir('usage-rollback-')
  try {
    const deck = path.join(dir, 'AIStatusDeck')
    const applied = PS('init-deck-dir.ps1', ['-Path', deck, '-Apply', '-RecordDir', dir])
    assert.equal(applied.status, 0)
    assert.equal(applied.result.created, true)
    const rollback = () => PS('init-deck-dir.ps1', ['-Rollback', '-RecordFile', applied.result.record])
    fs.writeFileSync(path.join(deck, 'claude-usage.json'), '{}')
    fs.writeFileSync(path.join(deck, '.claude-usage.json.123.abc.tmp'), '{}')
    for (const name of ['state.json', '.state.json.123.abc.tmp']) {
      const existing = path.join(deck, name)
      fs.writeFileSync(existing, '{}')
      assert.equal(rollback().status, 36, name)
      assert.equal(fs.readFileSync(existing, 'utf8'), '{}')
      fs.unlinkSync(existing)
    }
    assert.equal(rollback().status, 0)
    assert.equal(fs.existsSync(deck), false)
  } finally {
    rmrf(dir)
  }
})

const readManifest = (stage) => JSON.parse(fs.readFileSync(path.join(stage, 'manifest.json'), 'utf8').replace(/^\uFEFF/, ''))

test('TC-T10 partial apply: statusline replacement fails after the mirror was installed -> state "applying" -> rollback restores', { skip: !win }, () => {
  const f = fakeClaude()
  try {
    const before = sha256(f.target)
    const r = PS('partb/apply-claude-mirror.ps1', ['-ClaudeDir', f.claude, '-ExpectedSha256', before, '-Apply', '-SimulateFailure', 'statusline_replace'])
    assert.equal(r.status, 16, r.stdout + r.stderr)
    const m = readManifest(r.result.stage)
    assert.equal(m.state, 'applying')
    assert.equal(fs.existsSync(f.mirror), true, 'mirror module already in place')
    assert.equal(sha256(f.target), before, 'statusline not replaced')
    const rb = PS('partb/rollback-claude-mirror.ps1', ['-Stage', r.result.stage])
    assert.equal(rb.status, 0, rb.stdout + rb.stderr)
    assert.equal(rb.result.already, false)
    assert.equal(fs.existsSync(f.mirror), false, 'partial install undone')
    assert.equal(sha256(f.target), before)
    assert.equal(readManifest(r.result.stage).state, 'rolled_back')
  } finally {
    rmrf(f.dir)
  }
})

test('TC-T11 partial apply: final manifest write fails after both replacements -> rollback restores both; tampered backups stop it', { skip: !win }, () => {
  const f = fakeClaude()
  try {
    fs.writeFileSync(f.mirror, '// older mirror\n')
    const mirrorBefore = sha256(f.mirror)
    const before = sha256(f.target)
    const r = PS('partb/apply-claude-mirror.ps1', ['-ClaudeDir', f.claude, '-ExpectedSha256', before, '-Apply', '-SimulateFailure', 'final_manifest'])
    assert.equal(r.status, 17, r.stdout + r.stderr)
    const m = readManifest(r.result.stage)
    assert.equal(m.state, 'applying', 'final "applied" never written')
    assert.equal(sha256(f.target), m.target_sha256_after, 'statusline was replaced')

    // a tampered backup is detected before anything is changed
    const orig = path.join(r.result.stage, 'statusline-command.js.orig')
    const good = fs.readFileSync(orig)
    fs.appendFileSync(orig, '// tampered')
    const bad = PS('partb/rollback-claude-mirror.ps1', ['-Stage', r.result.stage])
    assert.equal(bad.status, 22, bad.stdout + bad.stderr)
    assert.equal(sha256(f.target), m.target_sha256_after, 'nothing touched')
    fs.writeFileSync(orig, good)

    const rb = PS('partb/rollback-claude-mirror.ps1', ['-Stage', r.result.stage])
    assert.equal(rb.status, 0, rb.stdout + rb.stderr)
    assert.equal(sha256(f.target), before)
    assert.equal(sha256(f.mirror), mirrorBefore)
  } finally {
    rmrf(f.dir)
  }
})
