/**
 * Merging property terms of a Version: what the merge rewrites, and the merges it refuses
 * (ADR-0006, types 1 and 2).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { mergeTerms } from './mergeTerms.js';
import { record } from './records.js';

const keep = ((one) => one);
const at = ((kind, key, body) => record('v', kind, key, body));
const group = ((member, more = {}) => ({ is_a: null, properties: [{ property: member, types: [`class:${member}Held`], required: false }], ...more }));
/** Asset Group Members and Task Group Member, each a row of its own group, to be merged as Members. */
const STORED = [
    at('version', 'v', { entity: 'a' }),
    at('term', 'local:m1', { label: 'Asset Group Members', definition: 'The Assets.' }),
    at('term', 'local:m2', { label: 'Task Group Member', definition: 'The Tasks.' }),
    at('class', 'a', group('local:m1')),
    at('class', 't', group('local:m2')),
    at('property', 'local:m1', { json: { name: 'Member' } }),
    at('property', 'local:m2', { json: { name: 'Member' } }),
    at('edge', 'e', { domain: 't', forward: { path: ['local:m2'] } }),
];
const done = mergeTerms(STORED, 'local:m1', ['local:m2'], keep, { label: 'Members', definition: 'Holds the members of the group.' });
const bodyOf = ((kind, key) => done.records.find((one) => one.kind === kind && one.key === key)?.body);

test('rows and edge paths name the term kept, each row keeping what it holds', () => {
    assert.deepStrictEqual(
        [bodyOf('class', 't').properties, bodyOf('edge', 'e').forward.path],
        [[{ property: 'local:m1', types: ['class:local:m2Held'], required: false }], ['local:m1']],
    );
});

test('the merged term and property records go, and the kept term takes the wording', () => {
    assert.deepStrictEqual(
        [bodyOf('term', 'local:m2'), bodyOf('property', 'local:m2'), bodyOf('property', 'local:m1'), bodyOf('term', 'local:m1')],
        [undefined, undefined, { json: { name: 'Member' } }, { label: 'Members', definition: 'Holds the members of the group.' }],
    );
});

/** [what refuses the merge, the records, why] */
const REFUSED = [
    ['property records that differ', STORED.map((one) => (one.kind === 'property' && one.key === 'local:m2' ? at('property', 'local:m2', { json: { name: 'Task' } }) : one)), /differs/],
    ['a class left holding the term on its own row and an inherited one', [...STORED, at('class', 'below', group('local:m2', { is_a: 'a' }))],
        /below would hold local:m1 on more than one row/],
];
for (const [name, records, why] of REFUSED) test(`a merge is refused for ${name}`, () => assert.throws(() => mergeTerms(records, 'local:m1', ['local:m2'], keep), why));

test('a class holding the kept term twice before the merge does not refuse it', () => {
    const twice = at('class', 'twice', { is_a: null, properties: [...group('local:m1').properties, ...group('local:m1').properties] });
    assert.deepStrictEqual(mergeTerms([...STORED, twice], 'local:m1', ['local:m2'], keep).records.find((one) => one.key === 'twice'), twice);
});
