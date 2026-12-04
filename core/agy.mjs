// Gemini usage from the quota snapshot that local.agy-usage's statusLine mirror writes.
// Only the Gemini pool is used: `gemini-5h` and `gemini-weekly`. The shared Claude/GPT pool
// (`3p-*`) and unclassified buckets are ignored. Unused pools report reset 1970-01-01 -> "no value".
// The snapshot has one capture time, shared by both windows.
import path from 'node:path'
import { approvedLocalRoot, readJsonSafe, readJsonSafeAsync } from './atomic-file.mjs'
import { normalizeWindows, toEpochMs } from './usage.mjs'

export const AGY_BUCKETS = Object.freeze({ '5h': 'gemini-5h', '7d': 'gemini-weekly' })
const SNAPSHOT_MAX_BYTES = 64 * 1024

/** The snapshot file and its trusted root (the mirror folder). */
export function agyLocation(env = process.env) {
  const dir = approvedLocalRoot('gemini', env)
  return { file: dir ? path.join(dir, 'quota-snapshot.json') : null, root: dir }
}
export const defaultAgySnapshotPath = (env = process.env) => agyLocation(env).file

function bucketToRaw(bucket, capturedAt) {
  if (!bucket || typeof bucket !== 'object') return null
  if (bucket.disabled === true) return { disabled: true }
  const f = bucket.remaining_fraction
  const used = typeof f === 'number' && Number.isFinite(f) ? (1 - Math.min(1, Math.max(0, f))) * 100 : null
  return { used_pct: used, resets_at: toEpochMs(bucket.reset_time), captured_at: capturedAt }
}

/** Raw (un-normalized) windows from a parsed snapshot. */
export function agyWindowsFromSnapshot(snap) {
  const capturedAt = toEpochMs(snap?.captured_at)
  const quota = snap && typeof snap.quota === 'object' && snap.quota ? snap.quota : {}
  const own = (k) => (Object.prototype.hasOwnProperty.call(quota, k) ? quota[k] : null)
  return { '5h': bucketToRaw(own(AGY_BUCKETS['5h']), capturedAt), '7d': bucketToRaw(own(AGY_BUCKETS['7d']), capturedAt) }
}

const empty = () => ({ '5h': null, '7d': null })
const noData = (error, now) => ({ provider: 'gemini', error, raws: empty(), windows: normalizeWindows(null, now) })

function normalizeSnapshot(snap, now) {
  if (snap.schema !== 1) return noData('schema_mismatch', now)
  const raws = agyWindowsFromSnapshot(snap)
  return { provider: 'gemini', raws, windows: normalizeWindows(raws, now) }
}

export async function readApprovedAgyUsage(env, now) {
  const { file, root } = agyLocation(env)
  if (!file) return noData('unapproved_root', now)
  const r = await readJsonSafeAsync(file, { maxBytes: SNAPSHOT_MAX_BYTES, root })
  return r.ok ? normalizeSnapshot(r.value, now) : noData(r.code, now)
}

/**
 * @param {string|null} file  snapshot path (ignored when `opts.snapshot` is given)
 * @param {number} now
 * @param {{snapshot?: object, root?: string}} [opts]
 */
export function readAgyUsage(file, now, opts = {}) {
  let snap = opts.snapshot
  if (!snap) {
    const r = readJsonSafe(file, { maxBytes: SNAPSHOT_MAX_BYTES, root: opts.root })
    if (!r.ok) return noData(r.code, now)
    snap = r.value
  }
  return normalizeSnapshot(snap, now)
}
