/**
 * The duplicate matching: folding, plurals, "Entity", edit distance, and pairs recorded as
 * distinct (ADR-0006, type 1).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { duplicatePairs, nameMatch, similarTo } from './similar.js';

const term = ((id, pref, extra = {}) => ({
    _id: id, label: [{ value: pref, language: 'en', labelType: 'pref' }], ...extra,
}));

const NAMES = [
    ['case is ignored', 'Configuration', 'configuration', 'same'],
    ['camelCase reads as words', 'ambientOcclusion', 'Ambient Occlusion', 'same'],
    ['a trailing Entity is ignored', 'Asset Entity', 'Asset', 'same'],
    ['a plural matches', 'Assets', 'Asset', 'variant'],
    ['-ies matches -y', 'Categories', 'Category', 'variant'],
    ['-es matches after s, x, ch, sh', 'Boxes', 'Box', 'variant'],
    ['two edits apart, long enough', 'Colour Space', 'Color Space', 'close'],
    ['short names are not compared by distance', 'Shot', 'Shoe', null],
    ['unrelated names do not match', 'Asset', 'Character', null],
    ['three edits apart does not match', 'Narrative', 'Narrowing', null],
];
for (const [name, a, b, wanted] of NAMES) test(name, () => assert.equal(nameMatch(a, b), wanted));

const terms = [
    term('a', 'Editorial Sequence'),
    term('b', 'editorial sequence'),
    term('c', 'Character'),
    term('d', 'Costume', { link: [{ linkType: 'distinctFrom', term: 'e' }] }),
    term('e', 'Costume'),
    { _id: 'f', label: [{ value: 'Figure', labelType: 'pref' }, { value: 'Characters', labelType: 'alternate' }] },
    term('g', 'Analog Image', { status: 'deprecated', link: [{ linkType: 'replacedBy', term: 'h' }] }),
    term('h', 'Analog Images'),
    term('i', 'Props', { link: [{ linkType: 'replacedBy', term: 'j' }] }),
    term('j', 'Prop'),
];
const nearly = [term('p', 'Person'), term('v', 'Version'), term('r', 'Reason')];

const MATCHES = [
    ['similarTo finds matches on alternate labels, closest first', () => similarTo(['Character'], terms).map((one) => [one.id, one.how]), [['c', 'same'], ['f', 'variant']]],
    ['similarTo leaves out the term itself and terms it is distinct from', () => similarTo(['Costume'], terms, { self: terms[3] }), []],
    ['the report pairs each match once, leaving out distinct, replaced and deprecated pairs', () => duplicatePairs(terms).map((pair) => [pair.a, pair.b, pair.how]), [['a', 'b', 'same'], ['c', 'f', 'variant']]],
    ['names within two letters are offered while typing', () => similarTo(['Person'], nearly).map((one) => [one.id, one.how]), [['p', 'same'], ['r', 'close'], ['v', 'close']]],
    ['but never reported as duplicates', () => duplicatePairs(nearly), []],
];
for (const [name, got, wanted] of MATCHES) test(name, () => assert.deepStrictEqual(got(), wanted));
