/**
 * A term renders as the one line a document expects (ADR-0006, type 1).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { hasDefinition, termSnippet } from './snippet.js';

/** A term document in the shape the store holds. */
const term = ((labels, definition) => ({
    _id: 'mlv:c-000001',
    label: labels,
    ...(definition === undefined ? {} : { definition }),
}));
const pref = ((value) => [{ value, language: 'en', labelType: 'pref' }]);
const labels = [
    { value: 'asset', language: 'en', labelType: 'omcToken' },
    { value: 'Asset', language: 'en', labelType: 'pref' },
    { value: 'Thing', language: 'en', labelType: 'synonym' },
];

const SNIPPETS = [
    ['a term with a label and a definition', term(pref('Asset'), { en: 'A physical or digital object.' }), '**Asset**: A physical or digital object.'],
    ['the preferred label wins over every other type', term(labels, { en: 'A physical or digital object.' }), '**Asset**: A physical or digital object.'],
    ['a definition written across lines is collapsed', term(pref('Sequence'), { en: 'An ordered collection\n  of media used\n\nto organize.' }), '**Sequence**: An ordered collection of media used to organize.'],
    ['surrounding whitespace is trimmed', term(pref('Shot'), { en: '   A single take.   ' }), '**Shot**: A single take.'],
    ['a label carrying emphasis markers cannot break the bold', term(pref('5.1*EX_2'), { en: 'A channel layout.' }), '**5.1\\*EX\\_2**: A channel layout.'],
    ['a definition keeps the markdown its author wrote', term(pref('Camera'), { en: 'See *Lens* for the optics.' }), '**Camera**: See *Lens* for the optics.'],
    ['a term with no definition renders its label and the colon', term(pref('Anamorphic'), {}), '**Anamorphic**:'],
    ['a term with no definition field at all does the same', term(pref('Anamorphic'), undefined), '**Anamorphic**:'],
    ['an empty definition string counts as no definition', term(pref('Anamorphic'), { en: '   ' }), '**Anamorphic**:'],
];
for (const [name, doc, wanted] of SNIPPETS) test(name, () => assert.equal(termSnippet(doc), wanted));

const DEFINED = [
    ['hasDefinition is true when there is one', { en: 'A thing.' }, true],
    ['hasDefinition is false when there is none', {}, false],
    ['hasDefinition is false for whitespace', { en: '\n ' }, false],
];
for (const [name, definition, wanted] of DEFINED) test(name, () => assert.equal(hasDefinition(term(pref('Asset'), definition)), wanted));
