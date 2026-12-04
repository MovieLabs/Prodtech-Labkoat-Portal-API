/**
 * The vocabulary's collections in Mongo, and the indexes they need.
 *
 * Every collection is prefixed `vocab_`.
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
 * A term carrying a `member` array is a collection. There is no separate document and no separate
 * identifier: an arrangement is a property of the term it belongs to.
 */
export const VOCAB_TERMS = 'vocab_terms';

/** Views: what is specific to publishing one collection for one audience. */
export const VOCAB_VIEWS = 'vocab_views';

/** Facets: the controlled sets for label, note, example and tag types. */
export const VOCAB_FACETS = 'vocab_facets';

/**
 * Counters, for atomic id minting: a `findOneAndUpdate` with `$inc`, so two callers can mint at
 * once and a batch can be written in one go.
 */
export const VOCAB_COUNTERS = 'vocab_counters';

/**
 * Term history: each earlier state of a term, view or controlled set, one document per change.
 * Written only by `history.js`.
 */
export const VOCAB_HISTORY = 'vocab_history';

/** The migration ledger: one document per migration applied to this database (ADR-0003). */
export const VOCAB_MIGRATIONS = 'vocab_migrations';

/** Every collection the vocabulary owns. */
export const ALL_VOCAB_COLLECTIONS = [
    VOCAB_TERMS,
    VOCAB_VIEWS,
    VOCAB_FACETS,
    VOCAB_COUNTERS,
    VOCAB_HISTORY,
    VOCAB_MIGRATIONS,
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
 * Run `work` in one transaction on the vocabulary's database: every write it makes with the session
 * it is given lands, or none does. The driver runs `work` again on a transient error, so it must
 * start from nothing each time.
 *
 * @template T
 * @param {function(import('mongodb').ClientSession): Promise<T>} work
 * @returns {Promise<T>}
 * @throws {Error} Before a database has been handed over
 */
export async function inVocabTransaction(work) {
    if (!database) throw new Error('The vocabulary has no database: useVocabDatabase must run first');
    const session = database.client.startSession();
    try {
        let outcome;
        await session.withTransaction(async () => {
            outcome = await work(session);
        });
        return outcome;
    } finally {
        await session.endSession();
    }
}

/**
 * Create the indexes the vocabulary relies on.
 *
 * Migration `0000-indexes` runs this; nothing else does. `createIndex` on an index that exists is a
 * no-op, so it is safe on a database that already has them.
 *
 * The two that matter for correctness rather than speed:
 *
 * - **`member.term`** is what makes "where is this used" a query instead of a scan of every term.
 *   That question is asked before every edit, to offer the change-everywhere / separate-copy choice,
 *   so it is on the interactive path. It is needed on views as well as terms, because a view holds
 *   its members the same way.
 * - **`label.value`** backs the duplicate check when a term is created or renamed.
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
    ]);
}
