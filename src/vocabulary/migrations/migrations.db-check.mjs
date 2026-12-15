/**
 * The vocabulary's own migrations against Mongo (ADR-0006, types 5 and 7): applied as a unit of
 * work, the seed facets and adding them again, and the Dictionaries migration on data in the shape
 * before it. What every database's migrations share is in `src/migrations.db-check.mjs`.
 */

import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { checkDatabase } from '../../../tools/db/checkDatabase.mjs';
import { DICTIONARY_FACET_ID } from '../dictionaries.js';
import {
    VOCAB_FACETS, VOCAB_HISTORY, VOCAB_MIGRATIONS, VOCAB_TERMS, VOCAB_VIEWS, vocabCollection,
} from '../store/collections.js';
import { addFacetSeeds } from '../store/facetSeeds.js';
import { TAG_FACET_ID } from '../tags.js';

import dictionaries from './0002-dictionaries.js';

import { vocabularyMigrations } from './index.js';

const { close } = await checkDatabase();
after(close);

const { applyMigration } = vocabularyMigrations;
const facet = ((id) => vocabCollection(VOCAB_FACETS).findOne({ _id: id }));
const term = ((id) => vocabCollection(VOCAB_TERMS).findOne({ _id: id }));
const view = ((id) => vocabCollection(VOCAB_VIEWS).findOne({ _id: id }));
const named = ((value) => ({ label: [{ value, language: 'en', labelType: 'pref' }], definition: { en: `${value}.` } }));
const lastActor = (async (recordId) => (await vocabCollection(VOCAB_HISTORY).find({ recordId }).sort({ at: -1 }).limit(1).toArray())[0]?.actor);
const forget = ((id) => vocabCollection(VOCAB_MIGRATIONS).deleteOne({ _id: id }));
const applyDictionaries = (async () => {
    await forget(dictionaries.id);
    return applyMigration(dictionaries, { nobodyEditing: true });
});

test('the seed facets are written by the seed migration, with history', async () => assert.equal(await lastActor('facet:labelType'), 'migration:0001-facet-seeds'));

test('a migration refused at commit is refused whole, leaving no record and no ledger entry', async () => {
    const before = await vocabCollection(VOCAB_TERMS).countDocuments();
    await assert.rejects(applyMigration({
        id: '9999-fails',
        title: 'Writes a term and a view that places a term that does not exist',
        compatible: true,
        async up({ work }) {
            work.create('term', { ...named('Never'), _id: 'mlv:c-0ffff0', status: 'proposed' });
            work.create('view', { ...named('Never'), _id: 'view:never', member: [{ mid: 'm1', term: 'mlv:c-0fffff' }] });
        },
    }), { name: 'ValidationError' });
    assert.deepStrictEqual([await vocabCollection(VOCAB_TERMS).countDocuments(), await vocabCollection(VOCAB_MIGRATIONS).findOne({ _id: '9999-fails' })], [before, null]);
});

test('a seed value missing from a stored facet is added back by a later migration, under its actor', async () => {
    await vocabCollection(VOCAB_FACETS).updateOne({ _id: 'facet:labelType' }, { $pull: { values: { labelType: 'alternate' } } });
    const reseed = await applyMigration({
        id: '9997-reseed', title: 'Add the seeds again', compatible: true, up: ({ work }) => addFacetSeeds(work),
    });
    assert.deepStrictEqual([reseed.summary.added.map((one) => one.value), await lastActor('facet:labelType')], [['alternate'], 'migration:9997-reseed']);
    await forget('9997-reseed');
});

test('the Dictionaries migration organises data from before it, and changes nothing run again', async () => {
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

    assert.deepStrictEqual((await applyDictionaries()).summary, { dictionariesAdded: 4, viewsGiven: 1, termsRetagged: 1 }, 'it says what it did');
    assert.deepStrictEqual((await facet(DICTIONARY_FACET_ID)).values.map((value) => [value.dictionary, value.tags]),
        [['omc', []], ['omc-model', ['gear']], ['security', []], ['creative', []]], 'the Dictionaries are created, OMC-Model offering every tag');
    const mediaCreation = await view('view:media-creation');
    assert.deepStrictEqual([mediaCreation.dictionary, 'tags' in mediaCreation, (await view('view:security')).dictionary], ['omc', false, 'creative'],
        'a view without a Dictionary is given its own and keeps no tags; one with a Dictionary keeps it');
    assert.deepStrictEqual([(await term('mlv:c-0a0001')).tag, (await term('mlv:c-0a0002')).dictionary.includes('omc')], [[{ dictionary: 'omc-model', tag: 'gear' }], true],
        'a plain tag becomes an OMC-Model tag, and every term the view reaches joins its Dictionary');

    const rerun = await applyDictionaries();
    assert.deepStrictEqual([rerun.summary, rerun.written], [{ dictionariesAdded: 0, viewsGiven: 0, termsRetagged: 0 }, 0], 'run again, it changes nothing');

    await vocabCollection(VOCAB_VIEWS).insertOne({ ...named('Stray'), _id: 'view:stray', labelStyle: 'plain', member: [] });
    await assert.rejects(applyDictionaries(), { name: 'ValidationError' }, 'a view with no Dictionary and none named for it refuses it');
});
