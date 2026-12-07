// Test helpers. Temp directories live under the Windows temp folder (%TEMP%, on the system drive): the
// boundary refuses drive letters other than the Windows system drive before any I/O (TC-Z18), so a
// repository on another drive cannot hold fixtures. Every test removes its folder in `finally`.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TMP_ROOT = fs.realpathSync.native(os.tmpdir())
const fixtureVolumes = new Map()

export function fixtureVolumePath(file) {
  if (process.platform !== 'win32') return file
  const letter = file[0].toUpperCase()
  if (!fixtureVolumes.has(letter)) {
    if (!/^[A-Z]$/.test(letter)) throw new Error('fixture needs a drive-letter path')
    const result = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "(Get-Volume -DriveLetter '" + letter + "' | Where-Object DriveType -eq Fixed).Path"
    ], { encoding: 'utf8', windowsHide: true }).trim()
    if (!/^\\\\\?\\Volume\{[0-9a-f-]+\}\\$/i.test(result)) throw new Error('fixture volume not available')
    fixtureVolumes.set(letter, result)
  }
  return fixtureVolumes.get(letter) + file.slice(3)
}

export function tempDir(prefix = 't-') {
  return fs.mkdtempSync(path.join(TMP_ROOT, `aisd-${prefix}`))
}

/**
 * Old location (<repo>/.tmp, git-ignored) for PowerShell tool tests that never go through the Node
 * boundary and copy scripts next to tools/ (relative -File paths, ACL backup/restore fixtures).
 */
export function repoTempDir(prefix = 't-') {
  const base = path.join(ROOT, '.tmp')
  fs.mkdirSync(base, { recursive: true })
  return fs.mkdtempSync(path.join(base, prefix))
}

export function rmrf(dir) {
  fs.rmSync(dir, { recursive: true, force: true })
}

export const MIN = 60_000
export const HOUR = 60 * MIN
export const DAY = 24 * HOUR

/** Every key name anywhere in a JSON value (for "no sensitive field" assertions). */
export function allKeys(value, out = new Set()) {
  if (Array.isArray(value)) for (const v of value) allKeys(v, out)
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      out.add(k)
      allKeys(v, out)
    }
  }
  return out
}

export const SENSITIVE_KEYS = [
  'credits',
  'balance',
  'plan_type',
  'session_id',
  'sessionId',
  'transcript_path',
  'cwd',
  'path',
  'title',
  'task',
  'prompt',
  'message',
  'email',
  'token',
  'used_usd',
  'limit_usd',
  'spend_limit',
  'workspace_id',
  'branch',
  'creator_account_id',
  'account_id'
]

export function assertNoSensitiveKeys(assert, value, extraAllowed = []) {
  const keys = allKeys(value)
  for (const k of SENSITIVE_KEYS) {
    if (extraAllowed.includes(k)) continue
    assert.ok(!keys.has(k), `sensitive key "${k}" must not appear`)
  }
}

/** Every string value anywhere in a JSON value. */
export function allStrings(value, out = []) {
  if (typeof value === 'string') out.push(value)
  else if (Array.isArray(value)) for (const v of value) allStrings(v, out)
  else if (value && typeof value === 'object') for (const v of Object.values(value)) allStrings(v, out)
  return out
}

/** Drive paths, UNC/device paths and POSIX absolute/home paths. */
export const PATH_LIKE = /[A-Za-z]:[\\/]|\\\\|\/\/|^\/|\/Users\/|\/home\//

export function assertNoPathValues(assert, value) {
  for (const s of allStrings(value)) assert.ok(!PATH_LIKE.test(s), `path-like value: ${JSON.stringify(s)}`)
}

export async function until(check, ms = 4000, step = 20) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await check()) return true
    await new Promise((r) => setTimeout(r, step))
  }
  return check()
}

/** An fs stand-in that records every access and fails it: proves a path was refused before any I/O. */
export function spyFs() {
  const calls = []
  const fail = (name) => {
    const fn = (...args) => {
      calls.push(name)
      throw Object.assign(new Error(`fs.${name} must not be called`), { code: 'SPY_TOUCHED' })
    }
    fn.native = fn
    return fn
  }
  const target = {}
  const proxy = new Proxy(target, { get: (_t, k) => (k === 'calls' ? calls : typeof k === 'string' ? fail(k) : undefined) })
  return proxy
}

/** Width and height of a PNG from its IHDR chunk. */
export function pngSize(file) {
  const b = fs.readFileSync(file)
  assertPng(b, file)
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) }
}
function assertPng(b, file) {
  if (b.length < 24 || b.readUInt32BE(0) !== 0x89504e47) throw new Error(`${file} is not a PNG`)
}
