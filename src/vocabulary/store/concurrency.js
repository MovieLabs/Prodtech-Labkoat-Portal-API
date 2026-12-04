/**
 * Refusing a stale write to one of the vocabulary's collections, and replacing a document only if
 * nobody has changed it since it was read. The rules themselves are the service's (`src/concurrency.js`).
 *
 * @module vocabulary/store/concurrency
 */

import { basedOn, staleRefusal } from '../../concurrency.js';

import { vocabCollection } from './collections.js';
import { recordHistory } from './history.js';

/**
 * Refuse a write whose precondition did not hold, naming who got there first.
 *
 * Only called once a write has already matched nothing, so the re-read is off the failure path.
 *
 * @param {string} store
 * @param {string} id
 * @param {string} what - What the caller was writing, for the message
 * @throws {import('../../concurrency.js').ConflictError|import('../../concurrency.js').ValidationError}
 */
export async function refuseAsStale(store, id, what) {
    throw staleRefusal(await vocabCollection(store).findOne({ _id: id }), id, what);
}

/**
 * Replace a document, asserting nobody has changed it since it was read.
 *
 * For the writes that re-read on the server and then replace. The window is milliseconds rather than
 * the minutes an editor sits open, but it is the window `nextMid` mints in — two people adding a row
 * to one container both compute `m{highest+1}` from what they read, and without this the second lands
 * a duplicate mid, which a placement key cannot tell from the first.
 *
 * A document carrying no `modified` — a seed nobody has edited — writes unconditionally rather than
 * never, so this cannot brick anything the stamp has not reached yet.
 *
 * A term, view or controlled set replaced here has the change kept in term history.
 *
 * @param {string} store
 * @param {object} was - The document as read, for its `_id` and `modified`
 * @param {object} next
 * @param {string} what - What it is, for the refusal message
 * @throws {import('../../concurrency.js').ConflictError}
 */
export async function replaceUnchanged(store, was, next, what) {
    const written = await vocabCollection(store).replaceOne(basedOn(was._id, was.modified), next);
    if (!written.matchedCount) await refuseAsStale(store, was._id, what);
    await recordHistory(store, was, next);
}
