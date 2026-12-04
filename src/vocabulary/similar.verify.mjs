/**
 * Runnable check of the duplicate matching: folding, plurals, "Entity", edit distance, and pairs
 * recorded as distinct.
 *
 * `node src/vocabulary/similar.verify.mjs`
 *
 * Pure functions only. Throws on failure; prints a summary on success.
 */

import { duplicatePairs, nameMatch, similarTo } from './similar.js';

let checked = 0;

/**
 * @param {string} what
 * @param {*} got
 * @param {*} wanted
 */
function same(what, got, wanted) {
    if (JSON.stringify(got) !== JSON.stringify(wanted)) {
        throw new Error(`${what}\n  got:    ${JSON.stringify(got)}\n  wanted: ${JSON.stringify(wanted)}`);
    }
    checked += 1;
}

const term = ((id, pref, extra = {}) => ({
    _id: id, label: [{ value: pref, language: 'en', labelType: 'pref' }], ...extra,
}));

same('case is ignored', nameMatch('Configuration', 'configuration'), 'same');
same('camelCase reads as words', nameMatch('ambientOcclusion', 'Ambient Occlusion'), 'same');
same('a trailing Entity is ignored', nameMatch('Asset Entity', 'Asset'), 'same');
same('a plural matches', nameMatch('Assets', 'Asset'), 'variant');
same('-ies matches -y', nameMatch('Categories', 'Category'), 'variant');
same('-es matches after s, x, ch, sh', nameMatch('Boxes', 'Box'), 'variant');
same('two edits apart, long enough', nameMatch('Colour Space', 'Color Space'), 'close');
same('short names are not compared by distance', nameMatch('Shot', 'Shoe'), null);
same('unrelated names do not match', nameMatch('Asset', 'Character'), null);
same('three edits apart does not match', nameMatch('Narrative', 'Narrowing'), null);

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

same(
    'similarTo finds matches on alternate labels, closest first',
    similarTo(['Character'], terms).map((one) => [one.id, one.how]),
    [['c', 'same'], ['f', 'variant']],
);
same(
    'similarTo leaves out the term itself and terms it is distinct from',
    similarTo(['Costume'], terms, { self: terms[3] }).map((one) => one.id),
    [],
);
same(
    'the report pairs each match once, leaving out distinct, replaced and deprecated pairs',
    duplicatePairs(terms).map((pair) => [pair.a, pair.b, pair.how]),
    [['a', 'b', 'same'], ['c', 'f', 'variant']],
);

const nearly = [term('p', 'Person'), term('v', 'Version'), term('r', 'Reason')];
same(
    'names within two letters are offered while typing',
    similarTo(['Person'], nearly).map((one) => [one.id, one.how]),
    [['p', 'same'], ['r', 'close'], ['v', 'close']],
);
same('but never reported as duplicates', duplicatePairs(nearly), []);

console.log(`similar: ${checked} checks passed`);
