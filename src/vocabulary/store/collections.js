/**
 * The vocabulary's collections in Mongo, and the indexes they need.
 *
 * **Every collection this system creates is prefixed `vocab_`.** The cluster is shared with fMam and
 * users create and name their own collections in it, so the prefix is what makes ownership legible
 * at a glance — and what lets a future collision guard be one rule rather than a list somebody has
 * to keep up to date.
 *
 * @module vocabulary/store/collections
 */

/** @type {import('mongodb').Db|null} */
let database = null;

/**
 * Hand the vocabulary the database it keeps its collections in. `src/database.js` does this for the
 * server and the tools; a database check hands it an in-memory one.
 *
 * @param {import('mongodb').Db|null} db
 */
export function useVocabDatabase(db) {
    database = db;
}

/**
 * Terms: meaning, and arrangement where a term has one.
 *
 * A term carrying a `member` array is what used to be a collection. There is no separate document
 * and no separate identifier — an arrangement is a property of the term it belongs to, so making a
 * term reusable no longer changes what it is called.
 */
export const VOCAB_TERMS = 'vocab_terms';

/** Views: what is specific to publishing one collection for one audience. */
export const VOCAB_VIEWS = 'vocab_views';

/** Facets: the controlled sets for label, note, example and tag types. */
export const VOCAB_FACETS = 'vocab_facets';

/**
 * Counters, for atomic id minting.
 *
 * Not in the original design, and worth saying why it earned a place. Ids used to be minted in the
 * browser by reading the highest id in a local cache and adding one — which is why the CSV import
 * has to commit one row at a time (`skosCsvImport.js`), and why a failed write left every
 * subsequent id a guess against data the database did not have. A `findOneAndUpdate` with `$inc` is
 * atomic in Mongo, so two callers can mint at once and a batch can be written in one go.
 */
export const VOCAB_COUNTERS = 'vocab_counters';

/**
 * Edge definitions: one document per relationship between two entity classes, carrying both of its
 * directions. The classes are terms, referred to by id only.
 */
export const VOCAB_EDGES = 'vocab_edges';

/** Predicate pairs: each verb and its inverse, named once and chosen by every edge that uses them. */
export const VOCAB_EDGE_PREDICATES = 'vocab_edge_predicates';

/** Settings a tool keeps about how it reads the vocabulary, one document per tool. */
export const VOCAB_SETTINGS = 'vocab_settings';

/**
 * Term history: each earlier state of a term, view or controlled set, one document per change.
 * Written only by `history.js`.
 */
export const VOCAB_HISTORY = 'vocab_history';

/** Every collection this subsystem owns, for setup and for teardown in tests. */
export const ALL_VOCAB_COLLECTIONS = [
    VOCAB_TERMS,
    VOCAB_VIEWS,
    VOCAB_FACETS,
    VOCAB_COUNTERS,
    VOCAB_EDGES,
    VOCAB_EDGE_PREDICATES,
    VOCAB_SETTINGS,
    VOCAB_HISTORY,
];

/**
 * A handle for one of our collections.
 *
 * @throws {Error} Before a database has been handed over
 */
export const vocabCollection = ((name) => {
    if (!database) throw new Error('The vocabulary has no database: useVocabDatabase must run first');
    return database.collection(name);
});

/**
 * Create the indexes the vocabulary relies on.
 *
 * Idempotent — `createIndex` on an index that exists is a no-op, so this runs at every boot rather
 * than being a migration step somebody has to remember.
 *
 * The two that matter for correctness rather than speed:
 *
 * - **`member.term`** is what makes "where is this used" a query instead of a scan of every term.
 *   That question is asked before every edit, to offer the change-everywhere / separate-copy choice,
 *   so it is on the interactive path. It is needed on views as well as terms, because a view holds
 *   its members the same way.
 * - **`label.value`** backs the duplicate check when a term is created or renamed. The old code
 *   walked every label in memory on each call.
 *
 * @returns {Promise<void>}
 */
export async function createVocabIndexes() {
    await Promise.all([
        vocabCollection(VOCAB_TERMS).createIndex({ 'label.value': 1 }),
        vocabCollection(VOCAB_TERMS).createIndex({ status: 1 }),
        vocabCollection(VOCAB_TERMS).createIndex({ 'member.term': 1 }),

        vocabCollection(VOCAB_VIEWS).createIndex({ 'member.term': 1 }),

        vocabCollection(VOCAB_FACETS).createIndex({ appliesTo: 1 }),

        // A record's history, newest first, read whenever a term is opened in the editor.
        vocabCollection(VOCAB_HISTORY).createIndex({ recordId: 1, at: -1 }),
        vocabCollection(VOCAB_HISTORY).createIndex({ batch: 1 }, { sparse: true }),

        // "Which edges touch this class" is asked for every class placed on the canvas, and before a
        // term is deleted in the vocabulary editor.
        vocabCollection(VOCAB_EDGES).createIndex({ 'domain.term': 1 }),
        vocabCollection(VOCAB_EDGES).createIndex({ 'range.term': 1 }),
        vocabCollection(VOCAB_EDGES).createIndex({ pair: 1 }),

        vocabCollection(VOCAB_EDGE_PREDICATES).createIndex({ 'forward.verb': 1 }),
        vocabCollection(VOCAB_EDGE_PREDICATES).createIndex({ 'reverse.verb': 1 }),
    ]);
}
