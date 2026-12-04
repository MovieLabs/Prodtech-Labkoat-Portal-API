/**
 * Runnable check of the Dictionary rules: tag pairs, implied membership, plain-string tags, removal
 * from a Dictionary, the Dictionary list, links and the tags a view shows.
 *
 * `node src/vocabulary/dictionaries.verify.mjs`
 *
 * Pure functions only, so no database. Throws on failure; prints a summary on success.
 */

import {
    dictionaryMap, linkErrors, prepareDictionaryValues, tagPairsOf, withDictionaryInvariants, withoutDictionary,
} from './dictionaries.js';
import { viewTagsOf } from './tags.js';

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

const facets = [
    { appliesTo: 'tag', key: 'tag', values: [{ tag: 'entity' }, { tag: 'ctrl-value' }, { tag: 'mixin' }] },
    {
        appliesTo: 'dictionary',
        key: 'dictionary',
        values: [
            { dictionary: 'omc', label: { en: 'OMC' }, tags: ['ctrl-value'] },
            { dictionary: 'omc-model', label: { en: 'OMC-Model' }, tags: ['entity', 'mixin'] },
        ],
    },
];
const dictionaries = dictionaryMap(facets);
const known = new Set(['entity', 'ctrl-value', 'mixin']);
const tidy = ((term) => withDictionaryInvariants(term, dictionaries, known));

// ---- reading ----

same('the Dictionary list is read by key', [...dictionaries.keys()], ['omc', 'omc-model']);
same('a plain-string tag reads as an omc-model tag', tagPairsOf({ tag: ['entity'] }), [{ dictionary: 'omc-model', tag: 'entity' }]);

// ---- invariants ----

same(
    'a tag pair makes the term a member of its Dictionary',
    tidy({ tag: [{ dictionary: 'omc', tag: 'ctrl-value' }] }),
    { tag: [{ dictionary: 'omc', tag: 'ctrl-value' }], dictionary: ['omc'] },
);
same(
    'a tag not in its Dictionary’s set is dropped, and implies nothing',
    tidy({ tag: [{ dictionary: 'omc', tag: 'entity' }] }),
    { tag: [] },
);
same(
    'a pair in a Dictionary that does not exist is dropped',
    tidy({ tag: [{ dictionary: 'security', tag: 'entity' }], dictionary: ['security'] }),
    { tag: [], dictionary: [] },
);
same(
    'plain-string tags are kept as strings, filtered by the tag list',
    tidy({ tag: ['entity', 'gone'] }),
    { tag: ['entity'] },
);
same(
    'a repeated pair is kept once',
    tidy({ tag: [{ dictionary: 'omc', tag: 'ctrl-value' }, { dictionary: 'omc', tag: 'ctrl-value' }] }).tag,
    [{ dictionary: 'omc', tag: 'ctrl-value' }],
);
same(
    'a term sending neither field gets neither',
    tidy({ status: 'published' }),
    { status: 'published' },
);

// ---- leaving a Dictionary ----

same(
    'leaving a Dictionary drops its tags and keeps the others',
    withoutDictionary({
        dictionary: ['omc', 'omc-model'],
        tag: [{ dictionary: 'omc', tag: 'ctrl-value' }, { dictionary: 'omc-model', tag: 'entity' }],
    }, 'omc'),
    { dictionary: ['omc-model'], tag: [{ dictionary: 'omc-model', tag: 'entity' }] },
);
same(
    'leaving omc-model drops its plain-string tags',
    withoutDictionary({ dictionary: ['omc-model'], tag: ['entity'] }, 'omc-model').tag,
    [],
);

// ---- the Dictionary list ----

{
    const { values, errors } = prepareDictionaryValues([
        { label: { en: 'Creative Vocab' }, tags: ['entity', 'nope'] },
        { dictionary: 'omc', label: { en: 'OMC renamed' }, tags: [] },
    ], known);
    same('a new Dictionary gets a key from its name', values[0].dictionary, 'creative-vocab');
    same('its tag set keeps only listed tags', values[0].tags, ['entity']);
    same('a renamed Dictionary keeps its key', values[1].dictionary, 'omc');
    same('and nothing is wrong', errors, []);
}
same(
    'two Dictionaries with one name are refused',
    prepareDictionaryValues([{ label: { en: 'OMC' } }, { label: { en: 'omc' } }]).errors.length > 0,
    true,
);

// ---- links ----

const linkTypes = new Set(['replacedBy', 'distinctFrom', 'closeMatch']);
same('a well-formed link passes', linkErrors({ _id: 'a', link: [{ linkType: 'replacedBy', term: 'b' }] }, linkTypes), []);
same('an unknown kind is refused', linkErrors({ _id: 'a', link: [{ linkType: 'sameAs', term: 'b' }] }, linkTypes).length, 1);
same('a link to itself is refused', linkErrors({ _id: 'a', link: [{ linkType: 'closeMatch', term: 'a' }] }, linkTypes).length, 1);
same(
    'the same link twice is refused',
    linkErrors({ _id: 'a', link: [{ linkType: 'closeMatch', term: 'b' }, { linkType: 'closeMatch', term: 'b' }] }, linkTypes).length,
    1,
);

// ---- what a view shows ----

const term = { tag: [{ dictionary: 'omc', tag: 'ctrl-value' }, { dictionary: 'omc-model', tag: 'entity' }] };
same('a view shows the term’s tags in its own Dictionary', viewTagsOf(term, { dictionary: 'omc', tags: ['ctrl-value'] }), ['ctrl-value']);
same('and not another Dictionary’s', viewTagsOf(term, { dictionary: 'omc', tags: ['ctrl-value', 'entity'] }), ['ctrl-value']);
same('a view with no Dictionary shows plain-string tags', viewTagsOf({ tag: ['entity'] }, { tags: ['entity'] }), ['entity']);

console.log(`dictionaries: ${checked} checks passed`);
