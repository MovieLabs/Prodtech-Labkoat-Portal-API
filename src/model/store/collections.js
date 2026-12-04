/**
 * The meta-model's collection in Mongo: `model_records`, every Version's records in one collection,
 * in the database `src/database.js` hands it.
 *
 * @module model/store/collections
 */

import { getTerms } from '../../vocabulary/store/read.js';

import { modelStore } from './store.js';
import { viewVocabularies } from './viewVocabularies.js';

const MODEL_RECORDS = 'model_records';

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

/** Create the index a Version's records are read by. Idempotent, so it runs at every boot. */
export const createModelIndexes = (() => modelRecords().createIndex({ version: 1, kind: 1 }));

/** The store over Mongo, the vocabulary and its views. */
export const mongoModelStore = (() => modelStore({ records: modelRecords, vocabTerms: getTerms, viewVocabularies }));
