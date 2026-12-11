/**
 * Runnable check of the vocabulary hierarchy rules.
 *
 * `node src/model/vocabularyRules.verify.mjs`
 *
 * Labkoat-Portal's `src/Components/Vocabulary/services/vocabularyRules.verify.mjs` holds these same
 * cases against its mirror of the rules: change a case in both, or the two sides disagree about
 * what a vocabulary lists.
 *
 * Throws on failure; prints a summary on success.
 */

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
    ['a value\'s broader value is one of the vocabulary\'s', `${broaderOf(nested, at(nested, 'b'))?.term} ${broaderOf(nested, at(nested, 'e'))?.term}`, 'a undefined'],
    ['the top values are those whose broader term is not the vocabulary\'s', terms(topValues(nested)), 'ade'],
    ['the narrowest values have none beneath them', terms(narrowestValues(nested)), 'cde'],
    ['a vocabulary lists every value, the top ones, or the narrowest', [undefined, 'top', 'narrowest'].map((listed) => terms(listedOf(nested, listed))).join(' '), 'abcde ade cde'],
    ['a vocabulary is hierarchical where a broader term is one of its own', [nested, [{ term: 'p', broader: 'gone' }], []].map(isHierarchical).join(), 'true,false,false'],
    ['a value\'s path runs from the top down to it', [terms(pathTo(nested, at(nested, 'c'))), terms(pathTo(nested, at(nested, 'e')))].join(' '), 'abc e'],
    ['a loop is walked once', terms(pathTo(loop, at(loop, 'x'))), 'yx'],
    ['a term is beneath itself and its broader terms, not its narrower ones, nor a missing broader term',
        [['c', 'a'], ['c', 'c'], ['a', 'c'], ['e', 'gone'], ['z', 'z']].map(([term, other]) => isBeneath(nested, term, other)).join(), 'true,true,false,false,true'],
    ['in a loop, each term is beneath the other', `${isBeneath(loop, 'y', 'x')} ${terms(topValues(loop))}`, 'true '],
];

CASES.forEach(([what, got, wanted]) => {
    if (got !== wanted) throw new Error(`${what}\n  got ${JSON.stringify(got)}, wanted ${JSON.stringify(wanted)}`);
});
console.log(`vocabularyRules: ${CASES.length} checks pass`);
