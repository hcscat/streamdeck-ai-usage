// Key image delivery for the Stream Deck plugin, kept SDK-free so it can be tested in Node.
//
// createKeyPainter: per-key serialized setImage; the render hash is recorded only after setImage
//   resolved, so a failed send is retried on the next paint; identical hashes are skipped;
//   forget(id) on willDisappear drops the cached hash and starts a new generation for the key, so a
//   send that was in flight and finishes later can never record its (now stale) hash. Never rejects.
// createSerialRunner: wraps an async job so calls never overlap; calls arriving while it runs are
//   coalesced into one more run; errors go to `onError` and never become unhandled rejections.

/**
 * @param {{setImage: (id: string, svg: string) => Promise<unknown>, onError?: (e: unknown, id: string) => void}} io
 */
export function createKeyPainter({ setImage, onError = () => {} }) {
  const hashes = new Map()
  const queues = new Map() // id -> promise of the paint in flight
  const latest = new Map() // id -> newest image requested
  const gens = new Map() // id -> generation, bumped by forget()
  let errors = 0

  async function deliver(id) {
    for (;;) {
      const img = latest.get(id)
      latest.delete(id)
      if (!img) return false
      if (hashes.get(id) === img.hash) {
        if (!latest.has(id)) return false
        continue
      }
      const gen = gens.get(id) ?? 0
      try {
        await setImage(id, img.svg)
        if ((gens.get(id) ?? 0) !== gen) {
          // forgotten while in flight: the key may be gone or showing something else now
          if (!latest.has(id)) return false
          continue
        }
        hashes.set(id, img.hash)
        if (!latest.has(id)) return true
      } catch (e) {
        errors++
        hashes.delete(id)
        try {
          onError(e, id)
        } catch {
          // ignore
        }
        if (!latest.has(id)) return false
      }
    }
  }

  return {
    /** @returns {Promise<boolean>} true when this call ended with a successful setImage */
    paint(id, img) {
      latest.set(id, img)
      const prev = queues.get(id)
      const next = (prev ?? Promise.resolve(false)).then(() => deliver(id)).catch(() => false)
      queues.set(id, next)
      next.finally(() => {
        if (queues.get(id) === next) queues.delete(id)
      })
      return next
    },
    forget(id) {
      hashes.delete(id)
      latest.delete(id)
      gens.set(id, (gens.get(id) ?? 0) + 1)
    },
    lastHash: (id) => hashes.get(id),
    size: () => hashes.size,
    errors: () => errors
  }
}

/**
 * @param {() => Promise<unknown>} job
 * @param {(e: Error) => void} [onError]
 * @returns {() => Promise<void>}
 */
export function createSerialRunner(job, onError = () => {}) {
  let running = null
  let again = false
  return function run() {
    if (running) {
      again = true
      return running
    }
    running = (async () => {
      do {
        again = false
        try {
          await job()
        } catch (e) {
          try {
            onError(e)
          } catch {
            // ignore
          }
        }
      } while (again)
    })().finally(() => {
      running = null
    })
    return running
  }
}
