/**
 * The model check refuses a copy of the slice broken one way, each with the error it gives
 * (ADR-0006, type 2), and every finding it gives names the records it is about.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkModel } from './check.js';
import { changed, rowsNaming, slice } from './fixtures/slice.mjs';
import { openModel } from './openModel.js';
import { openRdf } from './serializations/rdf/index.js';

/** The RDF name the slice gives Identifier Scope. */
const rdfName = openRdf(openModel(slice())).propertyName('mlv:c-0003AC');

/** [case, the change to the slice, the error message, the layer that raises it] */
const REFUSALS = [
    ['a model record carrying a serialization\'s name', (m) => { m.properties['mlv:c-0003AC'] = { alias: 'scope' }; }, /shape/],
    ['a term with no name', (m) => { m.terms['mlv:c-0003e4'].label = ''; }, /shape/],
    ['an edge id that is not edge: and a number', (m) => { m.edges[0].id = 'mlv:e-000001'; }, /shape/],
    ['a class that is its own parent', (m) => { m.classes['mlv:c-000043'].is_a = 'mlv:c-000043'; }, /own ancestor/, 'model'],
    ['Subclasses JSON has no Type to choose among', (m) => { delete m.classes['mlv:c-000035'].json; }, /nothing in JSON says which/, 'json'],
    ['a name override on an Entity, whose name is its entityType', (m) => { m.classes['mlv:c-000034'].json = { ...m.classes['mlv:c-000034'].json, name: 'Thing' }; }, /on an Entity/, 'json'],
    ['a Type field under another', (m) => { m.classes['mlv:c-000481'].json.typeField = {}; }, /has one already/, 'json'],
    ['two Subclasses given one Type value', (m) => { m.classes['mlv:c-00003D'].json.name = 'audio'; }, /digital\.audio names both mlv:c-000043 and mlv:c-00003D/, 'json'],
    ['a Version that does not say what a reference holds', (m) => { delete m.version.json.referenceProperty; }, /what a reference to an Entity holds/, 'json'],
    ['a row holding both a class and a datatype', (m) => { rowsNaming(m, 'mlv:c-000035')[0].types = ['class:mlv:c-000035', 'string']; }, /holds both classes and datatypes/],
    ['a row holding both an Entity and a Property class', (m) => { rowsNaming(m, 'mlv:c-000035')[0].types = ['class:mlv:c-000035', 'class:mlv:c-000020']; }, /both Entities and Property classes/],
    ['a pattern on a datatype narrowing a number', (m) => { m.datatypes['local:levelOfDetailRange'].pattern = '^1'; }, /a pattern is for a string/],
    ['a range on a datatype narrowing a string', (m) => { m.datatypes['local:levelOfDetailRange'] = { base: 'string', maximum_value: 10 }; }, /needs an integer or a number/],
    ['a row naming a datatype the Version does not have', (m) => { rowsNaming(m, 'mlv:c-0003e4')[0].types = ['datatype:local:nowhere']; }, /not a datatype of this Version/],
    ['a vocabulary on a row whose datatype narrows a number', (m) => { Object.values(m.classes).flatMap((c) => c.properties).find((row) => row.vocabulary).types = ['datatype:local:levelOfDetailRange']; }, /a vocabulary value is a string/],
    ['a class taking in Mixins, which the model does not have', (m) => { m.classes['mlv:c-000034'].mixins = []; }, /shape/],
    ['a Version whose root Entity has a parent', (m) => { m.classes['mlv:c-000552'].is_a = 'mlv:c-000034'; }, /root Entity/],
    ['a list that holds more at least than at most', (m) => { m.classes['mlv:c-000552'].properties[0].cardinality = { minItems: 3, maxItems: 2 }; }, /at least 3 but at most 2/],
    ['a class holding a term on its own row and an inherited one', (m) => { m.classes['mlv:c-000481'].properties.push({ ...m.classes['mlv:c-000035'].properties[0] }); },
        /twice, counting inherited rows/, 'model'],
    ['a Version listing no Dictionaries', (m) => { m.version.dictionaries = []; }, /shape/],
    ['a JSON key used twice on one class', (m) => { m.properties['local:label'] = { json: { name: 'description' } }; }, /names both/, 'json'],
    ['two properties given one RDF name', (m) => { m.properties['local:label'] = { rdf: { name: rdfName } }; }, /names both/, 'rdf'],
    ['a value broader than itself', (m) => {
        const vocabulary = Object.values(m.vocabularies).find((one) => one.values.length > 1);
        vocabulary.values[0].broader = vocabulary.values[1].term;
        vocabulary.values[1].broader = vocabulary.values[0].term;
    }, /broader than itself/, 'model'],
    ['a row naming a property that does not exist', (m) => { m.classes['mlv:c-000034'].properties.push({ property: 'mlv:c-0000ZZ', required: false }); }, /shape|not a property/],
    ['an edge path that does not lead to its range', (m) => { m.edges[0].forward.path = ['mlv:c-000553']; }, /the path .* leads from Asset to .*, not to Asset Structure/],
    ['an edge to a class that is not an Entity', (m) => { m.edges[0].range = 'mlv:c-00004D'; }, /is not an Entity/],
    ['two edges holding one verb to one Entity', (m) => { m.edges.push({ ...structuredClone(m.edges[0]), id: 'edge:12' }); }, /its reverse, Asset Structure for Asset, is also the reverse of edge:11, Asset → Asset Structure along Asset Structure: JSON and RDF cannot tell the two apart/],
    ['an edge naming a verb the Version does not have', (m) => {
        m.edges[0].reverse.verb = 'local:has';
        m.terms['local:has'] = { label: 'Has', definition: '' };
    }, /is not a verb/],
    ['an edge excepting a class not beneath its end', (m) => { m.edges[0].except = { range: ['mlv:c-000034'] }; }, /which is not beneath/],
    ['an edge narrowed to a value no vocabulary of its class holds', (m) => { m.edges[0].narrow = { domain: 'mlv:c-000034' }; }, /neither a value of a Controlled Vocabulary it holds/],
    ['a verb paired with one that is not a verb', (m) => { m.verbs['local:for'].pair = 'mlv:c-000034'; }, /is not a verb/],
    ['two edges with one id', (m) => { m.edges.push({ ...structuredClone(m.edges[0]), reverse: null }); }, /id is held by two edges/],
    ['a subset inside one the Version does not declare', (m) => { m.version.subsets = { Functions: { parent: 'Asset', rank: 0 } }; }, /does not declare/, 'model'],
    ['a subset inside itself', (m) => { m.version.subsets = { A: { parent: 'B', rank: 0 }, B: { parent: 'A', rank: 0 } }; }, /sits inside itself/, 'model'],
    ['a vocabulary filed in a subset the Version does not declare', (m) => { Object.values(m.vocabularies)[0].inSubset = ['Nowhere']; }, /does not declare/, 'model'],
    ['rows in a properties object on a class with no Type field', (m) => { m.classes['mlv:c-000034'].json = { inPropertiesObject: ['local:assetName'] }; }, /shape/],
    ['a row in the properties object the class does not have', (m) => { m.classes['mlv:c-000035'].json.inPropertiesObject = ['local:assetName']; }, /is not one of its own rows/, 'json'],
    ['a class in a subset the Version does not declare', (m) => { m.classes['mlv:c-000034'].inSubset = ['Nowhere']; }, /which the Version does not declare/, 'model'],
    ['a presentation on a value class', (m) => { m.classes['mlv:c-000020'].presentation = { color: 'grey.300' }; }, /only an Entity has/, 'model'],
    ['a colour that is not a hue and a step', (m) => { m.classes['mlv:c-000034'].presentation = { color: '#EBDEF0' }; }, /shape/],
    ['a merge key through a row that is not there', (m) => { m.classes['mlv:c-000034'].json = { ...m.classes['mlv:c-000034'].json, mergeKey: [['local:assetName', 'mlv:c-0003AC']] }; }, /Identifier Scope is not a row where the key takes it/, 'json'],
    ['a merge key ending on a structured value', (m) => { m.classes['mlv:c-000034'].json = { ...m.classes['mlv:c-000034'].json, mergeKey: [['local:assetName']] }; }, /ends on a structured value/, 'json'],
    ['a merge key on a value class', (m) => { m.classes['mlv:c-000560'].json = { mergeKey: [['mlv:c-000561']] }; }, /which only an Entity has/, 'json'],
];

const findingsOf = ((change) => checkModel(openModel(changed(change))));

for (const [name, change, message, layer] of REFUSALS) {
    test(`refuses ${name}`, () => {
        const errors = findingsOf(change).filter((f) => f.severity === 'error');
        assert.match(errors.map((f) => f.message).join('\n'), message);
        if (layer) assert.ok(errors.some((f) => message.test(f.message) && f.layer === layer), `the ${layer} layer raised none of them`);
    });
}

test('every finding names the records it is about, the slice\'s and each broken copy\'s', () => {
    const unplaced = [['the slice', () => {}], ...REFUSALS].flatMap(([name, change]) => findingsOf(change)
        .filter((f) => !f.about?.length).map((f) => `${name}: ${f.where}: ${f.message}`));
    assert.deepStrictEqual(unplaced, []);
});
