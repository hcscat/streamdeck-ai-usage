// The deck folder (<LOCALAPPDATA>\AIStatusDeck) where the Claude statusLine mirror writes
// claude-usage.json. The Stream Deck plugin is the only component that creates it, and only when a
// Claude key needs it (first willAppear of a Claude key, or the Property Inspector switching a key to
// Claude): createDeckDirGuard runs ensureTrustedDir (one non-recursive mkdir of the last component
// below a checked parent) until it succeeds once. Without an approved deck root (LOCALAPPDATA
// missing or unsafe, AI_STATUS_DECK_LOCAL_ROOTS broken or naming another folder) nothing is created.
import fs from 'node:fs'
import { approvedLocalRoot, ensureTrustedDir } from './atomic-file.mjs'

/** The approved deck location: `<LOCALAPPDATA>\AIStatusDeck` or its verified volume GUID alias. */
export function deckLocation(env = process.env) {
  const dir = approvedLocalRoot('deck', env)
  return { dir, root: dir }
}
export const defaultDeckDir = (env = process.env) => deckLocation(env).dir

/**
 * @param {{env?: Record<string, string | undefined>, fs?: object, ensure?: typeof ensureTrustedDir}} [opts]
 * @returns {{onClaudeKey(): {ok: true, created: boolean} | {ok: false, code: string}, done(): boolean}}
 */
export function createDeckDirGuard({ env = process.env, fs: fsImpl = fs, ensure = ensureTrustedDir } = {}) {
  let success = null
  return {
    onClaudeKey() {
      if (success) return success
      let dir = null
      try {
        dir = deckLocation(env).dir
      } catch {
        dir = null
      }
      if (!dir) return { ok: false, code: 'no_deck_root' }
      let r
      try {
        r = ensure(dir, fsImpl, { env })
      } catch {
        r = { ok: false, code: 'exception' }
      }
      if (r && r.ok) success = { ok: true, created: Boolean(r.created) }
      return r && r.ok ? { ok: true, created: Boolean(r.created) } : { ok: false, code: typeof r?.code === 'string' ? r.code : 'error' }
    },
    done: () => success !== null
  }
}
