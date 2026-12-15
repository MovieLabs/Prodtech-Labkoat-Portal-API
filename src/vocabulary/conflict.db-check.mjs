/**
 * A write built on a stale copy is refused in every store: the refusal names who changed the record
 * and carries it as it now stands, and the write changes nothing (ADR-0006, type 5: database
 * writes). The precondition is a Mongo filter, so it is checked against a real Mongo.
 * `npm run check:db`.
 */

import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { checkDatabase } from '../../tools/db/checkDatabase.mjs';
import { slice } from '../model/fixtures/slice.mjs';
import { modelRecords } from '../model/store/collections.js';
import { recordId, toRecords, toSnapshot } from '../model/store/records.js';
import { modelStore } from '../model/store/store.js';
import { isLocal, vocabTermOf } from '../model/terms.js';

import { VOCAB_FACETS, VOCAB_TERMS, VOCAB_VIEWS, vocabCollection } from './store/collections.js';
import { listFacets } from './store/read.js';
import {
    createTerms, createView, replaceTerm, saveFacet, saveView,
} from './store/write.js';

const ACTOR = 'conflict.db-check';
const { close } = await checkDatabase();
after(close);

const labelled = ((value) => [{ value, language: 'en', labelType: 'pref' }]);
const termBody = ((definition) => ({ label: labelled('Conflict Term'), definition: { en: definition } }));
const docsOf = ((collection, id) => vocabCollection(collection).find({ _id: id }).toArray());

/** A new term, written once from its first copy. */
const editedTerm = (async () => {
    const { terms: [made] } = await createTerms([termBody('Created.')], ACTOR);
    const first = (await docsOf(VOCAB_TERMS, made._id))[0];
    await replaceTerm(first._id, termBody('First edit.'), ACTOR, first.modified);
    return first;
});

// The slice, in a model store whose records are in Mongo; its view holds Geometry Type.
const raw = slice();
const version = raw.version.id;
const vocabulary = new Map(Object.entries(raw.terms).filter(([id]) => !isLocal(id)).map(([id, term]) => [id, vocabTermOf(id, term)]));
const models = modelStore({
    records: modelRecords,
    bases: (() => { throw new Error('No fork is written here'); }),
    vocabTerms: (async (ids) => new Map(ids.filter((id) => vocabulary.has(id)).map((id) => [id, vocabulary.get(id)]))),
    viewVocabularies: (async () => ({ 'mlv:c-0003f0': [{ term: 'mlv:c-0009a1', broader: null }] })),
});
await models.loadSnapshot(toSnapshot(toRecords(raw)), {}, ACTOR);
/** Save a model record from its first copy, and return the second save made from that same copy. */
const savedOnce = (async (kind, key, first, second) => {
    const read = await models.getRecord(version, kind, key);
    await models.saveRecord(version, kind, key, first(read.body), ACTOR, read.modified);
    return {
        again: () => models.saveRecord(version, kind, key, second(read.body), ACTOR, read.modified),
        stored: () => modelRecords().find({ _id: recordId(version, kind, key) }).toArray(),
    };
});

/**
 * [what is written; how: written once from its first copy, it returns the write made again from
 *  that copy, and how to read every document with the record's id; what else the refusal carries]
 */
const STALE = [
    ['a vocabulary term', (async () => {
        const first = await editedTerm();
        return { again: () => replaceTerm(first._id, termBody('Stale edit.'), ACTOR, first.modified), stored: () => docsOf(VOCAB_TERMS, first._id) };
    })],
    // An upsert would add a second document beside the view, which `stored` would read.
    ['a view', (async () => {
        const { _id: id } = await createView({ label: labelled('Conflict View'), definition: { en: 'Created.' }, member: [] }, ACTOR);
        const [first] = await docsOf(VOCAB_VIEWS, id);
        await saveView(id, { ...first, nodeWidth: 300 }, ACTOR, first.modified);
        return { again: () => saveView(id, { ...first, nodeWidth: 500 }, ACTOR, first.modified), stored: () => docsOf(VOCAB_VIEWS, id) };
    })],
    ['a controlled set', (async () => {
        const facet = (await listFacets()).find((one) => one.appliesTo === 'label');
        return { again: () => saveFacet(facet._id, facet, ACTOR, true, '1999-01-01T00:00:00.000Z'), stored: () => docsOf(VOCAB_FACETS, facet._id) };
    })],
    ['a model record', (() => savedOnce('class', 'mlv:c-000034', (body) => ({ ...body, deprecated: true }), (body) => ({ ...body, rank: 9 })))],
    ['an imported vocabulary\'s settings', (async () => {
        const settings = await models.getRecord(version, 'version', version);
        await models.saveRecord(version, 'version', version, { ...settings.body, vocabularyView: 'omc-cv' }, ACTOR, settings.modified);
        return savedOnce('vocabulary', 'mlv:c-0003f0', () => ({ strictness: 'closed' }), () => ({ strictness: 'suggested' }));
    }), (async (refused) => assert.deepStrictEqual(
        refused.current.entry, (await models.modelJson(version)).raw.vocabularies['mlv:c-0003f0'], 'carried beside the model entry the view gives them',
    ))],
];

for (const [name, make, also] of STALE) {
    test(`a stale write to ${name} is refused, and changes nothing`, async () => {
        const { again, stored } = await make();
        const [current, ...others] = await stored();
        const refused = await again().then(() => null, (err) => err);
        assert.equal(refused?.name, 'ConflictError', 'refused as stale');
        assert.ok(refused.message.includes(`changed by ${current.modifiedBy}`), refused.message);
        assert.deepStrictEqual(Object.fromEntries(Object.keys(current).map((key) => [key, refused.current[key]])), current, 'carrying the record as it now stands');
        assert.deepStrictEqual([await stored(), others], [[current], []], 'leaving the one document as it was');
        await also?.(refused);
    });
}

test('a write quoting the current stamp lands, and moves the stamp on', async () => {
    const first = await editedTerm();
    const [now] = await docsOf(VOCAB_TERMS, first._id);
    assert.deepStrictEqual([now.definition.en, now.modified !== first.modified], ['First edit.', true]);
});

test('a write quoting no stamp lands, as every client\'s did before stamps', async () => {
    const first = await editedTerm();
    await replaceTerm(first._id, termBody('Unconditional.'), ACTOR);
    assert.equal((await docsOf(VOCAB_TERMS, first._id))[0].definition.en, 'Unconditional.');
});
