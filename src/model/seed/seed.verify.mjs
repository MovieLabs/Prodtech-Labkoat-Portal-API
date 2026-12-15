/**
 * Seeding a model: reading a generated JSON Schema back, assembling from it a model that generates
 * the same schema, and reading the model documents and laying them over a seed (ADR-0006, types 1 and 7).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkModel } from '../check.js';
import { slice } from '../fixtures/slice.mjs';
import { openModel } from '../openModel.js';
import { lowerFirst } from '../serializations/casing.js';
import { genJsonSchema, openJson } from '../serializations/json/index.js';
import { parity } from '../serializations/json/parity.js';

import { applyDocs } from './applyDocs.js';
import { assemble } from './assemble.js';
import { className, matchTerms } from './matchTerms.js';
import { swatchOf } from './presentation.js';
import {
    readAttribute, readCaption, readDocs, readRelationship,
} from './readDocs.js';
import { readSchema } from './readSchema.js';
import { seedEdges } from './seedEdges.js';

const ASSET = 'mlv:c-000034';
const STRUCTURE = 'mlv:c-000035';
const raw = slice();
const model = openModel(raw);
const json = openJson(model);
const schema = genJsonSchema(model);
const errorsOf = ((m) => checkModel(m).filter((one) => one.severity === 'error').map((one) => `${one.where}: ${one.message}`));

// ---- the generated schema, read back ----

const read = readSchema(schema);
const readClass = ((name) => read.classes.find((one) => one.name === name));
const keysOf = ((rows) => rows.map((row) => row.key));
const assetRow = ((key) => readClass('Asset').rows.find((row) => row.key === key));

const READ = [
    ['the reader finds nothing it cannot place', () => read.findings, []],
    ['Asset is read as an Entity with its rows, inherited ones included', () => [readClass('Asset')?.kind, keysOf(readClass('Asset').rows)],
        ['entity', model.allRows(ASSET).map((row) => json.jsonKey(row.property))]],
    ['an intrinsic edge is read as an edge to its Entity', () => [Boolean(assetRow('AssetStructure').value.edge), assetRow('AssetStructure').value.types[0].class, assetRow('AssetStructure').max],
        [true, 'AssetStructure', 1]],
    ['a required row is read with min 1', () => assetRow('identifier').min, 1],
    ['the Subclass-only rows are read from the open properties object', () => keysOf(readClass('AssetStructureProperties').rows),
        model.subclassOnlyRows(STRUCTURE).map((row) => json.jsonKey(row.property))],
    ['a closed class is read as closed, the open properties object as open', () => [readClass('Identifier').closed, readClass('AssetStructureProperties').closed].map(Boolean), [true, false]],
];
for (const [name, got, wanted] of READ) test(name, () => assert.deepStrictEqual(got(), wanted));

// ---- a model seeded from it generates the same schema ----

// The slice's terms as the vocabulary holds them, each with its JSON name as token, and an Entity
// Structure nesting each class under its parent, its properties beside its Subclasses.
const tokens = new Map();
Object.keys(raw.properties).forEach((id) => tokens.set(id, lowerFirst(json.jsonKey(id))));
Object.keys(raw.classes).forEach((id) => tokens.set(id, lowerFirst(json.className(id))));
Object.entries(raw.vocabularies).forEach(([id, vocabulary]) => vocabulary.values.forEach((value) => {
    if (!tokens.has(value.term)) tokens.set(value.term, json.valueName(id, value).split('.').pop());
}));
const vocabTerms = Object.entries(raw.terms).map(([id, term]) => ({
    _id: id,
    label: [
        { value: term.label, language: 'en', labelType: 'pref' },
        ...(tokens.has(id) ? [{ value: tokens.get(id), language: 'en', labelType: 'omcToken' }] : []),
    ],
    definition: { en: term.definition },
    status: term.status,
}));
const nodeOf = ((id) => ({
    id,
    label: raw.terms[id].label,
    collection: 'view:test',
    tags: [],
    children: [
        ...raw.classes[id].properties.map((row) => ({
            id: row.property, label: raw.terms[row.property].label, collection: id, tags: [], children: [],
        })),
        ...model.subclasses(id).map(nodeOf),
    ],
}));
const structure = { view: { id: 'view:test' }, tree: Object.keys(raw.classes).filter((id) => !raw.classes[id].is_a).map(nodeOf) };
const { raw: seeded } = assemble(read, matchTerms(read, vocabTerms, structure), raw.version, 'mlv:c-000552');
// As the seed does given no edge records: an edge for each intrinsic row.
seeded.edges = seedEdges([], openModel(seeded)).edges;
const seededModel = openModel(seeded);
const typedBelow = ((m) => Object.keys(m.raw.classes).filter((id) => openJson(m).typeRoot(id) === STRUCTURE).sort());

const SEEDED = [
    ['seeding gives an Entity\'s intrinsic row an edge, with no inverse yet',
        () => seeded.edges.filter((edge) => edge.domain === ASSET && edge.forward.path?.join() === STRUCTURE).map((edge) => edge.reverse), [null]],
    ['the seeded model passes the model check', () => errorsOf(seededModel), []],
    ['the seed finds the Subclasses each Type value names', () => typedBelow(seededModel), typedBelow(model)],
    ['the schema generated from the seed matches the first, key by key', () => parity(schema, genJsonSchema(seededModel)), []],
];
for (const [name, got, wanted] of SEEDED) test(name, () => assert.deepStrictEqual(got(), wanted));

// ---- the model documents, read ----

const CLASS_NAMES = [
    ['a label\'s words are joined, each capitalised', 'Narrative Set Dressing', 'NarrativeSetDressing'],
    ['punctuation is dropped', 'Digital Audio-Visual', 'DigitalAudioVisual'],
    ['a camelCase label keeps its inner capitals', 'fileName', 'FileName'],
];
for (const [name, label, wanted] of CLASS_NAMES) test(`a class's RDF name: ${name}`, () => assert.equal(className(label), wanted));

const READER = [
    ['a relationship\'s verbs and its […], a reverse written after its arrow', () => readRelationship('*for→ \\[…\\]*<br>*←has*'),
        { forward: { verb: 'for', many: true }, reverse: { verb: 'has', many: false } }],
    ['or before it', () => readRelationship('usedAt→\\[…\\]<br>uses←').reverse, { verb: 'uses', many: false }],
    ['an attribute\'s name, its arrow, its […] and its back edge', () => readAttribute('*Member*\\[…\\]→<br>←memberOf'), {
        name: 'Member', relationship: true, many: true, back: ['memberOf'], italic: true, grouped: false,
    }],
    ['a caption\'s class and parent', () => readCaption('Attributes for Narrative Prop (subclass of Narrative Object); member of Portrayable'),
        { kind: 'attributes', subject: { name: 'Narrative Prop' }, parent: 'Narrative Object' }],
    ['a header colour is the swatch whose light fill it is, and another colour is none', () => ['#EBDEF0', '#2980B9', '#123456'].map(swatchOf), ['purple.100', 'blue.500', null]],
];
for (const [name, got, wanted] of READER) test(name, () => assert.deepStrictEqual(got(), wanted));

// ---- the documents, laid over the seed ----

const DOCUMENTS = {
    'ML_Ontology_Pt3_Assets_v3.0.md': [
        '# Part 3: Assets', '', '## Digital Object', '',
        '*Attributes for Digital Object (subclass of Asset',
        'Structure)*', '',
        '| **Attribute** | **Type** | **Description** |', '|----|----|----|',
        '| Codec | String | |', '',
        '*Attributes for Asset (subclass of Entity)*', '',
        '| **Attribute** | **Type** | **Description** |', '|----|----|----|',
        '| *Asset Structure*<br>←describes | *Asset Structure* | |', '',
        '*Relationships for Asset*', '',
        '| **Domain** | **Relationship** | **Range** | **Notes** |', '|----|----|----|----|',
        '| *Asset\\[Audio\\]* | has→\\[…\\]<br>←for | *Asset Structure* | A note. |',
        '| | refinedBy→<br>←refines | *Asset* | |',
    ].join('\n'),
};
const documents = readDocs(DOCUMENTS);
const { raw: laid, changes } = applyDocs(raw, documents);
const laidModel = openModel(laid);
const holdsCodec = ((id) => laid.classes[id].properties.some((row) => laidModel.label(row.property) === 'Codec'));
const verbNamed = ((edge, end) => laidModel.label(edge[end].verb ?? ''));

const LAID = [
    ['a wrapped caption is one, and a blank Domain is the row above\'s', () => [documents.tables.length, documents.tables[0].parent, documents.tables[2].rows[1][0]], [3, 'Asset Structure', '']],
    ['a Part is a subset naming its document, and the classes it gives join it', () => [laid.version.subsets.Part3?.docs.path, laid.classes[ASSET].inSubset.includes('Part3')],
        ['ML_Ontology_Pt3_Assets_v3.0.md', true]],
    ['a row the documents give a class is taken off its Subclasses, which inherit it', () => [holdsCodec('mlv:c-000481'), holdsCodec('mlv:c-00003D')], [true, false]],
    ['an attribute\'s back edge becomes the intrinsic edge\'s reverse verb, named in camelCase',
        () => laid.edges.filter((edge) => edge.domain === ASSET && edge.forward.path?.[0] === STRUCTURE).map((edge) => verbNamed(edge, 'reverse')), ['describes']],
    ['a relationship is a new edge, its end narrowed to the Subclass of a Property class it holds, its […] and note kept', () => {
        const narrowed = laid.edges.find((edge) => edge.narrow?.domain === 'local:audio');
        return [verbNamed(narrowed, 'forward'), Boolean(narrowed.forward.cardinality), narrowed.docs?.note];
    }, ['has', true, 'A note.']],
    ['a blank Domain takes the row above\'s, and the verbs the documents pair are paired', () => {
        const refined = laid.edges.find((edge) => verbNamed(edge, 'forward') === 'refinedBy');
        return [refined?.domain, refined?.range, laid.verbs[refined?.forward.verb]?.pair !== undefined];
    }, [ASSET, ASSET, true]],
    ['what changed is listed', () => changes.some((one) => one.kind === 'row' && /taken off/.test(one.message)), true],
    ['the result passes the model check', () => errorsOf(laidModel), []],
];
for (const [name, got, wanted] of LAID) test(name, () => assert.deepStrictEqual(got(), wanted));
