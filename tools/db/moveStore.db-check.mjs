/**
 * Check copying a store into its own database: what goes, what stays, the source untouched, and a
 * target that already holds some refused unless replaced.
 *
 * `npm run check:db`. Throws on failure; prints a summary on success.
 */

import { checkDatabase } from './checkDatabase.mjs';
import { moveStore } from './moveStore.mjs';

let checked = 0;
const is = ((what, got, wanted) => {
    if (JSON.stringify(got) !== JSON.stringify(wanted)) {
        throw new Error(`${what}\n  got:    ${JSON.stringify(got)}\n  wanted: ${JSON.stringify(wanted)}`);
    }
    checked += 1;
});

/** What `fn` threw, or null. */
const thrown = (async (fn) => {
    try {
        await fn();
        return null;
    } catch (err) {
        return err;
    }
});

const { app, close } = await checkDatabase();

try {
    // The app database as it was before the moves: every store in it.
    const from = app;
    const to = app.client.db(`${app.databaseName}_target`);
    await from.collection('vocab_terms').insertMany([{ _id: 'mlv:c-000001', status: 'published' }, { _id: 'mlv:c-000002', status: 'proposed' }]);
    await from.collection('vocab_terms').createIndex({ 'member.term': 1 }, { name: 'members' });
    await from.collection('vocab_views').insertOne({ _id: 'view:one', member: [] });
    await from.collection('vocab_facets').insertOne({ _id: 'facet:one', values: [] });
    await from.collection('vocab_history').insertOne({ recordId: 'mlv:c-000001', actor: 'someone' });
    await from.collection('vocab_migrations').insertOne({ _id: '0000-indexes' });
    await from.collection('vocab_counters').insertMany([{ _id: 'term', seq: 2 }, { _id: 'edge', seq: 9 }, { _id: 'predicate', seq: 4 }]);
    await from.collection('model_records').insertMany([{ _id: 'v3.0|class|Asset', version: 'v3.0', kind: 'class' }, { _id: 'v3.0|version|v3.0', version: 'v3.0', kind: 'version' }]);

    // ---- the vocabulary ----

    const dry = await moveStore({ store: 'vocabulary', from, to });
    is('a dry run counts what would go', dry.source, {
        vocab_terms: 2, vocab_views: 1, vocab_facets: 1, vocab_history: 1, vocab_migrations: 1, vocab_counters: 1,
    });
    is('and writes nothing', (await to.listCollections().toArray()).length, 0);

    const copied = await moveStore({ store: 'vocabulary', from, to, write: true });
    is('a copy matches its source', copied.target, copied.source);
    is('documents arrive whole', await to.collection('vocab_terms').findOne({ _id: 'mlv:c-000002' }), { _id: 'mlv:c-000002', status: 'proposed' });
    is('with their indexes', (await to.collection('vocab_terms').indexes()).some((index) => index.name === 'members'), true);
    is('only the term counter goes; the edges\' stay', (await to.collection('vocab_counters').find({}).toArray()).map((one) => one._id), ['term']);
    is('nothing of another store goes', await to.collection('model_records').countDocuments(), 0);
    is('the source is untouched', [await from.collection('vocab_terms').countDocuments(), await from.collection('vocab_counters').countDocuments()], [2, 3]);

    await to.collection('vocab_terms').insertOne({ _id: 'mlv:c-000003', status: 'proposed' });
    const refused = await moveStore({ store: 'vocabulary', from, to, write: true });
    is('a target holding some of the store is refused', [refused.copied, !!refused.refused], [false, true]);
    is('leaving it as it was', await to.collection('vocab_terms').countDocuments(), 3);

    const replaced = await moveStore({
        store: 'vocabulary', from, to, write: true, replace: true,
    });
    is('unless replaced, which copies again', [replaced.copied, await to.collection('vocab_terms').countDocuments()], [true, 2]);

    // ---- the model ----

    const model = to.client.db(`${app.databaseName}_model_target`);
    const modelCopy = await moveStore({ store: 'model', from, to: model, write: true });
    is('the model\'s records and ledger go', [modelCopy.copied, modelCopy.target], [true, { model_records: 2, model_migrations: 0 }]);
    is('and nothing of the vocabulary', (await model.listCollections().toArray()).map((one) => one.name), ['model_records']);

    is('a store not known is refused', (await thrown(() => moveStore({ store: 'edges', from, to })))?.message.startsWith('No store'), true);

    await to.dropDatabase();
    await model.dropDatabase();
} finally {
    await close();
}

console.log(`moveStore.db-check: ${checked} checks passed`);
