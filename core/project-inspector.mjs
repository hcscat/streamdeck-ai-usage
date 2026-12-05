// Delivery of the project list to the open Property Inspector (reviews M5 and 2/Major 4). SDK-free,
// unit-tested (TC-I10..I13).
//
// @elgato/streamdeck 3.x sends `sendToPropertyInspector` to whatever action `streamDeck.ui.action` names at
// the moment of the call, and that changes on its own `propertyInspectorDidAppear`. So the channel:
//   - serves exactly one target, the inspector that is shown (`visible`), changed ONLY by appear/disappear;
//   - keeps getProjects requests per key (`pendingIds`): a late request from a key that is not shown never
//     moves the target, it waits until that key's inspector is shown again;
//   - only sends while the SDK's current inspector (`activeId()`) is the shown one, and calls `send`
//     synchronously right after that check, so a list built for key A never reaches key B's inspector;
//   - counts a generation on every appear/disappear, and records the sent list only when the send succeeded
//     AND no switch happened meanwhile (a late or failed send leaves the cache empty).
import { PROJECT_SOURCE_EVENT } from './project-settings.mjs'

/** @typedef {import('./project-settings.mjs').ProjectItem} ProjectItem */

/**
 * @param {{send: (payload: {event: string, items: ProjectItem[]}) => Promise<void>, activeId: () => string | null | undefined, onError?: (e: unknown) => void}} deps
 */
export function createInspectorChannel({ send, activeId, onError = () => {} }) {
  let visible = null
  let generation = 0
  let sentJson = null
  const pendingIds = new Map() // key -> request count, so a request that arrives mid-send stays pending

  return {
    /** propertyInspectorDidAppear for a project key: the only way to choose the target. */
    appear(id) {
      if (visible === id) return
      visible = id
      generation++
      sentJson = null
    },
    /** propertyInspectorDidDisappear (or the key went away): its pending request is moot. */
    disappear(id) {
      pendingIds.delete(id)
      if (visible !== id) return
      visible = null
      generation++
      sentJson = null
    },
    /** sendToPlugin {event: getProjects}: answered (even if unchanged) once that key's inspector is shown. */
    request(id) {
      pendingIds.set(id, (pendingIds.get(id) ?? 0) + 1)
    },
    /**
     * Sends the shown inspector's list when it has a pending request or the list changed.
     * @param {(id: string) => ProjectItem[]} itemsFor
     * @returns {Promise<'idle'|'not_active'|'unchanged'|'sent'|'stale'|'failed'>}
     */
    async push(itemsFor) {
      const id = visible
      if (!id) return 'idle'
      if (activeId() !== id) return 'not_active'
      const items = itemsFor(id)
      const json = JSON.stringify(items)
      if (!pendingIds.has(id) && json === sentJson) return 'unchanged'
      const gen = generation
      const asked = pendingIds.get(id)
      let delivery
      try {
        delivery = send({ event: PROJECT_SOURCE_EVENT, items }) // same tick as the activeId() check
      } catch (e) {
        onError(e)
        return 'failed'
      }
      try {
        await delivery
      } catch (e) {
        onError(e)
        return 'failed'
      }
      if (gen !== generation || visible !== id) return 'stale'
      sentJson = json
      if (pendingIds.get(id) === asked) pendingIds.delete(id)
      return 'sent'
    },
    state: () => ({ visible, generation, pending: [...pendingIds.keys()], cached: sentJson !== null })
  }
}
