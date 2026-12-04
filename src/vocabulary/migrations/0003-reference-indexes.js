/**
 * Migration 0003: index the fields that find where a term is used, read on every term deletion and
 * replacement: a fork's members, and links.
 *
 * @module vocabulary/migrations/0003-reference-indexes
 */

import { VOCAB_TERMS, vocabCollection } from '../store/collections.js';

export default {
    id: '0003-reference-indexes',
    title: 'Index fork members and links',
    compatible: true,
    async up() {
        await Promise.all([
            vocabCollection(VOCAB_TERMS).createIndex({ 'fork.member.term': 1 }),
            vocabCollection(VOCAB_TERMS).createIndex({ 'link.term': 1 }),
        ]);
        return {};
    },
};
