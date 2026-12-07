// TC-T16..T32: tools/deck-env.ps1 registers AI_STATUS_DECK_LOCAL_ROOTS in the user environment
// (dry run by default, -Apply with a backup record, -Rollback). Every case here uses a mock store file
// under .tmp/ (-StoreFile); the real user environment is only read, before and after, to prove it is unchanged.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { tempDir, rmrf, ROOT } from './helpers.mjs'

const win = process.platform === 'win32'
const NAME = 'AI_STATUS_DECK_LOCAL_ROOTS'
const PS = (args, script = 'deck-env.ps1') => {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'tools', script), ...args], {
    encoding: 'utf8',
    timeout: 60_000,
    windowsHide: true
  })
  const line = (r.stdout || '').split(/\r?\n/).reverse().find((l) => l.startsWith('RESULT '))
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, result: line ? JSON.parse(line.slice(7)) : null }
}
const realUserValue = () =>
  spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$v=[Environment]::GetEnvironmentVariable('${NAME}','User'); if ($null -eq $v) { '<unset>' } else { 'set:' + $v.Length + ':' + [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($v))) }`], {
    encoding: 'utf8',
    windowsHide: true
  }).stdout.trim()
const icacls = (...args) => spawnSync('icacls.exe', args, { encoding: 'utf8', windowsHide: true })
const psLiteral = (value) => "'" + value.replace(/'/g, "''") + "'"

// Run the real helper bodies against local fixtures, without invoking the User registry entry point.
function runHelpers(names, script) {
  const namesArg = names.map(psLiteral).join(',')
  const file = psLiteral(path.join(ROOT, 'tools', 'deck-env.ps1'))
  const command = [
    "$ErrorActionPreference = 'Stop'",
    '$tokens = $null; $errors = $null',
    '$ast = [System.Management.Automation.Language.Parser]::ParseFile(' + file + ', [ref]$tokens, [ref]$errors)',
    '$wanted = @(' + namesArg + ')',
    '$helpers = @($ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $wanted -contains $n.Name }, $true))',
    "if ($helpers.Count -ne $wanted.Count) { throw 'test helper not found' }",
    ". ([scriptblock]::Create(($helpers.Extent.Text -join [Environment]::NewLine)))",
    script
  ].join('\n')
  return spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', windowsHide: true, timeout: 20_000 })
}

const G = (n) => `\\\\?\\Volume{0000000${n}-0000-0000-0000-00000000000${n}}\\`
const CONFIG = { schema: 1, deck: `${G(1)}Users\\u\\AppData\\Local\\AIStatusDeck`, claude: `${G(1)}Users\\u\\.claude`, codex: null, gemini: `${G(2)}agy\\quota-mirror` }
const json = (o) => JSON.stringify(o)
const readStore = (f) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')) : null)
const readRecord = (f) => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''))

let realBefore = null
before(() => {
  if (win) realBefore = realUserValue()
})
after(() => {
  if (win) assert.equal(realUserValue(), realBefore, 'the real user environment variable is unchanged')
})

/** A store file and a record folder hardened like the real one (owner = me, no other writers). */
function fixture() {
  const dir = tempDir('deck-env-')
  const store = path.join(dir, 'store.json')
  const records = path.join(dir, 'records')
  const init = PS(['-Path', records, '-RecordDir', dir, '-Apply'], 'init-deck-dir.ps1')
  assert.equal(init.status, 0, init.stdout)
  return { dir, store, records, args: (...more) => ['-Configuration', json(CONFIG), '-StoreFile', store, '-RecordDir', records, ...more] }
}

test('TC-T16 default run is a dry run: store untouched, no path values printed', { skip: !win }, () => {
  const f = fixture()
  try {
    const r = PS(f.args())
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(r.result.mode, 'dry_run')
    assert.equal(r.result.would_change, true)
    assert.equal(r.result.current_set, false)
    assert.deepEqual(r.result.roles, ['deck', 'claude', 'gemini'])
    assert.equal(fs.existsSync(f.store), false)
    assert.deepEqual(fs.readdirSync(f.records), [])
    assert.ok(!/Volume\{|AIStatusDeck|quota-mirror/.test(r.stdout), 'no configuration values in the output')
  } finally {
    rmrf(f.dir)
  }
})

test('TC-T17 -Apply writes the backup record first, stores the compact value and verifies it; same value again is a no-op', { skip: !win }, () => {
  const f = fixture()
  try {
    fs.writeFileSync(f.store, json({ [NAME]: 'previous-value', OTHER: 'keep' }))
    const r = PS(f.args('-Apply'))
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(r.result.changed, true)
    const store = readStore(f.store)
    assert.equal(store[NAME], json(CONFIG))
    assert.equal(store.OTHER, 'keep')
    assert.equal(path.dirname(r.result.record), f.records)
    const rec = readRecord(r.result.record)
    assert.equal(rec.name, NAME)
    assert.equal(rec.store, 'file')
    assert.match(rec.store_id, /^file:[0-9A-F]{64}$/)
    assert.equal(rec.previous_set, true)
    assert.equal(rec.previous_value, 'previous-value')
    assert.match(rec.new_sha256, /^[0-9A-F]{64}$/)
    const again = PS(f.args('-Apply'))
    assert.equal(again.status, 0)
    assert.equal(again.result.changed, false)
    assert.equal(fs.readdirSync(f.records).length, 1, 'no second record')
  } finally {
    rmrf(f.dir)
  }
})

test('TC-T18 -Rollback restores the previous value (or removes it), is idempotent, and refuses after a later change', { skip: !win }, () => {
  const f = fixture()
  const back = (rec) => PS(['-Rollback', '-RecordFile', rec, '-StoreFile', f.store])
  try {
    const a = PS(f.args('-Apply'))
    assert.equal(a.status, 0, a.stdout + a.stderr)
    const undo = back(a.result.record)
    assert.equal(undo.status, 0, undo.stdout + undo.stderr)
    assert.equal(undo.result.restored, true)
    assert.equal(NAME in readStore(f.store), false)
    const twice = back(a.result.record)
    assert.equal(twice.status, 0)
    assert.equal(twice.result.already, true)
    fs.writeFileSync(f.store, json({ [NAME]: 'old' }))
    const b = PS(f.args('-Apply'))
    assert.equal(back(b.result.record).status, 0)
    assert.equal(readStore(f.store)[NAME], 'old')
    const c = PS(f.args('-Apply'))
    fs.writeFileSync(f.store, json({ [NAME]: 'edited-later' }))
    const refused = back(c.result.record)
    assert.equal(refused.status, 43)
    assert.equal(refused.result.code, 'changed_since_apply')
    assert.equal(readStore(f.store)[NAME], 'edited-later')
  } finally {
    rmrf(f.dir)
  }
})

test('TC-T19 invalid configurations are refused with their reason before anything is written', { skip: !win }, () => {
  const f = fixture()
  try {
    fs.writeFileSync(f.store, json({ [NAME]: 'old' }))
    // '&' is legal in a folder name and serializes as \u0026: two roots under the 1,024-char root limit
    // whose JSON exceeds the 8,192-char total that the runtime reads.
    const amp = (n) => `${G(n)}${'&'.repeat(200)}\\${'&'.repeat(200)}\\${'&'.repeat(200)}\\${'&'.repeat(200)}`
    assert.ok(amp(1).length < 1024)
    const cases = [
      [{ ...CONFIG, deck: 'C:\\Users\\u\\AppData\\Local\\AIStatusDeck' }, 'unsafe_root:deck'],
      [{ ...CONFIG, claude: '\\\\server\\share\\.claude' }, 'unsafe_root:claude'],
      [{ ...CONFIG, claude: `${G(1)}a\\..\\b` }, 'unsafe_root:claude'],
      [{ ...CONFIG, gemini: `${G(2)}${'x'.repeat(1100)}` }, 'unsafe_root:gemini'],
      [{ ...CONFIG, extra: 'x' }, 'unknown_key'],
      [{ ...CONFIG, schema: 2 }, 'schema'],
      [{ ...CONFIG, deck: null }, 'no_deck'],
      [{ ...CONFIG, deck: amp(1), claude: amp(2) }, 'too_long']
    ]
    for (const [cfg, reason] of cases) {
      const r = PS(['-Configuration', json(cfg), '-StoreFile', f.store, '-RecordDir', f.records, '-Apply'])
      assert.equal(r.status, 40, `${reason}: ${r.status} ${r.stdout}`)
      assert.equal(r.result.code, 'bad_configuration')
      assert.equal(r.result.reason, reason)
    }
    const notJson = PS(['-Configuration', '{not json', '-StoreFile', f.store, '-RecordDir', f.records, '-Apply'])
    assert.equal(notJson.status, 40)
    assert.equal(notJson.result.reason, 'not_an_object')
    assert.equal(readStore(f.store)[NAME], 'old')
    assert.deepEqual(fs.readdirSync(f.records), [])
  } finally {
    rmrf(f.dir)
  }
})

test('TC-T20 a mock-store record can never roll back the real user environment', { skip: !win }, () => {
  const f = fixture()
  try {
    const a = PS(f.args('-Apply'))
    assert.equal(a.status, 0)
    const r = PS(['-Rollback', '-RecordFile', a.result.record])
    assert.equal(r.status, 42)
    assert.equal(r.result.code, 'store_mismatch')
    assert.equal(PS(['-Apply', '-Rollback', '-RecordFile', a.result.record, '-StoreFile', f.store]).status, 45, 'conflicting modes')
  } finally {
    rmrf(f.dir)
  }
})

test('TC-T21 without -Configuration the roots come from init-deck-dir.ps1 -PrepareRoots', { skip: !win }, () => {
  const f = fixture()
  try {
    const deck = path.join(f.dir, 'AIStatusDeck')
    const sources = ['claude', 'codex', 'gemini'].map((n) => path.join(f.dir, n))
    for (const d of [...sources, deck]) assert.equal(PS(['-Path', d, '-RecordDir', f.dir, '-Apply'], 'init-deck-dir.ps1').status, 0)
    const roots = ['-ClaudeDir', sources[0], '-CodexDir', sources[1], '-GeminiDir', sources[2]]
    const r = PS(['-Path', deck, ...roots, '-StoreFile', f.store, '-RecordDir', f.records])
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(r.result.mode, 'dry_run')
    assert.deepEqual(r.result.roles, ['deck', 'claude', 'codex', 'gemini'])
    const missing = PS(['-Path', path.join(f.dir, 'nope'), ...roots, '-StoreFile', f.store, '-RecordDir', f.records])
    assert.equal(missing.status, 41)
    assert.equal(missing.result.code, 'prepare_roots_failed')
    assert.equal(fs.existsSync(f.store), false)
  } finally {
    rmrf(f.dir)
  }
})

test('TC-T22 the real user store never takes a hand-written -Configuration (only the -PrepareRoots path)', { skip: !win }, () => {
  const f = fixture()
  try {
    // The -Apply case points at a record folder that does not exist: even a regressed script would stop
    // there (no record, no write) before it could touch the real user environment.
    const nowhere = path.join(f.dir, 'no-such-folder')
    for (const args of [['-RecordDir', f.records], ['-RecordDir', nowhere, '-Apply']]) {
      const r = PS(['-Configuration', json(CONFIG), ...args])
      assert.equal(r.status, 40, r.stdout)
      assert.equal(r.result.code, 'direct_configuration_not_allowed')
    }
    assert.deepEqual(fs.readdirSync(f.records), [])
  } finally {
    rmrf(f.dir)
  }
})

test('TC-T32 the real user store refuses a deck folder other than %LOCALAPPDATA%\\AIStatusDeck (exit 40), before anything else', { skip: !win }, () => {
  const f = fixture()
  try {
    const custom = path.join(f.dir, 'MyDeck')
    fs.mkdirSync(custom)
    const nowhere = path.join(f.dir, 'no-such-folder')
    for (const args of [['-Path', custom, '-RecordDir', f.records], ['-Path', custom, '-RecordDir', nowhere, '-Apply']]) {
      const r = PS(args)
      assert.equal(r.status, 40, r.stdout)
      assert.equal(r.result.code, 'custom_deck_unsupported')
      assert.ok(!r.stdout.includes(custom), 'the path is not printed')
    }
    assert.deepEqual(fs.readdirSync(f.records), [])
    assert.deepEqual(fs.readdirSync(custom), [])
  } finally {
    rmrf(f.dir)
  }
})

test('TC-T23 record folder and record files are trusted only when local, junction-free and writable by us alone', { skip: !win }, () => {
  const f = fixture()
  try {
    // record folder with a foreign write ACE / reached through a junction
    const open = path.join(f.dir, 'open')
    fs.mkdirSync(open)
    assert.equal(icacls(open, '/grant', '*S-1-1-0:(OI)(CI)(W)').status, 0)
    const r1 = PS(['-Configuration', json(CONFIG), '-StoreFile', f.store, '-RecordDir', open, '-Apply'])
    assert.equal(r1.status, 42, r1.stdout)
    assert.equal(r1.result.code, 'unsafe_record_dir')
    const link = path.join(f.dir, 'link')
    fs.symlinkSync(f.records, link, 'junction')
    const r2 = PS(['-Configuration', json(CONFIG), '-StoreFile', f.store, '-RecordDir', link, '-Apply'])
    assert.equal(r2.status, 42, r2.stdout)
    assert.equal(r2.result.code, 'unsafe_record_dir')
    // a hardened record folder whose parent lets someone else delete/replace it (review 2, Major 1)
    const loose = path.join(f.dir, 'loose')
    fs.mkdirSync(loose)
    assert.equal(icacls(loose, '/grant', '*S-1-1-0:(DC)').status, 0)
    const inLoose = path.join(loose, 'records')
    assert.equal(PS(['-Path', inLoose, '-RecordDir', f.dir, '-Apply'], 'init-deck-dir.ps1').status, 0)
    const r3 = PS(['-Configuration', json(CONFIG), '-StoreFile', f.store, '-RecordDir', inLoose, '-Apply'])
    assert.equal(r3.status, 42, r3.stdout)
    assert.equal(r3.result.code, 'unsafe_record_dir')
    assert.equal(r3.result.reason, 'foreign_parent_writer')
    assert.equal(fs.existsSync(f.store), false, 'nothing stored')
    // records: a foreign write ACE, oversize, schema violations
    const a = PS(f.args('-Apply'))
    assert.equal(a.status, 0, a.stdout)
    const good = fs.readFileSync(a.result.record, 'utf8')
    const variant = (name, text) => {
      const p = path.join(f.records, name)
      fs.writeFileSync(p, text)
      return p
    }
    const shared = variant('shared.json', good)
    assert.equal(icacls(shared, '/grant', '*S-1-1-0:(W)').status, 0)
    const bad = [
      [shared, 'untrusted_record'],
      [variant('big.json', good.replace('"applied_at"', `"pad": "${'x'.repeat(20_000)}", "applied_at"`)), 'bad_record'],
      [variant('kind.json', good.replace('ai-status-deck/env', 'other')), 'bad_record'],
      [variant('prev.json', JSON.stringify({ ...readRecord(a.result.record), previous_set: false, previous_value: 'x' })), 'bad_record'],
      [variant('extra.json', JSON.stringify({ ...readRecord(a.result.record), extra: 1 })), 'bad_record']
    ]
    // rollback applies the same folder policy as apply: a good record inside an unsafe folder is refused
    const copyTo = (dir) => {
      const p = path.join(dir, 'copied.json')
      fs.copyFileSync(a.result.record, p)
      return p
    }
    bad.push([copyTo(inLoose), 'unsafe_record_dir'], [copyTo(open), 'unsafe_record_dir'])
    for (const [rec, code] of bad) {
      const r = PS(['-Rollback', '-RecordFile', rec, '-StoreFile', f.store])
      assert.equal(r.status, 42, `${path.basename(rec)}: ${r.stdout}`)
      assert.equal(r.result.code, code, path.basename(rec))
    }
    assert.equal(readStore(f.store)[NAME], json(CONFIG), 'store untouched by refused rollbacks')
  } finally {
    rmrf(f.dir)
  }
})

test('TC-T24 a record of one mock store cannot roll back another mock store', { skip: !win }, () => {
  const f = fixture()
  try {
    const other = path.join(f.dir, 'other.json')
    const a = PS(f.args('-Apply'))
    assert.equal(a.status, 0)
    fs.writeFileSync(other, fs.readFileSync(f.store))
    const r = PS(['-Rollback', '-RecordFile', a.result.record, '-StoreFile', other])
    assert.equal(r.status, 42)
    assert.equal(r.result.code, 'store_mismatch')
    assert.equal(readStore(other)[NAME], json(CONFIG))
  } finally {
    rmrf(f.dir)
  }
})

test('TC-T25 one run per store at a time across sessions (exclusive lock file -> busy, exit 46); a value changed right before the write is kept (exit 43)', { skip: !win }, async () => {
  const f = fixture()
  let holder = null
  try {
    // review 2, Major 3: the lock is an exclusive (FileShare.None) file, shared by every session of the user;
    // for a mock store it sits next to the store file.
    const lock = f.store + '.lock'
    holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$h = [IO.File]::Open('${lock.replace(/'/g, "''")}', 'OpenOrCreate', 'ReadWrite', 'None'); 'held'; Start-Sleep -Seconds 20`], { windowsHide: true })
    await new Promise((resolve, reject) => {
      holder.stdout.on('data', (d) => String(d).includes('held') && resolve())
      holder.on('exit', () => reject(new Error('holder exited')))
    })
    const busy = PS(f.args('-Apply', '-LockTimeoutMs', '300'))
    assert.equal(busy.status, 46, busy.stdout)
    assert.equal(busy.result.code, 'busy')
    assert.equal(fs.existsSync(f.store), false)
    assert.deepEqual(fs.readdirSync(f.records), [])
    holder.kill()
    await new Promise((resolve) => holder.on('exit', resolve))
    holder = null
    fs.rmSync(lock, { force: true })
    fs.writeFileSync(f.store, json({ [NAME]: 'old' }))
    const raced = PS(f.args('-Apply', '-SimulateFailure', 'change_before_write'))
    assert.equal(raced.status, 43, raced.stdout)
    assert.equal(raced.result.code, 'changed_during_apply')
    assert.equal(readStore(f.store)[NAME], 'changed-by-someone-else')
    assert.deepEqual(fs.readdirSync(f.records), [], 'the unused record is removed')
    assert.equal(fs.existsSync(lock), false, 'the lock file is gone after the run (delete on close)')
    // simulation hooks exist only for the mock store
    const real = PS(['-RecordDir', f.records, '-SimulateFailure', 'write'])
    assert.equal(real.status, 45)
    assert.equal(real.result.code, 'simulation_needs_store_file')
  } finally {
    if (holder) holder.kill()
    rmrf(f.dir)
  }
})

test('TC-T26 write or verify exceptions report the record in RESULT (exit 44) and that record rolls back', { skip: !win }, () => {
  const f = fixture()
  try {
    fs.writeFileSync(f.store, json({ [NAME]: 'old' }))
    const w = PS(f.args('-Apply', '-SimulateFailure', 'write'))
    assert.equal(w.status, 44, w.stdout)
    assert.equal(w.result.code, 'write_failed')
    assert.ok(fs.existsSync(w.result.record), 'record kept')
    assert.equal(readStore(f.store)[NAME], 'old')
    const wBack = PS(['-Rollback', '-RecordFile', w.result.record, '-StoreFile', f.store])
    assert.equal(wBack.status, 0)
    assert.equal(wBack.result.already, true)
    const v = PS(f.args('-Apply', '-SimulateFailure', 'verify'))
    assert.equal(v.status, 44, v.stdout)
    assert.equal(v.result.code, 'verify_failed')
    assert.equal(readStore(f.store)[NAME], json(CONFIG), 'the write itself happened')
    const vBack = PS(['-Rollback', '-RecordFile', v.result.record, '-StoreFile', f.store])
    assert.equal(vBack.status, 0, vBack.stdout)
    assert.equal(vBack.result.restored, true)
    assert.equal(readStore(f.store)[NAME], 'old')
  } finally {
    rmrf(f.dir)
  }
})

test('TC-T27 rollback reads the record through one open handle (identity, size and ACL from that handle)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'tools', 'deck-env.ps1'), 'utf8')
  const rollback = src.slice(src.indexOf('# ---------- rollback ----------'), src.indexOf('# ---------- the value'))
  assert.match(rollback, /\[System\.IO\.FileShare\]::Read\b/, 'opened without write/delete sharing')
  assert.match(rollback, /GetFileInformationByHandle|Get-FileIdentity/, 'file identity from the handle')
  assert.match(rollback, /\$stream\.GetAccessControl\(\)/, 'ACL read from the open handle')
  assert.match(rollback, /\$stream\.Length -gt \$RecordMaxBytes/, 'size from the open handle')
  assert.match(rollback, /Test-RecordDir/, 'same folder policy as apply')
  assert.ok(!/ReadAllText\(\$item/.test(rollback), 'no re-open by path after the checks')
})

test('TC-T27 Windows file information matches native offsets and distinguishes real local files', { skip: !win }, () => {
  const dir = tempDir('deck-file-id-')
  try {
    const first = path.join(dir, 'first.json')
    const second = path.join(dir, 'second.json')
    fs.writeFileSync(first, '{}')
    fs.writeFileSync(second, '{}')
    const r = runHelpers(['Get-FileIdentity'], [
      '$first = [IO.File]::OpenRead(' + psLiteral(first) + ')',
      '$same = [IO.File]::OpenRead(' + psLiteral(first) + ')',
      '$other = [IO.File]::OpenRead(' + psLiteral(second) + ')',
      'try {',
      '  $id = Get-FileIdentity $first.SafeFileHandle',
      '  $sameId = Get-FileIdentity $same.SafeFileHandle',
      '  $otherId = Get-FileIdentity $other.SafeFileHandle',
      "  $type = [AIStatusDeck.FileId].GetNestedType('Info', [Reflection.BindingFlags]::NonPublic)",
      "  $offsets = @('Volume','IndexHigh','IndexLow') | ForEach-Object { [Runtime.InteropServices.Marshal]::OffsetOf($type, $_).ToInt32() }",
      '  @{ offsets = @($offsets); valid = ($id -match "^[0-9A-F]{8}:[0-9A-F]{16}$"); stable = ($id -ceq $sameId); distinct = ($id -cne $otherId) } | ConvertTo-Json -Compress',
      '} finally { $first.Dispose(); $same.Dispose(); $other.Dispose() }'
    ].join('\n'))
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(JSON.parse(r.stdout), { offsets: [28, 44, 48], valid: true, stable: true, distinct: true })
  } finally {
    rmrf(dir)
  }
})

test('TC-T30 rollback validates its directory before probing the record file', { skip: !win }, () => {
  const src = fs.readFileSync(path.join(ROOT, 'tools', 'deck-env.ps1'), 'utf8')
  const block = src.slice(src.indexOf('# ---------- rollback ----------'), src.indexOf('# ---------- the value'))
  const guard = block.indexOf('Test-RecordDir (Split-Path -Parent $recordPath)')
  const probe = block.search(/(?:Get-Item|Test-Path) -LiteralPath/)
  const reparse = block.indexOf('[System.IO.FileAttributes]::ReparsePoint')
  const open = block.indexOf('[System.IO.File]::Open(')
  assert.ok(guard >= 0 && probe > guard, 'record leaf is probed only after the local directory check')
  assert.ok(reparse > probe && open > reparse, 'the record leaf reparse check precedes opening its contents')

  const f = fixture()
  try {
    const missing = PS(['-Rollback', '-RecordFile', path.join(f.records, 'missing.json'), '-StoreFile', f.store])
    assert.equal(missing.status, 42, missing.stdout)
    assert.equal(missing.result.code, 'no_record')
    const relative = PS(['-Rollback', '-RecordFile', 'missing.json', '-StoreFile', f.store])
    assert.equal(relative.status, 42, relative.stdout)
    assert.equal(relative.result.code, 'unsafe_record_dir')
    assert.equal(relative.result.reason, 'not_local_path')
    assert.equal(fs.existsSync(f.store), false)
  } finally {
    rmrf(f.dir)
  }
})

test('TC-T31 User apply and rollback share the same lock with different deck paths', { skip: !win }, () => {
  const dir = tempDir('deck-user-lock-')
  try {
    const fixed = path.join(dir, 'fixed')
    const applyDeck = path.join(dir, 'apply-deck')
    const rollbackDeck = path.join(dir, 'rollback-deck')
    for (const folder of [fixed, applyDeck, rollbackDeck]) fs.mkdirSync(folder)
    const lock = path.join(fixed, '.deck-env.lock')
    const r = runHelpers(['Enter-StoreLock'], [
      '$StoreFile = $null; $LockTimeoutMs = 50; $LockName = ".deck-env.lock"',
      'function Get-UserLockDir { ' + psLiteral(fixed) + ' }',
      'function Test-RecordDir { param($Dir) if (-not [IO.Directory]::Exists($Dir)) { "missing" } }',
      'function Out-Result($Result, [int]$Code) { throw "RESULT:$Code" }',
      '$env:LOCALAPPDATA = ' + psLiteral(dir),
      'function Try-Operation($Deck, [bool]$ApplyOperation) {',
      '  $Path = $Deck; $Apply = $ApplyOperation; $Rollback = -not $ApplyOperation',
      '  try { Enter-StoreLock; return 0 }',
      '  catch { if ($_.Exception.Message -eq "RESULT:46") { return 46 }; throw }',
      '  finally { if ($script:lock) { $script:lock.Dispose(); $script:lock = $null } }',
      '}',
      '$holder = [IO.File]::Open(' + psLiteral(lock) + ', "OpenOrCreate", "ReadWrite", "None")',
      'try {',
      '  $a = @(Try-Operation ' + psLiteral(applyDeck) + ' $true)',
      '  $b = @(Try-Operation ' + psLiteral(rollbackDeck) + ' $false)',
      '} finally { $holder.Dispose() }',
      '$c = @(Try-Operation ' + psLiteral(rollbackDeck) + ' $false)',
      '@{ a = $a[-1]; b = $b[-1]; c = $c[-1] } | ConvertTo-Json -Compress'
    ].join('\n'))
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(JSON.parse(r.stdout.trim().split(/\r?\n/).at(-1)), { a: 46, b: 46, c: 0 })
  } finally {
    rmrf(dir)
  }
})

test('TC-T28 a record that would exceed the 16 KiB rollback limit is refused before anything is written', { skip: !win }, () => {
  const f = fixture()
  try {
    const huge = 'p'.repeat(17_000)
    fs.writeFileSync(f.store, json({ [NAME]: huge }))
    const r = PS(f.args('-Apply'))
    assert.equal(r.status, 42, r.stdout)
    assert.equal(r.result.code, 'record_too_large')
    assert.equal(readStore(f.store)[NAME], huge, 'value unchanged')
    assert.deepEqual(fs.readdirSync(f.records), [], 'no record written')
  } finally {
    rmrf(f.dir)
  }
})

test('TC-T29 lock is released in finally (same process runs again), early read/record errors return RESULT', { skip: !win }, () => {
  const f = fixture()
  try {
    fs.writeFileSync(f.store, json({ [NAME]: 'old' }))
    const script = path.join(ROOT, 'tools', 'deck-env.ps1')
    const q = (p) => `'${p.replace(/'/g, "''")}'`
    const cfg = json(CONFIG).replace(/'/g, "''")
    const cmd = [
      `$a = & ${q(script)} -Configuration '${cfg}' -StoreFile ${q(f.store)} -RecordDir ${q(f.records)} -Apply; 'A=' + $LASTEXITCODE`,
      `$rec = (($a[-1] -replace '^RESULT ', '') | ConvertFrom-Json).record`,
      `& ${q(script)} -Rollback -RecordFile $rec -StoreFile ${q(f.store)} | Out-Null; 'B=' + $LASTEXITCODE`,
      `& ${q(script)} -Configuration '${cfg}' -StoreFile ${q(f.store)} -RecordDir ${q(f.records)} -Apply -LockTimeoutMs 300 | Out-Null; 'C=' + $LASTEXITCODE`
    ].join('; ')
    const same = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', cmd], { encoding: 'utf8', windowsHide: true, timeout: 60_000 })
    assert.match(same.stdout, /A=0/, same.stdout + same.stderr)
    assert.match(same.stdout, /B=0/, 'rollback in the same process is not blocked by a leaked lock')
    assert.match(same.stdout, /C=0/, 'apply again in the same process')
    fs.writeFileSync(f.store, json({ [NAME]: 'old' }))
    for (const [sim, code, withRecord] of [['read', 'read_failed', false], ['record', 'record_failed', false], ['reread', 'read_failed', true]]) {
      const before = fs.readdirSync(f.records).length
      const r = PS(f.args('-Apply', '-SimulateFailure', sim))
      assert.equal(r.status, 44, `${sim}: ${r.stdout}`)
      assert.equal(r.result.code, code, sim)
      assert.equal(readStore(f.store)[NAME], 'old', `${sim}: value unchanged`)
      if (withRecord) assert.ok(fs.existsSync(r.result.record), 'the record is named and kept')
      else assert.equal(fs.readdirSync(f.records).length, before, `${sim}: no new record`)
    }
  } finally {
    rmrf(f.dir)
  }
})
