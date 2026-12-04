/**
 * Check the edges' writes against Mongo: ids minted from the edges' own counters, predicate pairs
 * created, replaced, counted and deleted, stale writes refused, and the settings saved against a
 * view the vocabulary holds.
 *
 * `npm run check:db`. Throws on failure; prints a summary on success.
 */

import { checkDatabase } from '../../../tools/db/checkDatabase.mjs';
import { ConflictError, ValidationError } from '../../concurrency.js';
import { createView } from '../store/write.js';

import { EDGES, EDGE_PREDICATES, edgeCollection, mintEdgeIds } from './collections.js';
import {
    createPairs, deletePair, getSettings, listPairsWithUsage, replacePair, saveSettings,
} from './store.js';

const ACTOR = 'edges.db-check';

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

const side = ((verb) => ({ verb, label: { en: verb }, json: { placement: 'edges' } }));

const { close } = await checkDatabase();

try {
    // ---- ids ----

    await edgeCollection('vocab_counters').insertOne({ _id: 'edge', seq: 41 });
    is('edge ids continue from the stored counter', await mintEdgeIds(2), ['mlv:e-00002a', 'mlv:e-00002b']);

    // ---- predicate pairs ----

    const [pair] = await createPairs([{ kind: 'pair', forward: side('uses'), reverse: side('usedBy') }], ACTOR);
    is('a new pair is minted a predicate id', pair._id, 'mlv:p-000001');
    is('and starts as proposed', pair.status, 'proposed');

    const same = await thrown(() => createPairs([{ kind: 'pair', forward: side('uses'), reverse: side('uses') }], ACTOR));
    is('a pair whose two verbs are the same is refused', same instanceof ValidationError, true);
    is('and mints nothing it keeps', await edgeCollection(EDGE_PREDICATES).countDocuments(), 1);

    const replaced = await replacePair(pair._id, { kind: 'pair', forward: side('uses'), reverse: side('isUsedBy') }, ACTOR, pair.modified);
    is('a replace quoting the current stamp lands', replaced.reverse.verb, 'isUsedBy');

    const stale = await thrown(() => replacePair(pair._id, { kind: 'pair', forward: side('uses'), reverse: side('wasUsedBy') }, ACTOR, pair.modified));
    is('a replace quoting a stamp somebody has moved past is refused', stale instanceof ConflictError, true);
    is('and names who got there first', stale.message.includes(ACTOR), true);

    await edgeCollection(EDGES).insertMany([{ _id: 'mlv:e-00002a', pair: pair._id }, { _id: 'mlv:e-00002b', pair: pair._id }]);
    const [counted] = await listPairsWithUsage();
    is('a pair carries how many edges use it', counted.usage, 2);

    const inUse = await thrown(() => deletePair(pair._id));
    is('a pair in use cannot be deleted', inUse instanceof ValidationError, true);

    await edgeCollection(EDGES).deleteMany({});
    const deleteStale = await thrown(() => deletePair(pair._id, pair.modified));
    is('a delete quoting a stale stamp is refused', deleteStale instanceof ConflictError, true);
    await deletePair(pair._id, replaced.modified);
    is('a pair nothing uses is deleted', await edgeCollection(EDGE_PREDICATES).countDocuments(), 0);

    // ---- settings, read against the vocabulary ----

    is('unsaved settings are the defaults', (await getSettings()).viewId, 'view:entity-structure');

    const missingView = await thrown(() => saveSettings({ viewId: 'view:no-such-view' }, ACTOR));
    is('settings naming a view the vocabulary lacks are refused', missingView instanceof ValidationError, true);

    const view = await createView({ label: [{ value: 'Edge Classes', language: 'en', labelType: 'pref' }], member: [] }, ACTOR);
    const { settings } = await saveSettings({ viewId: view._id }, ACTOR);
    is('settings naming a view the vocabulary holds are saved', (await getSettings()).viewId, view._id);

    const settingsStale = await thrown(() => saveSettings({ viewId: view._id }, ACTOR, '1999-01-01T00:00:00.000Z'));
    is('a stale settings write is refused', settingsStale instanceof ConflictError, true);
    await saveSettings({ viewId: view._id }, ACTOR, settings.modified);
    is('a settings write quoting the current stamp lands', (await getSettings()).modifiedBy, ACTOR);
} finally {
    await close();
}

console.log(`edges.db-check: ${checked} checks passed`);
