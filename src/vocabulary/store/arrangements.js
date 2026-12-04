/**
 * Every term's and view's arrangement, read in two queries, for answering reach across the whole
 * vocabulary (`../arrangement.js`).
 *
 * The terms are read with only the fields reach and membership use, so the whole vocabulary is a
 * small read rather than a resolution per view.
 *
 * @module vocabulary/store/arrangements
 */

import { VOCAB_TERMS, VOCAB_VIEWS, vocabCollection } from './collections.js';

/** The fields of a term reach and membership read. */
const SHAPE = {
    member: 1, fork: 1, dictionary: 1,
};

/**
 * Every view, and every term's arrangement and membership.
 *
 * @param {object} [options]
 * @param {import('mongodb').ClientSession} [options.session] - Read inside this transaction
 * @returns {Promise<{views: Array<object>, terms: Map<string, object>}>}
 */
export async function readArrangements({ session } = {}) {
    const [views, terms] = await Promise.all([
        vocabCollection(VOCAB_VIEWS).find({}, { session }).toArray(),
        vocabCollection(VOCAB_TERMS).find({}, { projection: SHAPE, session }).toArray(),
    ]);
    return { views, terms: new Map(terms.map((term) => [term._id, term])) };
}
