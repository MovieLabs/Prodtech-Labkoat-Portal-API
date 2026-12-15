/**
 * Importing a Version's vocabularies from a vocabulary view: what the import rewrites in the
 * Version's records (ADR-0006, type 1).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { cvImport } from './cvImport.js';
import { record } from './records.js';

const keep = ((one) => one);
const v = 'vx';
const OWN = [
    record(v, 'version', v, { label: 'X', entity: 'mlv:c-000001' }),
    record(v, 'vocabulary', 'local:mix', { strictness: 'suggested', values: [{ term: 'local:mixFinal', broader: null }, { term: 'mlv:c-0000aa', broader: null, json: { name: 'tv' } }] }),
    record(v, 'vocabulary', 'mlv:c-0000dd', { strictness: 'closed', values: [{ term: 'local:dupFinal', broader: null }] }),
    record(v, 'class', 'mlv:c-000001', {
        is_a: null,
        properties: [
            { property: 'local:mix', types: ['string'], vocabulary: 'local:mix', required: false },
            { property: 'mlv:c-0000dd', types: ['string'], vocabulary: 'mlv:c-0000dd', required: false },
        ],
    }),
    record(v, 'edge', 'local:e1', {
        domain: 'mlv:c-000001', range: 'mlv:c-000001', forward: { verb: 'local:has' }, narrow: { range: 'local:mixFinal' },
    }),
    record(v, 'term', 'local:mix', { label: 'Mix', definition: '' }),
    record(v, 'term', 'local:mixFinal', { label: 'finalDeliverable', definition: '' }),
    record(v, 'term', 'local:dupFinal', { label: 'finalDeliverable', definition: '' }),
];
const imported = cvImport(OWN, {
    view: 'view:cv',
    vocabularies: [
        { model: 'local:mix', head: 'mlv:c-0000bb', values: [{ model: 'local:mixFinal', term: 'mlv:c-0000cc', json: { name: 'finalDeliverable' } }, { model: 'mlv:c-0000aa', term: 'mlv:c-0000aa' }] },
        { model: 'mlv:c-0000dd', head: 'mlv:c-0000bb', values: [{ model: 'local:dupFinal', term: 'mlv:c-0000cc' }] },
    ],
}, keep).records;
const moved = cvImport(OWN, { view: 'view:cv', vocabularies: [{ model: 'local:mix', head: 'mlv:c-0000ee', sameTerm: true, values: [] }] }, keep).records;
const bodyOf = ((records, kind, key) => records.find((one) => one.kind === kind && one.key === key)?.body);
const rowAt = ((records, property) => bodyOf(records, 'class', 'mlv:c-000001').properties.find((row) => row.property === property));

const CASES = [
    ['a vocabulary is kept under its head, with its settings and its values\' JSON names, its values gone',
        () => ['mlv:c-0000bb', 'local:mix', 'mlv:c-0000dd'].map((key) => bodyOf(imported, 'vocabulary', key)),
        [{ strictness: 'suggested', valueSettings: { 'mlv:c-0000cc': { json: { name: 'finalDeliverable' } }, 'mlv:c-0000aa': { json: { name: 'tv' } } } }, undefined, undefined]],
    ['each row takes its vocabulary\'s head, keeping its own term',
        () => [rowAt(imported, 'local:mix').vocabulary, rowAt(imported, 'mlv:c-0000dd').vocabulary, bodyOf(imported, 'term', 'local:mix')],
        ['mlv:c-0000bb', 'mlv:c-0000bb', { label: 'Mix', definition: '' }]],
    ['a local value is the vocabulary\'s term wherever it is named, and its own term goes',
        () => [bodyOf(imported, 'edge', 'local:e1').narrow.range, bodyOf(imported, 'term', 'local:mixFinal'), bodyOf(imported, 'term', 'local:dupFinal')],
        ['mlv:c-0000cc', undefined, undefined]],
    ['the Version imports from the view', () => bodyOf(imported, 'version', v).vocabularyView, 'view:cv'],
    ['a head made from the model\'s own term takes its place, the property sharing it moving too',
        () => [Boolean(bodyOf(moved, 'vocabulary', 'mlv:c-0000ee')), rowAt(moved, 'mlv:c-0000ee')?.vocabulary, rowAt(moved, 'local:mix'), bodyOf(moved, 'term', 'local:mix')],
        [true, 'mlv:c-0000ee', undefined, undefined]],
];
for (const [name, got, wanted] of CASES) test(name, () => assert.deepStrictEqual(got(), wanted));
