/**
 * The pass ending a Version's local terms: what it drops, merges, leaves and mints, and the swap to
 * the minted ids (ADR-0006, types 1 and 2). `tools/model/local-terms.mjs` runs it.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { planLocalTerms, swapMinted } from './localTerms.js';
import { record } from './records.js';

const keep = ((one) => one);
const at = ((kind, key, body) => record('v', kind, key, body));
const row = ((property, types) => ({ property, types, required: false }));
const term = ((key, label, definition = '') => at('term', key, { label, definition }));

const RECORDS = [
    at('version', 'v', { entity: 'root', json: { schemaVersion: 'x:' } }),
    at('class', 'root', { abstract: true, is_a: null, properties: [] }),
    at('class', 'asset', { abstract: false, is_a: 'root', properties: [row('local:place2', ['class:local:place']), row('local:size', ['string'])] }),
    at('class', 'kit', { abstract: false, is_a: 'root', properties: [row('local:size2', ['string']), row('local:weight', ['string']), row('local:weight2', ['integer'])] }),
    at('class', 'local:place', { abstract: false, is_a: null, properties: [] }),
    at('verb', 'local:has', { pair: 'local:had' }),
    at('verb', 'local:had', { pair: 'local:has' }),
    at('property', 'local:place2', { json: { name: 'place' } }),
    term('local:place', 'Place', 'Where it is.'),
    term('local:place2', 'Place'),
    term('local:size', 'Size'),
    term('local:size2', 'Size', 'How big it is.'),
    term('local:weight', 'Weight', 'How heavy it is.'),
    term('local:weight2', 'Weight', 'What it counts for.'),
    term('local:has', 'has'),
    term('local:had', 'has'),
    term('local:unused', 'Unused'),
];
const plan = planLocalTerms(RECORDS, keep);
const bodyOf = ((records, kind, key) => records.find((one) => one.kind === kind && one.key === key)?.body);

const CASES = [
    ['a local term nothing names is dropped', () => plan.dropped, ['local:unused']],
    ['a property sharing a class\'s label is merged into the class\'s term, and terms sharing one into the plainer id', () => plan.merged.map(({ into, from }) => [into, from]),
        [['local:place', ['local:place2']], ['local:size', ['local:size2']]]],
    ['the merged row names the kept term, which takes the property record', () => [bodyOf(plan.records, 'class', 'asset').properties[0].property, bodyOf(plan.records, 'property', 'local:place')],
        ['local:place', { json: { name: 'place' } }]],
    ['terms that cannot be merged are left, with why', () => plan.refused.map(({ ids, reason }) => [ids, reason.replace(/:.*/, '')]),
        [[['local:weight', 'local:weight2'], 'they are defined differently'], [['local:has', 'local:had'], 'local']]],
    ['the kept term takes the definition the one merged into it had', () => plan.toMint.find(({ id }) => id === 'local:size').definition, 'How big it is.'],
    ['the rest are minted, with their wording', () => plan.toMint.map(({ id, definition }) => [id, definition]),
        [['local:place', 'Where it is.'], ['local:size', 'How big it is.'], ['local:weight', 'How heavy it is.'], ['local:weight2', 'What it counts for.'], ['local:has', ''], ['local:had', '']]],
];
for (const [name, got, wanted] of CASES) test(name, () => assert.deepStrictEqual(got(), wanted));

test('a minted id takes the local id\'s place in every record, its term record gone', () => {
    const swapped = swapMinted(plan.records, new Map([['local:place', 'mlv:c-0009ff'], ['local:has', 'mlv:c-0009fe']]), keep);
    assert.deepStrictEqual([
        bodyOf(swapped, 'class', 'asset').properties[0],
        Boolean(bodyOf(swapped, 'class', 'mlv:c-0009ff')),
        bodyOf(swapped, 'verb', 'local:had'),
        swapped.some((one) => one.kind === 'term' && ['local:place', 'local:has'].includes(one.key)),
    ], [row('mlv:c-0009ff', ['class:mlv:c-0009ff']), true, { pair: 'mlv:c-0009fe' }, false]);
});
