/**
 * The Dictionary rules: tag pairs, implied membership, plain-string tags, removal from a
 * Dictionary, the Dictionary list, links, the tags a view shows, and a Dictionary as SKOS
 * (ADR-0006, types 1, 2 and 6).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
    dictionaryMap, linkErrors, prepareDictionaryValues, tagPairsOf, withDictionaryInvariants, withoutDictionary,
} from './dictionaries.js';
import { dictionaryTriples, skosTriples } from './generators/skos.js';
import { viewTagsOf } from './tags.js';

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
const ctrl = { dictionary: 'omc', tag: 'ctrl-value' };
const entity = { dictionary: 'omc-model', tag: 'entity' };
const listed = prepareDictionaryValues([
    { label: { en: 'Creative Vocab' }, tags: ['entity', 'nope'] },
    { dictionary: 'omc', label: { en: 'OMC renamed' }, tags: [] },
], known);
const linkTypes = new Set(['replacedBy', 'distinctFrom', 'closeMatch']);
const viewed = { tag: [ctrl, entity] };

const RULES = [
    ['the Dictionary list is read by key', () => [...dictionaries.keys()], ['omc', 'omc-model']],
    ['a plain-string tag reads as an omc-model tag', () => tagPairsOf({ tag: ['entity'] }), [entity]],
    ['a tag pair makes the term a member of its Dictionary', () => tidy({ tag: [ctrl] }), { tag: [ctrl], dictionary: ['omc'] }],
    ['a tag not in its Dictionary\'s set is dropped, and implies nothing', () => tidy({ tag: [{ dictionary: 'omc', tag: 'entity' }] }), { tag: [] }],
    ['a pair in a Dictionary that does not exist is dropped', () => tidy({ tag: [{ dictionary: 'security', tag: 'entity' }], dictionary: ['security'] }), { tag: [], dictionary: [] }],
    ['plain-string tags are kept as strings, filtered by the tag list', () => tidy({ tag: ['entity', 'gone'] }), { tag: ['entity'] }],
    ['a repeated pair is kept once', () => tidy({ tag: [ctrl, ctrl] }).tag, [ctrl]],
    ['a term sending neither field gets neither', () => tidy({ status: 'published' }), { status: 'published' }],
    ['leaving a Dictionary drops its tags and keeps the others', () => withoutDictionary({ dictionary: ['omc', 'omc-model'], tag: [ctrl, entity] }, 'omc'), { dictionary: ['omc-model'], tag: [entity] }],
    ['leaving omc-model drops its plain-string tags', () => withoutDictionary({ dictionary: ['omc-model'], tag: ['entity'] }, 'omc-model').tag, []],
    ['a new Dictionary gets a key from its name, and its tag set keeps only listed tags', () => [listed.values[0].dictionary, listed.values[0].tags], ['creative-vocab', ['entity']]],
    ['a renamed Dictionary keeps its key, and nothing is wrong', () => [listed.values[1].dictionary, listed.errors], ['omc', []]],
    ['two Dictionaries with one name are refused', () => prepareDictionaryValues([{ label: { en: 'OMC' } }, { label: { en: 'omc' } }]).errors, ['"omc" is in the list twice']],
    ['a well-formed link passes', () => linkErrors({ _id: 'a', link: [{ linkType: 'replacedBy', term: 'b' }] }, linkTypes), []],
    ['an unknown kind of link is refused', () => linkErrors({ _id: 'a', link: [{ linkType: 'sameAs', term: 'b' }] }, linkTypes), ['"sameAs" is not a known kind of link. Use one of: replacedBy, distinctFrom, closeMatch']],
    ['a link to itself is refused', () => linkErrors({ _id: 'a', link: [{ linkType: 'closeMatch', term: 'a' }] }, linkTypes), ['A term cannot link to itself']],
    ['the same link twice is refused', () => linkErrors({ _id: 'a', link: [{ linkType: 'closeMatch', term: 'b' }, { linkType: 'closeMatch', term: 'b' }] }, linkTypes), ['The closeMatch link to b is there twice']],
    ['a view shows the term\'s tags in its own Dictionary', () => viewTagsOf(viewed, { dictionary: 'omc', tags: ['ctrl-value'] }), ['ctrl-value']],
    ['and not another Dictionary\'s', () => viewTagsOf(viewed, { dictionary: 'omc', tags: ['ctrl-value', 'entity'] }), ['ctrl-value']],
    ['a view with no Dictionary shows plain-string tags', () => viewTagsOf({ tag: ['entity'] }, { tags: ['entity'] }), ['entity']],
];
for (const [name, got, wanted] of RULES) test(name, () => assert.deepStrictEqual(got(), wanted));

// ---- a Dictionary as SKOS ----

const projections = new Map([
    ['label', new Map([['alternate', 'skos:altLabel']])],
    ['link', new Map([['replacedBy', 'dct:isReplacedBy']])],
]);
const { triples } = dictionaryTriples({
    dictionary: { key: 'omc', word: 'OMC', tags: new Set(['ctrl-value', 'entity']) },
    terms: [
        {
            _id: 'mlv:c-2',
            label: [{ value: 'Map Type', labelType: 'pref' }, { value: 'Map Kind', labelType: 'alternate' }],
            tag: [ctrl, { dictionary: 'creative', tag: 'entity' }],
        },
        { _id: 'mlv:c-1', label: [{ value: 'Asset', labelType: 'pref' }], link: [{ linkType: 'replacedBy', term: 'mlv:c-9' }] },
    ],
    tagLabels: new Map([['ctrl-value', 'Ctrl-Value']]),
    projections,
});
const said = ((subject, predicate) => triples.filter((one) => one.subject === subject && one.predicate === predicate)
    .map((one) => one.object.id ?? one.object.value));
const viewTriples = ((view) => skosTriples({
    view, terms: new Map(), placements: [], suppressed: [], language: 'en',
}, projections).triples);

const SKOS = [
    ['the Dictionary is a collection', () => said('mlv:d-omc', 'rdf:type'), ['skos:Collection']],
    ['its members are every term, in id order, then each tag some member carries', () => said('mlv:d-omc', 'skos:member'), ['mlv:c-1', 'mlv:c-2', 'mlv:d-omc.ctrl-value']],
    ['a tag is a collection of the terms carrying it in this Dictionary, named from the tag list', () => [said('mlv:d-omc.ctrl-value', 'skos:member'), said('mlv:d-omc.ctrl-value', 'skos:prefLabel')], [['mlv:c-2'], ['Ctrl-Value']]],
    ['a tag of another Dictionary is no collection here', () => said('mlv:d-omc.entity', 'rdf:type'), []],
    ['terms carry labels and links through their facets', () => [said('mlv:c-2', 'skos:altLabel'), said('mlv:c-1', 'dct:isReplacedBy')], [['Map Kind'], ['mlv:c-9']]],
    ['and no structure', () => triples.filter((one) => /broader|narrower|inScheme|TopConcept/.test(one.predicate)), []],
    ['a view export makes the view a member of its Dictionary', () => viewTriples({ _id: 'view:media', dictionary: 'omc', label: [] })
        .filter((one) => one.subject === 'mlv:d-omc').map((one) => [one.predicate, one.object.id]), [['rdf:type', 'skos:Collection'], ['skos:member', 'mlv:v-media']]],
    ['and says nothing of one when it has none', () => viewTriples({ _id: 'view:media', label: [] }).filter((one) => one.subject.startsWith('mlv:d-')), []],
];
for (const [name, got, wanted] of SKOS) test(name, () => assert.deepStrictEqual(got(), wanted));
