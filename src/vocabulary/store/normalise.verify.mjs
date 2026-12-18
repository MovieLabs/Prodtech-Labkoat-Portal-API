/**
 * A term is tidied before it is stored: a definition gets its final full stop, in every language, and
 * nothing else does (ADR-0006, type 1).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { normaliseTerm } from './normalise.js';

/** The English definition a term is stored with, given the one typed. */
const stored = ((definition) => normaliseTerm({ _id: 'mlv:c-x', label: [], definition: { en: definition } }).definition.en);

const DEFINITIONS = [
    ['a full stop is added after a word', 'A temporally ordered sequence of Images', 'A temporally ordered sequence of Images.'],
    ['after a digit', 'Arithmetic ISO scale as defined in ISO 12232', 'Arithmetic ISO scale as defined in ISO 12232.'],
    ['after a closing bracket', 'A frame rate (frames per second)', 'A frame rate (frames per second).'],
    ['after a closing quote', 'Volumetric (“deep”) shadow map, called “deep”', 'Volumetric (“deep”) shadow map, called “deep”.'],
    ['after a letter outside English', 'Un plan établi', 'Un plan établi.'],
    ['a full stop inside a closing quote ends it', 'One of "Dialog", "Effects", or "Music."', 'One of "Dialog", "Effects", or "Music."'],
    ['a question in brackets ends it', 'A security architecture.  (Do we want this?)', 'A security architecture.  (Do we want this?)'],
    ['after a decimal number', 'Introduced in OMC v2.6', 'Introduced in OMC v2.6.'],
    ['after a German closing quote', 'Ein Begriff wie „Musik“', 'Ein Begriff wie „Musik“.'],
    ['after French guillemets, spaced or not', 'Une ombre « profonde »', 'Une ombre « profonde ».'],
    ['after a letter whose accent is typed as its own mark', 'Une entite\u0301', 'Une entite\u0301.'],
    ['after code', 'Set to `true`', 'Set to `true`.'],
    ['Chinese is left as written', '一个镜头', '一个镜头'],
    ['Thai is left as written', 'คำ', 'คำ'],
    ['a markdown footnote after a full stop ends it', 'Dictionaries often include synonyms.[^1]', 'Dictionaries often include synonyms.[^1]'],
    ['a footnote after a quoted full stop ends it', 'One of "Music."1', 'One of "Music."1'],
    ['a footnote number after a full stop ends it', 'Dictionaries often include synonyms.1', 'Dictionaries often include synonyms.1'],
    ['after emphasis', 'A map called *deep*', 'A map called *deep*.'],
    ['a full stop already there is kept', 'An Asset used to depict a Narrative Prop.', 'An Asset used to depict a Narrative Prop.'],
    ['a question mark ends it', 'Is it ordered?', 'Is it ordered?'],
    ['an exclamation mark ends it', 'Never!', 'Never!'],
    ['a trailing comma is left for a person', 'Department that styles hair and is responsible for wigs,', 'Department that styles hair and is responsible for wigs,'],
    ['a trailing colon is left', 'One of the following:', 'One of the following:'],
    ['a trailing dash is left', 'A list of terms -', 'A list of terms -'],
    ['whitespace is trimmed before the stop', '\nFocal lengths from 6 mm to 8 mm  \n', 'Focal lengths from 6 mm to 8 mm.'],
    ['paragraphs are kept', 'First paragraph.\r\n\r\nSecond paragraph', 'First paragraph.\n\nSecond paragraph.'],
    ['whitespace alone becomes empty', '   ', ''],
];
for (const [name, typed, wanted] of DEFINITIONS) test(name, () => assert.equal(stored(typed), wanted));

test('every language of a definition gets one; a note and a label do not', () => {
    const term = normaliseTerm({
        _id: 'mlv:c-x',
        label: [{ value: ' Moving Image ', language: 'en', labelType: 'pref' }],
        definition: { en: 'A temporally ordered sequence of Images', fr: 'Une suite ordonnée' },
        note: [{ value: 'No full stop on a note', noteType: 'editorial' }],
    });
    assert.deepStrictEqual(
        [term.definition, term.note[0].value, term.label[0].value],
        [{ en: 'A temporally ordered sequence of Images.', fr: 'Une suite ordonnée.' }, 'No full stop on a note', 'Moving Image'],
    );
});

test('a term without a definition gains none', () => assert.equal(normaliseTerm({ _id: 'mlv:c-y', label: [] }).definition, undefined));
