/**
 * Copy a store from the database it shared with the app into its own.
 *
 * Each store names what is its own (`STORES`): collections that go whole, and documents in a
 * collection it shares with what stays (the vocabulary's `term` counter beside the edges' counters).
 * Everything else stays. The source is only read, so it is still there to go back to.
 *
 * @module tools/db/moveStore
 */

import {
    VOCAB_COUNTERS, VOCAB_FACETS, VOCAB_HISTORY, VOCAB_MIGRATIONS, VOCAB_TERMS, VOCAB_VIEWS,
} from '../../src/vocabulary/store/collections.js';

/**
 * What each store takes with it.
 *
 * @type {Record<string, {whole: string[], shared: Record<string, string[]>}>} `shared` maps a
 *   collection to the `_id`s in it that are the store's
 */
export const STORES = {
    vocabulary: {
        whole: [VOCAB_TERMS, VOCAB_VIEWS, VOCAB_FACETS, VOCAB_HISTORY, VOCAB_MIGRATIONS],
        shared: { [VOCAB_COUNTERS]: ['term'] },
    },
    model: {
        whole: ['model_records', 'model_migrations'],
        shared: {},
    },
};

const BATCH = 1000;

/** The filter selecting a store's documents in one of its collections. */
const ownedIn = ((store, name) => (store.shared[name] ? { _id: { $in: store.shared[name] } } : {}));

/** The collections a store copies from. */
const collectionsOf = ((store) => [...store.whole, ...Object.keys(store.shared)]);

/** What a store holds in a database, by collection. */
async function countsIn(store, db) {
    const counts = {};
    for (const name of collectionsOf(store)) counts[name] = await db.collection(name).countDocuments(ownedIn(store, name));
    return counts;
}

/**
 * Copy a store from `from` to `to`, or say what that would copy.
 *
 * @param {object} params
 * @param {string} params.store - A key of `STORES`
 * @param {import('mongodb').Db} params.from - The database it is in now
 * @param {import('mongodb').Db} params.to - Its own database
 * @param {boolean} [params.write=false] - Copy; otherwise only count
 * @param {boolean} [params.replace=false] - Empty what the target holds of the store first. Without
 *   it, a target holding any refuses the copy
 * @returns {Promise<{source: object, target: object, copied: boolean, refused?: string}>} The
 *   counts in each, after the copy when one was made
 * @throws {Error} For a store not in `STORES`, or a copy whose counts do not match its source
 */
export async function moveStore({
    store: storeName, from, to, write = false, replace = false,
}) {
    const store = STORES[storeName];
    if (!store) throw new Error(`No store "${storeName}": one of ${Object.keys(STORES).join(', ')}`);

    const source = await countsIn(store, from);
    let target = await countsIn(store, to);
    if (!write) return { source, target, copied: false };

    const held = Object.entries(target).filter(([, count]) => count).map(([name]) => name);
    if (held.length && !replace) {
        return {
            source, target, copied: false, refused: `${to.databaseName} already holds ${held.join(', ')}. Pass --replace to copy over it.`,
        };
    }

    for (const name of collectionsOf(store)) {
        const into = to.collection(name);
        if (replace) await into.deleteMany(ownedIn(store, name));

        let batch = [];
        for await (const doc of from.collection(name).find(ownedIn(store, name)).sort({ _id: 1 })) {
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

    target = await countsIn(store, to);
    const short = Object.keys(source).filter((name) => source[name] !== target[name]);
    if (short.length) throw new Error(`The copy does not match its source in ${short.join(', ')}`);
    return { source, target, copied: true };
}
