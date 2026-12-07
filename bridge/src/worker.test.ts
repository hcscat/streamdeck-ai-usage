// TC-B02..B16: the bridge worker under Orca's mock host (orca plugin test bridge).
// LOCALAPPDATA is pointed at a folder whose parent does not exist for the whole file, so a worker that
// falls back to the zero-config default can never touch the real %LOCALAPPDATA%\AIStatusDeck.
// Temp folders live under %TEMP% (the Windows system drive): other drive letters are refused (TC-Z18).
import { afterEach, assert, hostError, mockHost, mountWorker, test } from 'orca/testing'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import * as main from './worker.mjs'
import { opaqueKey, HEARTBEAT_MS } from './deck-state.mjs'

const TMP = fs.realpathSync.native(os.tmpdir())
const drive = TMP[0].toUpperCase()
const fixtureVolume = process.platform === 'win32' && /^[A-Z]$/.test(drive)
  ? execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "(Get-Volume -DriveLetter '" + drive + "' | Where-Object DriveType -eq Fixed).Path"], { encoding: 'utf8', windowsHide: true }).trim()
  : ''
const CAPS = ['workspace:read', 'agent:read']
const SAFE_LOCALAPPDATA = path.join(TMP, `aisd-no-localappdata-${process.pid}`, 'missing')
process.env.LOCALAPPDATA = SAFE_LOCALAPPDATA
let dirs: string[] = []

/** Explicit (volume GUID) deck root; LOCALAPPDATA = its parent, so it is the default deck folder (TC-Z25). */
function outDir(create = true) {
  const base = fs.mkdtempSync(path.join(TMP, 'aisd-bridge-'))
  dirs.push(base)
  const dir = path.join(base, 'AIStatusDeck')
  if (create) fs.mkdirSync(dir)
  const configured = process.platform === 'win32' ? fixtureVolume + dir.slice(3) : dir
  process.env.AI_STATUS_DECK_LOCAL_ROOTS = JSON.stringify({ schema: 1, deck: configured })
  process.env.LOCALAPPDATA = base
  return dir
}

const now = Date.now()
const ws = (id: string, state: string | null, hostId: string | null = 'local', unread = false) => ({
  id,
  kind: 'worktree',
  name: `name-${id}`,
  project: 'repo',
  projectId: 'p1',
  path: `C:\\private\\${id}`,
  branch: 'main',
  hostId,
  ...(state ? { status: { state, unread, terminalCount: 1, lastActivityAt: now - 1000 } } : {})
})
const agent = (state: string, over: Record<string, unknown> = {}) => ({ terminalId: 't1', title: 'secret prompt', agent: 'claude', state, stateStartedAt: now - 5000, sessionId: 's', task: null, ...over })

type Agents = (p: { workspaceId?: string }) => unknown
function host(agentsFor: Agents, workspaces: unknown = [ws('a', 'working'), ws('b', 'done', 'local', true), ws('r', 'working', 'runtime:example-remote')], extra: Record<string, unknown> = {}) {
  return mockHost({
    capabilities: CAPS,
    results: {
      'workspace.list': typeof workspaces === 'function' ? workspaces : { workspaces, truncated: false, ...extra },
      'agents.list': (p: { workspaceId?: string }) => agentsFor(p),
      'statusBar.update': { ok: true }
    }
  })
}

const readState = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'))
async function until(check: () => boolean, ms = 3000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (check()) return true
    await new Promise((r) => setTimeout(r, 20))
  }
  return check()
}

/** Zero-config run: no AI_STATUS_DECK_LOCAL_ROOTS (or the given raw value) and LOCALAPPDATA = `local`. */
function zeroConfig(local: string | undefined, rawRoots?: string) {
  if (rawRoots === undefined) delete process.env.AI_STATUS_DECK_LOCAL_ROOTS
  else process.env.AI_STATUS_DECK_LOCAL_ROOTS = rawRoots
  if (local === undefined) delete process.env.LOCALAPPDATA
  else process.env.LOCALAPPDATA = local
}
function tempBase() {
  const base = fs.mkdtempSync(path.join(TMP, 'aisd-bridge-'))
  dirs.push(base)
  return base
}

afterEach(() => {
  delete process.env.AI_STATUS_DECK_LOCAL_ROOTS
  process.env.LOCALAPPDATA = SAFE_LOCALAPPDATA
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true })
  dirs = []
})

test('TC-B02 activation writes state.json for local workspaces only, opaque keys, status bar updated, no refusals', async () => {
  const dir = outDir()
  const worker = await mountWorker(main, { host: host((p) => ({ agents: p.workspaceId === 'a' ? [agent('working')] : [agent('done')] })) })
  try {
    assert.ok(await until(() => fs.existsSync(path.join(dir, 'state.json'))))
    const st = readState(dir)
    assert.equal(st.schema, 1)
    assert.equal(st.kind, 'ai-status-deck/state')
    assert.deepEqual(st.projects.map((p: { key: string }) => p.key), [opaqueKey('local', 'a'), opaqueKey('local', 'b')])
    assert.equal(st.projects[0].deck_state, 'working')
    assert.equal(st.projects[1].deck_state, 'done_unread')
    const text = JSON.stringify(st)
    for (const leak of ['private', 'secret prompt', '"path"', '"title"', 'sessionId', '"workspace_id"', '"branch"', '"main"']) assert.ok(!text.includes(leak), leak)
    const calls = worker.host.callsOf('agents.list').map((c) => (c as { workspaceId: string }).workspaceId)
    assert.deepEqual(calls, ['a', 'b'], 'agents.list is asked per local workspace only')
    const bar = worker.host.callsOf('statusBar.update').at(-1) as { id: string; text: string; tone: string }
    assert.equal(bar.id, 'ai-status-bridge')
    assert.equal(bar.text, '◧ Deck 2')
    assert.equal(bar.tone, 'accent')
    assert.deepEqual(worker.refusals, [])
    assert.deepEqual(fs.readdirSync(dir), ['state.json'])
    assert.equal(main.REFRESH_MS, HEARTBEAT_MS)
  } finally {
    await worker.deactivate()
  }
})

test('TC-B03 waiting -> attention; failure event remembered with terminal, session and time', async () => {
  const dir = outDir()
  let mode = 'working'
  const worker = await mountWorker(main, { host: host((p) => ({ agents: p.workspaceId === 'a' ? [agent(mode, { terminalId: 't1', sessionId: 's-1' })] : [] })) })
  try {
    assert.ok(await until(() => fs.existsSync(path.join(dir, 'state.json'))))
    mode = 'waiting'
    await worker.emit('agent.status.changed', { workspaceId: 'a', workspaceListId: 'a', paneKey: 'tab:1', terminalId: 't1', state: 'waiting', receivedAt: Date.now() })
    assert.ok(await until(() => readState(dir).projects[0].deck_state === 'attention'), JSON.stringify(readState(dir).projects[0]))
    assert.equal(readState(dir).projects[0].counts.attention, 1)
    assert.equal((worker.host.callsOf('statusBar.update').at(-1) as { tone: string }).tone, 'warning')

    mode = 'done'
    const startedAt = Date.now()
    await worker.emit('agent.status.changed', {
      workspaceId: 'a',
      workspaceListId: 'a',
      paneKey: 'tab:1',
      terminalId: 't1',
      sessionId: 's-1',
      state: 'done',
      receivedAt: Date.now(),
      mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: startedAt }
    })
    assert.ok(await until(() => readState(dir).projects[0].deck_state === 'failure'))
    const f = main.__debugState()?.failures?.['tab:1']
    assert.deepEqual(f, { ws: 'a', terminalId: 't1', sessionId: 's-1', at: startedAt })
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
  }
})

test('TC-B04 agents.list rejection falls back to workspace status; no status and no roster -> unknown', async () => {
  const dir = outDir()
  const worker = await mountWorker(main, {
    host: host(() => {
      throw hostError('invalid_params', 'no workspace has it C:\\private\\a')
    }, [ws('a', 'permission'), ws('b', 'working'), ws('c', null)])
  })
  try {
    assert.ok(await until(() => fs.existsSync(path.join(dir, 'state.json'))))
    const st = readState(dir)
    assert.deepEqual(st.projects.map((p: { deck_state: string }) => p.deck_state), ['attention', 'working', 'unknown'])
    assert.equal(st.projects[0].agents_source, 'workspace_status')
    assert.equal(st.projects[2].agents_source, 'none')
    assert.equal(st.bridge.agents_list_failed, 3)
    const out = (await worker.command('ai-status-bridge.refresh')) as string
    assert.match(out, /agents\.list 성공 0 \/ 실패 3/)
    assert.ok(!out.includes('private') && !worker.logs.join('\n').includes('private'), 'raw error messages never reach the tooltip or log')
  } finally {
    await worker.deactivate()
  }
})

test('TC-B05 (changed) no configuration and no LOCALAPPDATA: dry run, nothing created; deactivate disarms timers', async () => {
  const base = tempBase()
  zeroConfig(undefined)
  assert.equal(main.deckDir(), null)
  const worker = await mountWorker(main, { host: host(() => ({ agents: [] })) })
  try {
    const out = (await worker.command('ai-status-bridge.refresh')) as string
    assert.match(out, /dry_run_no_folder/)
    assert.deepEqual(fs.readdirSync(base), [])
    assert.equal(main.__debugState()?.timer, true)
  } finally {
    await worker.deactivate()
  }
  assert.equal(main.__debugState(), null)
})

test('TC-B10 approved (volume GUID) root whose last folder is missing: the bridge creates that one folder and writes only state.json', async () => {
  const dir = outDir(false)
  assert.ok(!fs.existsSync(dir))
  const worker = await mountWorker(main, { host: host(() => ({ agents: [] })) })
  try {
    assert.ok(await until(() => fs.existsSync(path.join(dir, 'state.json'))))
    assert.deepEqual(fs.readdirSync(dir), ['state.json'])
    const out = (await worker.command('ai-status-bridge.refresh')) as string
    assert.match(out, /state\.json 기록됨/)
  } finally {
    await worker.deactivate()
  }
})

test('TC-B11 zero-config: no AI_STATUS_DECK_LOCAL_ROOTS -> <LOCALAPPDATA>\\AIStatusDeck is created and state.json written', async () => {
  const base = tempBase()
  zeroConfig(base)
  const dir = path.join(base, 'AIStatusDeck')
  assert.equal(main.deckDir(), dir, 'default deck root (guard: never the real LOCALAPPDATA)')
  const worker = await mountWorker(main, { host: host((p) => ({ agents: p.workspaceId === 'a' ? [agent('working')] : [] })) })
  try {
    assert.ok(await until(() => fs.existsSync(path.join(dir, 'state.json'))))
    assert.deepEqual(fs.readdirSync(base), ['AIStatusDeck'])
    assert.deepEqual(fs.readdirSync(dir), ['state.json'])
    assert.equal(readState(dir).projects[0].deck_state, 'working')
    assert.ok(!worker.logs.join('\n').includes(base), 'no local path in the log')
  } finally {
    await worker.deactivate()
  }
})

test('TC-B12 zero-config with a missing LOCALAPPDATA folder: create_parent_missing, nothing created, worker keeps running', async () => {
  const base = tempBase()
  zeroConfig(path.join(base, 'Local'))
  const worker = await mountWorker(main, { host: host(() => ({ agents: [] })) })
  try {
    const out = (await worker.command('ai-status-bridge.refresh')) as string
    assert.match(out, /create_parent_missing/)
    assert.deepEqual(fs.readdirSync(base), [])
    assert.equal(main.__debugState()?.timer, true)
  } finally {
    await worker.deactivate()
  }
})

test('TC-B13 a broken AI_STATUS_DECK_LOCAL_ROOTS is fail-closed: no fallback to LOCALAPPDATA', async () => {
  const base = tempBase()
  zeroConfig(base, '{"schema":1,"deck":')
  assert.equal(main.deckDir(), null)
  const worker = await mountWorker(main, { host: host(() => ({ agents: [] })) })
  try {
    const out = (await worker.command('ai-status-bridge.refresh')) as string
    assert.match(out, /dry_run_no_folder/)
    assert.deepEqual(fs.readdirSync(base), [])
  } finally {
    await worker.deactivate()
  }
})

test('TC-B14 zero-config with LOCALAPPDATA behind a junction: reparse_point, nothing created', async () => {
  const base = tempBase()
  const real = path.join(base, 'real')
  fs.mkdirSync(real)
  const link = path.join(base, 'Local')
  fs.symlinkSync(real, link, 'junction')
  zeroConfig(link)
  const worker = await mountWorker(main, { host: host(() => ({ agents: [] })) })
  try {
    const out = (await worker.command('ai-status-bridge.refresh')) as string
    assert.match(out, /state\.json 미기록 \(reparse_point\)/)
    assert.deepEqual(fs.readdirSync(real), [])
  } finally {
    await worker.deactivate()
  }
})

/** Orca 1.4.x plugin host allowlist (`ktc`): the worker process gets only these variables. */
const ORCA_HOST_ENV = 'PATH.HOME.USERPROFILE.USER.LOGNAME.USERNAME.LANG.LC_ALL.LC_CTYPE.TZ.TMPDIR.TEMP.TMP.XDG_RUNTIME_DIR.DBUS_SESSION_BUS_ADDRESS.SSH_AUTH_SOCK.SYSTEMROOT.SYSTEMDRIVE.WINDIR.COMSPEC.PATHEXT.PROCESSOR_ARCHITECTURE.NUMBER_OF_PROCESSORS.APPDATA.LOCALAPPDATA.ORCA_USER_DATA_PATH.NODE_EXTRA_CA_CERTS.NODE_USE_SYSTEM_CA.SSL_CERT_FILE.SSL_CERT_DIR'.split('.')

test('TC-B15 Orca host reduced environment (allowlisted variables only): <LOCALAPPDATA>\AIStatusDeck is created and state.json written', async () => {
  const base = tempBase()
  const saved = { ...process.env }
  const upper = new Map(Object.entries(saved).map(([k, v]) => [k.toUpperCase(), v]))
  for (const k of Object.keys(process.env)) delete process.env[k]
  for (const k of ORCA_HOST_ENV) {
    const v = upper.get(k)
    if (typeof v === 'string') process.env[k === 'SYSTEMROOT' ? 'SystemRoot' : k] = v
  }
  process.env.GIT_TERMINAL_PROMPT = '0'
  process.env.ELECTRON_RUN_AS_NODE = '1'
  process.env.LOCALAPPDATA = base
  const dir = path.join(base, 'AIStatusDeck')
  try {
    assert.equal(ORCA_HOST_ENV.length, 30)
    assert.equal(process.env.AI_STATUS_DECK_LOCAL_ROOTS, undefined)
    assert.equal(main.deckDir(), dir)
    const worker = await mountWorker(main, { host: host(() => ({ agents: [] })) })
    try {
      assert.ok(await until(() => fs.existsSync(path.join(dir, 'state.json'))))
      assert.deepEqual(fs.readdirSync(dir), ['state.json'])
    } finally {
      await worker.deactivate()
    }
  } finally {
    for (const k of Object.keys(process.env)) delete process.env[k]
    Object.assign(process.env, saved)
  }
})

test('TC-B16 an explicit deck other than <LOCALAPPDATA>\\AIStatusDeck: deck_not_default, nothing created anywhere', async () => {
  const dir = outDir(false)
  const base = path.dirname(dir)
  process.env.LOCALAPPDATA = path.join(base, 'Local')
  fs.mkdirSync(process.env.LOCALAPPDATA)
  assert.equal(main.deckDir(), null)
  const worker = await mountWorker(main, { host: host(() => ({ agents: [] })) })
  try {
    const out = (await worker.command('ai-status-bridge.refresh')) as string
    assert.match(out, /state\.json 미기록 \(deck_not_default\)/)
    assert.deepEqual(fs.readdirSync(base), ['Local'])
    assert.deepEqual(fs.readdirSync(process.env.LOCALAPPDATA), [])
  } finally {
    await worker.deactivate()
  }
})

test('TC-B06 a failure whose pane left the roster (or got a new session) is cleared on the next refresh', async () => {
  const dir = outDir()
  let roster: unknown[] = [agent('done', { terminalId: 't1', sessionId: 's-1' })]
  const worker = await mountWorker(main, { host: host((p) => ({ agents: p.workspaceId === 'a' ? roster : [] }), [ws('a', 'done')]) })
  try {
    assert.ok(await until(() => fs.existsSync(path.join(dir, 'state.json'))))
    await worker.emit('agent.status.changed', { workspaceId: 'a', workspaceListId: 'a', paneKey: 'tab:1', terminalId: 't1', sessionId: 's-1', state: 'done', receivedAt: Date.now(), mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: now - 5000 } })
    assert.ok(await until(() => readState(dir).projects[0].deck_state === 'failure'))
    roster = [] // pane closed
    await worker.command('ai-status-bridge.refresh')
    assert.equal(readState(dir).projects[0].deck_state, 'done')
    assert.deepEqual(main.__debugState()?.failures, {})
  } finally {
    await worker.deactivate()
  }
})

test('TC-B07 deactivate disposes event/command/handler registrations; a pending debounce never writes afterwards', async () => {
  const dir = outDir()
  const worker = await mountWorker(main, { host: host(() => ({ agents: [] })) })
  assert.ok(await until(() => fs.existsSync(path.join(dir, 'state.json'))))
  const st = main.__debugState()
  assert.ok(st && st.disposables >= 4, `registrations tracked: ${st?.disposables}`)
  await worker.emit('agent.status.changed', { workspaceId: 'a', workspaceListId: 'a', paneKey: 'tab:9', state: 'working', receivedAt: Date.now() })
  fs.rmSync(path.join(dir, 'state.json'))
  await worker.deactivate()
  assert.equal(main.__debugState(), null)
  await new Promise((r) => setTimeout(r, 400))
  assert.equal(fs.existsSync(path.join(dir, 'state.json')), false, 'no write after deactivate')
  const callsAfter = worker.host.callsOf('agents.list').length
  await new Promise((r) => setTimeout(r, 300))
  assert.equal(worker.host.callsOf('agents.list').length, callsAfter)
})

test('TC-B08 workspace.list failure: heartbeat not refreshed (Stream Deck shows disconnected), code-only status', async () => {
  const dir = outDir()
  let fail = false
  const worker = await mountWorker(main, {
    host: host(
      () => ({ agents: [] }),
      () => {
        if (fail) throw hostError('timeout', 'slow host at C:\\private\\x')
        return { workspaces: [ws('a', 'working')], truncated: false }
      }
    )
  })
  try {
    assert.ok(await until(() => fs.existsSync(path.join(dir, 'state.json'))))
    const hb = readState(dir).heartbeat_at
    fail = true
    await new Promise((r) => setTimeout(r, 5))
    const out = (await worker.command('ai-status-bridge.refresh')) as string
    assert.equal(readState(dir).heartbeat_at, hb, 'state.json left as it was')
    assert.match(out, /◧ Deck !/)
    assert.match(out, /timeout/)
    assert.ok(!out.includes('private') && !worker.logs.join('\n').includes('private'))
    assert.equal((worker.host.callsOf('statusBar.update').at(-1) as { tone: string }).tone, 'danger')
  } finally {
    await worker.deactivate()
  }
})

test('TC-B09 truncation flags from workspace.list reach state.json', async () => {
  const dir = outDir()
  const worker = await mountWorker(main, { host: host(() => ({ agents: [] }), [ws('a', 'working')], { truncated: true, statusTruncated: true }) })
  try {
    assert.ok(await until(() => fs.existsSync(path.join(dir, 'state.json'))))
    const st = readState(dir)
    assert.equal(st.bridge.list_truncated, true)
    assert.equal(st.bridge.status_truncated, true)
  } finally {
    await worker.deactivate()
  }
})
