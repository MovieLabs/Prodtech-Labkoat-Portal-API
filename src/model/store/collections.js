/**
 * The meta-model's collections in Mongo: `model_records`, every Version's records in one collection,
 * `model_bases`, each fork's base, and the ledger `model_migrations`, in the database `src/database.js` hands it.
 *
 * @module model/store/collections
 */

import { getDictionaryTerms, getTerms } from '../../vocabulary/store/read.js';

import { modelStore } from './store.js';
import { viewVocabularies } from './viewVocabularies.js';

export const MODEL_RECORDS = 'model_records';
/** Each fork's base: its parent's records as they were when it was made, or last merged. */
const MODEL_BASES = 'model_bases';

/** @type {import('mongodb').Db|null} */
let database = null;

/**
 * Hand the model store the database its records are kept in.
 *
 * @param {import('mongodb').Db|null} db
 */
export function useModelDatabase(db) {
    database = db;
}

/**
 * The records collection.
 *
 * @throws {Error} Before a database has been handed over
 */
export const modelRecords = (() => {
    if (!database) throw new Error('The model store has no database: useModelDatabase must run first');
    return database.collection(MODEL_RECORDS);
});

/**
 * The bases collection.
 * @throws {Error} Before a database has been handed over
 */
const modelBases = (() => {
    if (!database) throw new Error('The model store has no database: useModelDatabase must run first');
    return database.collection(MODEL_BASES);
});

/** The model database's migration ledger. */
export const MODEL_MIGRATIONS = 'model_migrations';

/**
 * The model database's migration ledger collection.
 *
 * @throws {Error} Before a database has been handed over
 */
export const modelLedger = (() => {
    if (!database) throw new Error('The model store has no database: useModelDatabase must run first');
    return database.collection(MODEL_MIGRATIONS);
});

/** Create the index a Version's records are read by. Idempotent. */
export const createModelIndexes = (() => modelRecords().createIndex({ version: 1, kind: 1 }));

/** The store over Mongo, the vocabulary and its views. */
export const mongoModelStore = (() => modelStore({
    records: modelRecords, bases: modelBases, vocabTerms: getTerms, dictionaryTerms: getDictionaryTerms, viewVocabularies,
}));
