/**
 * Migration 0000: the vocabulary's indexes.
 *
 * Index creation is not a record change and cannot sit in the transaction, so it runs before the
 * commit that records it. It is safe to run on a database that has the indexes already.
 *
 * @module vocabulary/migrations/0000-indexes
 */

import { createVocabIndexes } from '../store/collections.js';

export default {
    id: '0000-indexes',
    title: 'Create the vocabulary\'s indexes',
    compatible: true,
    async up() {
        await createVocabIndexes();
        return {};
    },
};
