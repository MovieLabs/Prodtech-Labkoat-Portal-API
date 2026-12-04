/**
 * Copy the vocabulary from the database it shared with the app into its own.
 *
 * What is the vocabulary's goes: its terms, views, facets, history and migration ledger, whole, and
 * the `term` id counter. What is not stays: the edges' collections and counters, the model's records
 * and the users' settings. The source is only read, so it is still there to go back to.
 *
 * @module tools/vocab/moveVocabulary
 */

import {
    VOCAB_COUNTERS, VOCAB_FACETS, VOCAB_HISTORY, VOCAB_MIGRATIONS, VOCAB_TERMS, VOCAB_VIEWS,
} from '../../src/vocabulary/store/collections.js';

/** The collections that move whole. */
export const MOVED = [VOCAB_TERMS, VOCAB_VIEWS, VOCAB_FACETS, VOCAB_HISTORY, VOCAB_MIGRATIONS];

/** The counter documents that move; the others in `vocab_counters` are the edges'. */
export const MOVED_COUNTERS = ['term'];

const BATCH = 1000;

/** What each moving collection holds in a database, by name. */
async function countsIn(db) {
    const counts = {};
    for (const name of MOVED) counts[name] = await db.collection(name).countDocuments();
    counts[VOCAB_COUNTERS] = await db.collection(VOCAB_COUNTERS).countDocuments({ _id: { $in: MOVED_COUNTERS } });
    return counts;
}

/** The documents a move copies from one collection. */
const docsOf = ((db, name) => db.collection(name)
    .find(name === VOCAB_COUNTERS ? { _id: { $in: MOVED_COUNTERS } } : {})
    .sort({ _id: 1 }));

/**
 * Copy the vocabulary from `from` to `to`, or say what that would copy.
 *
 * @param {object} params
 * @param {import('mongodb').Db} params.from - The database it is in now
 * @param {import('mongodb').Db} params.to - Its own database
 * @param {boolean} [params.write=false] - Copy; otherwise only count
 * @param {boolean} [params.replace=false] - Empty what the target holds of the vocabulary first.
 *   Without it, a target holding any refuses the copy
 * @returns {Promise<{source: object, target: object, copied: boolean, refused?: string}>} The
 *   counts in each, after the copy when one was made
 */
export async function moveVocabulary({
    from, to, write = false, replace = false,
}) {
    const source = await countsIn(from);
    let target = await countsIn(to);
    if (!write) return { source, target, copied: false };

    const held = Object.entries(target).filter(([, count]) => count).map(([name]) => name);
    if (held.length && !replace) {
        return {
            source, target, copied: false, refused: `${to.databaseName} already holds ${held.join(', ')}. Pass --replace to copy over it.`,
        };
    }

    for (const name of [...MOVED, VOCAB_COUNTERS]) {
        const into = to.collection(name);
        if (replace) await (name === VOCAB_COUNTERS ? into.deleteMany({ _id: { $in: MOVED_COUNTERS } }) : into.deleteMany({}));

        let batch = [];
        for await (const doc of docsOf(from, name)) {
            batch.push(doc);
            if (batch.length === BATCH) {
                await into.insertMany(batch);
                batch = [];
            }
        }
        if (batch.length) await into.insertMany(batch);

        const indexes = (await from.collection(name).indexes().catch(() => [])).filter((index) => index.name !== '_id_');
        for (const { key, name: indexName, v: _v, ...options } of indexes) {
            await into.createIndex(key, { name: indexName, ...options });
        }
    }

    target = await countsIn(to);
    const short = Object.keys(source).filter((name) => source[name] !== target[name]);
    if (short.length) throw new Error(`The copy does not match its source in ${short.join(', ')}`);
    return { source, target, copied: true };
}
