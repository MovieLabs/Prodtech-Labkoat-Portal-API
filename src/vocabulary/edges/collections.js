/**
 * The edges' collections in Mongo, their indexes, their ids, and refusing a stale write to them.
 *
 * The edges belong to the meta-model (ADR-0002) and use none of the vocabulary's own store code;
 * they read the vocabulary only through `vocabulary/index.js`. They live in the app database, not the
 * vocabulary's, and their collections keep the `vocab_` names they were created with:
 * `vocab_settings` holds only the edges' settings, and the edges' id counters are the `edge` and
 * `predicate` documents in that database's `vocab_counters`.
 *
 * @module vocabulary/edges/collections
 */

import { basedOn, staleRefusal } from '../../concurrency.js';
import { NAMESPACE } from '../index.js';

/**
 * Edge definitions: one document per relationship between two entity classes, carrying both of its
 * directions. The classes are terms, referred to by id only.
 */
export const EDGES = 'vocab_edges';

/** Predicate pairs: each verb and its inverse, named once and chosen by every edge that uses them. */
export const EDGE_PREDICATES = 'vocab_edge_predicates';

/** The edge settings, one document (`_id: 'edges'`). */
export const EDGE_SETTINGS = 'vocab_settings';

/** The counters edge and predicate ids are minted from. */
export const EDGE_COUNTERS = 'vocab_counters';

/** @type {import('mongodb').Db|null} */
let database = null;

/**
 * Hand the edges the database their collections are in.
 *
 * @param {import('mongodb').Db|null} db
 */
export function useEdgesDatabase(db) {
    database = db;
}

/**
 * A handle for one of the edges' collections.
 *
 * @param {string} name
 * @returns {import('mongodb').Collection}
 * @throws {Error} Before a database has been handed over
 */
export const edgeCollection = ((name) => {
    if (!database) throw new Error('The edges have no database: useEdgesDatabase must run first');
    return database.collection(name);
});

/**
 * Create the indexes the edges rely on. Idempotent.
 *
 * "Which edges touch this class" is asked for every class placed on the canvas, and before a term is
 * deleted in the vocabulary editor.
 *
 * @returns {Promise<void>}
 */
export async function createEdgeIndexes() {
    await Promise.all([
        edgeCollection(EDGES).createIndex({ 'domain.term': 1 }),
        edgeCollection(EDGES).createIndex({ 'range.term': 1 }),
        edgeCollection(EDGES).createIndex({ pair: 1 }),
        edgeCollection(EDGE_PREDICATES).createIndex({ 'forward.verb': 1 }),
        edgeCollection(EDGE_PREDICATES).createIndex({ 'reverse.verb': 1 }),
    ]);
}

/**
 * Mint `count` ids from a counter: one atomic increment reserves the whole block.
 *
 * @param {string} counter
 * @param {string} prefix
 * @param {number} count
 * @returns {Promise<string[]>}
 */
async function mintIds(counter, prefix, count) {
    const reserved = await edgeCollection(EDGE_COUNTERS).findOneAndUpdate(
        { _id: counter },
        { $inc: { seq: count } },
        { upsert: true, returnDocument: 'after' },
    );
    const first = reserved.seq - count + 1;
    return Array.from({ length: count }, (_, at) => `${prefix}${(first + at).toString(16).padStart(6, '0')}`);
}

/**
 * Mint identifiers for new edge definitions.
 *
 * @param {number} [count=1]
 * @returns {Promise<string[]>} Ids in the form `mlv:e-00002a`
 */
export const mintEdgeIds = ((count = 1) => mintIds('edge', `${NAMESPACE}:e-`, count));

/**
 * Mint identifiers for new predicate pairs.
 *
 * @param {number} [count=1]
 * @returns {Promise<string[]>} Ids in the form `mlv:p-000004`
 */
export const mintPredicateIds = ((count = 1) => mintIds('predicate', `${NAMESPACE}:p-`, count));

/**
 * Refuse a write whose precondition did not hold, naming who got there first.
 *
 * @param {string} name - The collection
 * @param {string} id
 * @param {string} what - What the caller was writing, for the message
 * @throws {import('../../concurrency.js').ConflictError|import('../../concurrency.js').ValidationError}
 */
export async function refuseAsStale(name, id, what) {
    throw staleRefusal(await edgeCollection(name).findOne({ _id: id }), id, what);
}

/**
 * Replace a document, asserting nobody has changed it since it was read. A document with no
 * `modified` is replaced unconditionally.
 *
 * @param {string} name - The collection
 * @param {object} was - The document as read
 * @param {object} next
 * @param {string} what - What it is, for the refusal message
 * @throws {import('../../concurrency.js').ConflictError}
 */
export async function replaceUnchanged(name, was, next, what) {
    const written = await edgeCollection(name).replaceOne(basedOn(was._id, was.modified), next);
    if (!written.matchedCount) await refuseAsStale(name, was._id, what);
}
