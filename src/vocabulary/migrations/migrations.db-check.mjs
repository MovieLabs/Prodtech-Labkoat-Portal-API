/**
 * Check the vocabulary's migrations against Mongo: a new database built by all of them, the ledger,
 * all-or-nothing application, incompatible migrations held back, and the Dictionaries migration on
 * data in the shape before it.
 *
 * `npm run check:db`. Throws on failure; prints a summary on success.
 */

import { checkDatabase } from '../../../tools/db/checkDatabase.mjs';
import { ValidationError } from '../../concurrency.js';
import { DICTIONARY_FACET_ID } from '../dictionaries.js';
import {
    VOCAB_FACETS, VOCAB_HISTORY, VOCAB_MIGRATIONS, VOCAB_TERMS, VOCAB_VIEWS, vocabCollection,
} from '../store/collections.js';
import { addFacetSeeds } from '../store/facetSeeds.js';
import { TAG_FACET_ID } from '../tags.js';

import dictionaries from './0002-dictionaries.js';

import {
    MIGRATIONS, applyMigration, applyPending, migrationStatus,
} from './index.js';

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

const facet = ((id) => vocabCollection(VOCAB_FACETS).findOne({ _id: id }));
const term = ((id) => vocabCollection(VOCAB_TERMS).findOne({ _id: id }));
const named = ((value) => ({ label: [{ value, language: 'en', labelType: 'pref' }], definition: { en: `${value}.` } }));

const { close } = await checkDatabase();

try {
    // ---- a new database ----

    const status = await migrationStatus();
    is('a check database has had every migration', [status.applied.map((entry) => entry._id), status.pending, status.unknown], [MIGRATIONS.map((one) => one.id), [], []]);
    is('each recorded under its own actor', status.applied.map((entry) => entry.actor), MIGRATIONS.map((one) => `migration:${one.id}`));
    is('the indexes are there', (await vocabCollection(VOCAB_TERMS).indexes()).some((index) => index.key['member.term']), true);
    is('the seed facets are there', !!(await facet('facet:labelType')), true);
    is('written by the seed migration, with history', (await vocabCollection(VOCAB_HISTORY).findOne({ recordId: 'facet:labelType' })).actor, 'migration:0001-facet-seeds');
    is('and the Dictionaries', (await facet(DICTIONARY_FACET_ID)).values.map((value) => value.dictionary), ['omc', 'omc-model', 'security', 'creative']);
    is('so nothing is pending', await applyPending(), []);

    // ---- the ledger ----

    const again = await thrown(() => applyMigration(MIGRATIONS[1]));
    is('a migration applied already cannot be applied again', !!again, true);

    const before = await vocabCollection(VOCAB_TERMS).countDocuments();
    const failing = {
        id: '9999-fails',
        title: 'Writes a term and a view that places a term that does not exist',
        compatible: true,
        async up({ work }) {
            work.create('term', { ...named('Never'), _id: 'mlv:c-0ffff0', status: 'proposed' });
            work.create('view', { ...named('Never'), _id: 'view:never', member: [{ mid: 'm1', term: 'mlv:c-0fffff' }] });
        },
    };
    is('a migration refused at commit is refused whole', (await thrown(() => applyMigration(failing))) instanceof ValidationError, true);
    is('leaving no record', await vocabCollection(VOCAB_TERMS).countDocuments(), before);
    is('and no ledger entry', await vocabCollection(VOCAB_MIGRATIONS).findOne({ _id: failing.id }), null);

    const incompatible = { ...failing, id: '9998-incompatible', compatible: false, up: async () => ({}) };
    is('an incompatible migration is held back', (await thrown(() => applyMigration(incompatible))) instanceof ValidationError, true);
    is('until nobody is editing', (await applyMigration(incompatible, { nobodyEditing: true }))._id, incompatible.id);
    is('a database with a migration this code does not know refuses to move on', (await thrown(() => applyPending())) instanceof ValidationError, true);
    await vocabCollection(VOCAB_MIGRATIONS).deleteOne({ _id: incompatible.id });

    // ---- a later seed change, by a new migration ----

    await vocabCollection(VOCAB_FACETS).updateOne({ _id: 'facet:labelType' }, { $pull: { values: { labelType: 'alternate' } } });
    const reseed = await applyMigration({
        id: '9997-reseed', title: 'Add the seeds again', compatible: true, up: ({ work }) => addFacetSeeds(work),
    });
    is('a seed value missing from a stored facet is added back', reseed.summary.added.map((one) => one.value), ['alternate']);
    is('under the migration\'s actor', (await vocabCollection(VOCAB_HISTORY).find({ recordId: 'facet:labelType' }).sort({ at: -1 }).limit(1).toArray())[0].actor, 'migration:9997-reseed');
    await vocabCollection(VOCAB_MIGRATIONS).deleteOne({ _id: '9997-reseed' });

    // ---- the Dictionaries migration, on data from before it ----

    const tags = await facet(TAG_FACET_ID);
    await vocabCollection(VOCAB_FACETS).updateOne({ _id: TAG_FACET_ID }, { $set: { values: [...(tags.values ?? []), { tag: 'gear', label: { en: 'Gear' } }] } });
    await vocabCollection(VOCAB_FACETS).updateOne({ _id: DICTIONARY_FACET_ID }, { $set: { values: [] } });
    await vocabCollection(VOCAB_TERMS).insertMany([
        { ...named('Old Head'), _id: 'mlv:c-0a0001', status: 'published', tag: ['gear'], member: [{ mid: 'm1', term: 'mlv:c-0a0002' }] },
        { ...named('Old Child'), _id: 'mlv:c-0a0002', status: 'published' },
    ]);
    await vocabCollection(VOCAB_VIEWS).insertMany([
        { ...named('Media Creation'), _id: 'view:media-creation', labelStyle: 'plain', tags: ['gear'], member: [{ mid: 'm1', term: 'mlv:c-0a0001' }] },
        { ...named('Security'), _id: 'view:security', labelStyle: 'plain', dictionary: 'creative', member: [] },
    ]);
    await vocabCollection(VOCAB_MIGRATIONS).deleteOne({ _id: dictionaries.id });

    const organised = await applyMigration(dictionaries, { nobodyEditing: true });
    is('it says what it did', organised.summary, { dictionariesAdded: 4, viewsGiven: 1, termsRetagged: 1 });
    is('the Dictionaries are created, OMC-Model offering every tag', (await facet(DICTIONARY_FACET_ID)).values.map((value) => [value.dictionary, value.tags]), [['omc', []], ['omc-model', ['gear']], ['security', []], ['creative', []]]);
    const mediaCreation = await vocabCollection(VOCAB_VIEWS).findOne({ _id: 'view:media-creation' });
    is('a view without a Dictionary is given its own, and keeps no tags of its own', [mediaCreation.dictionary, 'tags' in mediaCreation], ['omc', false]);
    is('a view with one keeps it', (await vocabCollection(VOCAB_VIEWS).findOne({ _id: 'view:security' })).dictionary, 'creative');
    is('a plain tag becomes an OMC-Model tag', (await term('mlv:c-0a0001')).tag, [{ dictionary: 'omc-model', tag: 'gear' }]);
    is('and every term the view reaches joins its Dictionary', (await term('mlv:c-0a0002')).dictionary.includes('omc'), true);

    await vocabCollection(VOCAB_MIGRATIONS).deleteOne({ _id: dictionaries.id });
    const rerun = await applyMigration(dictionaries, { nobodyEditing: true });
    is('applied to a store organised already, it changes nothing', [rerun.summary, rerun.written], [{ dictionariesAdded: 0, viewsGiven: 0, termsRetagged: 0 }, 0]);

    await vocabCollection(VOCAB_VIEWS).insertOne({ ...named('Stray'), _id: 'view:stray', labelStyle: 'plain', member: [] });
    await vocabCollection(VOCAB_MIGRATIONS).deleteOne({ _id: dictionaries.id });
    is('a view with no Dictionary and none named for it refuses it', (await thrown(() => applyMigration(dictionaries, { nobodyEditing: true }))) instanceof ValidationError, true);
} finally {
    await close();
}

console.log(`migrations.db-check: ${checked} checks passed`);
