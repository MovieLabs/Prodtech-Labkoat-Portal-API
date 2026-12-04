/**
 * Term history: every earlier state of a term, view or controlled set, with who changed it and when.
 *
 * Each entry keeps a record as it was and as it now is, in `vocab_history`. The database otherwise
 * overwrites in place, so this is the only copy of a definition once it has been replaced.
 *
 * The write module (`vocabularyWrite.js`) makes its entries with `historyEntry` and writes them in
 * the same transaction as the records, so a write and its history land together. The membership
 * sync, which writes outside it, uses `withHistory`; there a failure to keep an entry is logged and
 * does not undo the change.
 *
 * The entries of one action share a `batch` id: one commit's always do, and an action that commits
 * more than once shares one by running inside `inBatch`.
 *
 * @module vocabulary/store/history
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

import {
    VOCAB_FACETS, VOCAB_HISTORY, VOCAB_TERMS, VOCAB_VIEWS, vocabCollection,
} from './collections.js';

/** What a history entry calls each kind of record. */
const KIND_OF = new Map([
    [VOCAB_TERMS, 'term'],
    [VOCAB_VIEWS, 'view'],
    [VOCAB_FACETS, 'facet'],
]);

/** Fields every write changes, which say nothing about what was edited. */
const STAMPS = new Set(['_id', 'modified', 'modifiedBy']);

const batches = new AsyncLocalStorage();

/**
 * Run an action so every history entry its writes make shares one batch id.
 *
 * A nested call joins the batch already open rather than starting another.
 *
 * @template T
 * @param {function(): Promise<T>} action
 * @param {string} [batch] - The id to use when no batch is open; a new one by default
 * @returns {Promise<T>}
 */
export function inBatch(action, batch = randomUUID()) {
    if (batches.getStore()) return action();
    return batches.run(batch, action);
}

/**
 * The top-level fields that differ between two states of a record, stamps aside.
 *
 * @param {object|null} before
 * @param {object|null} after
 * @returns {string[]}
 */
export function changedFields(before, after) {
    const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
    return [...keys]
        .filter((key) => !STAMPS.has(key))
        .filter((key) => JSON.stringify(before?.[key]) !== JSON.stringify(after?.[key]))
        .sort();
}

/**
 * The history entry for one change to a record, or null when nothing but its stamps changed or the
 * store keeps no history.
 *
 * @param {string} store - The collection the record lives in
 * @param {object|null} before - Null for a record just created
 * @param {object|null} after - Null for a record just deleted
 * @param {string} [actor]
 * @param {string} [batch]
 * @returns {object|null}
 */
export function historyEntry(store, before, after, actor, batch) {
    const kind = KIND_OF.get(store);
    if (!kind) return null;

    const changed = changedFields(before, after);
    if (!changed.length) return null;

    // The write's own stamp when it set one; a write that leaves the stamp alone happened now.
    const stampedNow = !!after?.modified && after.modified !== before?.modified;
    return {
        recordId: (after ?? before)._id,
        kind,
        op: (!before && 'create') || (!after && 'delete') || 'update',
        at: stampedNow ? after.modified : new Date().toISOString(),
        actor: (stampedNow && after.modifiedBy) || actor || 'unknown',
        changed,
        before,
        after,
        ...(batch ? { batch } : {}),
    };
}

/** The batch the current action's history entries share, if one is open. */
export const currentBatch = (() => batches.getStore());

/**
 * Keep one change to a record.
 *
 * A write that changed nothing but its stamps leaves no entry.
 *
 * @param {string} store - The collection the record lives in
 * @param {object|null} before - Null for a record just created
 * @param {object|null} after - Null for a record just deleted
 * @param {string} [actor]
 * @returns {Promise<void>}
 */
export async function recordHistory(store, before, after, actor) {
    const entry = historyEntry(store, before, after, actor, batches.getStore());
    if (!entry) return;
    try {
        await vocabCollection(VOCAB_HISTORY).insertOne(entry);
    } catch (err) {
        console.error(`History not kept for ${entry.recordId}:`, err);
    }
}

/**
 * Run a write that may change several records, keeping each one's change.
 *
 * Reads what `filter` matches before the write and the same records, by id, after it, so it suits
 * an `updateMany` whose filter no longer matches once applied.
 *
 * @template T
 * @param {string} store
 * @param {object} filter - Selects every record the write may change
 * @param {string} [actor]
 * @param {function(): Promise<T>} write
 * @returns {Promise<T>}
 */
export async function withHistory(store, filter, actor, write) {
    const before = await vocabCollection(store).find(filter).toArray();
    const result = await write();
    if (!before.length) return result;

    const after = await vocabCollection(store)
        .find({ _id: { $in: before.map((doc) => doc._id) } })
        .toArray();
    const now = new Map(after.map((doc) => [doc._id, doc]));
    for (const was of before) {
        await recordHistory(store, was, now.get(was._id) ?? null, actor);
    }
    return result;
}

/**
 * A record's history, newest first.
 *
 * @param {string} recordId
 * @param {object} [options]
 * @param {number} [options.limit=200]
 * @returns {Promise<Array<object>>}
 */
export async function historyOf(recordId, { limit = 200 } = {}) {
    return vocabCollection(VOCAB_HISTORY)
        .find({ recordId })
        .sort({ at: -1, _id: -1 })
        .limit(limit)
        .toArray();
}
