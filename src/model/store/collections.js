/**
 * The meta-model's collection in Mongo: `model_records`, in the vocabulary's database
 * (`app_config`), every Version's records in one collection.
 *
 * @module model/store/collections
 */

import { vocabDatabase } from '../../vocabulary/store/mongoConnection.js';
import { getTerms } from '../../vocabulary/store/read.js';

import { modelStore } from './store.js';

const MODEL_RECORDS = 'model_records';

/** The records collection. */
export const modelRecords = (() => vocabDatabase().collection(MODEL_RECORDS));

/** Create the index a Version's records are read by. Idempotent, so it runs at every boot. */
export const createModelIndexes = (() => modelRecords().createIndex({ version: 1, kind: 1 }));

/** The store over Mongo and the vocabulary. */
export const mongoModelStore = (() => modelStore({ records: modelRecords, vocabTerms: getTerms }));
