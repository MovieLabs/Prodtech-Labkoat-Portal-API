/**
 * The vocabulary hierarchy rules, as rule cases (ADR-0006, type 1).
 *
 * Labkoat-Portal's `src/Components/Vocabulary/services/vocabularyRules.verify.mjs` holds these same
 * cases against its copy of the rules: change a case in both.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
    broaderOf, isBeneath, isHierarchical, listedOf, narrowestValues, pathTo, topValues,
} from './vocabularyRules.js';

// e's broader term is not one of the vocabulary's, so e sits at the top; x and y are a loop.
const nested = [
    { term: 'a', broader: null }, { term: 'b', broader: 'a' }, { term: 'c', broader: 'b' }, { term: 'd', broader: null }, { term: 'e', broader: 'gone' },
];
const loop = [{ term: 'x', broader: 'y' }, { term: 'y', broader: 'x' }];
const terms = ((values) => values.map((one) => one.term).join(''));
const at = ((values, term) => values.find((one) => one.term === term));

const CASES = [
    ['a value\'s broader value is one of the vocabulary\'s', () => broaderOf(nested, at(nested, 'b'))?.term, 'a'],
    ['a broader term the vocabulary lacks gives no broader value', () => broaderOf(nested, at(nested, 'e'))?.term, undefined],
    ['the top values are those whose broader term is not the vocabulary\'s', () => terms(topValues(nested)), 'ade'],
    ['the narrowest values have none beneath them', () => terms(narrowestValues(nested)), 'cde'],
    ['a vocabulary lists every value unless it says otherwise', () => terms(listedOf(nested)), 'abcde'],
    ['a vocabulary listing its top values lists those', () => terms(listedOf(nested, 'top')), 'ade'],
    ['a vocabulary listing its narrowest values lists those', () => terms(listedOf(nested, 'narrowest')), 'cde'],
    ['a vocabulary is hierarchical where a broader term is one of its own', () => isHierarchical(nested), true],
    ['a vocabulary whose broader terms are all missing is not hierarchical', () => isHierarchical([{ term: 'p', broader: 'gone' }]), false],
    ['an empty vocabulary is not hierarchical', () => isHierarchical([]), false],
    ['a value\'s path runs from the top down to it', () => terms(pathTo(nested, at(nested, 'c'))), 'abc'],
    ['a value whose broader term is missing is its own path', () => terms(pathTo(nested, at(nested, 'e'))), 'e'],
    ['a loop is walked once', () => terms(pathTo(loop, at(loop, 'x'))), 'yx'],
    ['a term is beneath its broader terms', () => isBeneath(nested, 'c', 'a'), true],
    ['a term is beneath itself', () => isBeneath(nested, 'c', 'c'), true],
    ['a term the vocabulary lacks is beneath itself', () => isBeneath(nested, 'z', 'z'), true],
    ['a term is not beneath its narrower terms', () => isBeneath(nested, 'a', 'c'), false],
    ['a term is not beneath a broader term the vocabulary lacks', () => isBeneath(nested, 'e', 'gone'), false],
    ['in a loop, each term is beneath the other', () => isBeneath(loop, 'y', 'x'), true],
    ['a loop has no top values', () => terms(topValues(loop)), ''],
];

for (const [name, got, wanted] of CASES) test(name, () => assert.deepStrictEqual(got(), wanted));
