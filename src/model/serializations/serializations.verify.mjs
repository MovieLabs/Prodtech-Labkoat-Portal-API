/**
 * What every serialization does alike: the casing names are made with, a name for each record of
 * the slice, and each serialization's names and view of an edge and of a verb (ADR-0006, types 1 and 8).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { slice } from '../fixtures/slice.mjs';
import { openModel } from '../openModel.js';

import { camel, pascal, wordsOf } from './casing.js';

import { SERIALIZATIONS } from './index.js';

const raw = slice();
const model = openModel(raw);
const serialization = ((name) => SERIALIZATIONS.find((one) => one.name === name));
const viewOf = ((name, kind, key) => serialization(name).view(model, kind, key));
const factsOf = ((view) => view.facts.map((fact) => fact.value));

const CASING = [
    ['camelCase lowers a leading acronym and keeps later ones', () => ['LUT UID', 'URL', 'Asset Name'].map(camel), ['lutUID', 'url', 'assetName']],
    ['PascalCase raises each word', () => ['Asset Structure', 'CG Model'].map(pascal), ['AssetStructure', 'CGModel']],
    ['a token is turned back into words', () => ['lastUpdateOn', 'lutUID'].map(wordsOf), ['Last Update On', 'Lut UID']],
];
for (const [name, got, wanted] of CASING) test(name, () => assert.deepStrictEqual(got(), wanted));

for (const { name, names } of SERIALIZATIONS) {
    test(`${name} names every class and property`, () => {
        const named = names(model);
        const classes = Object.keys(raw.classes);
        assert.ok(classes.length && model.propertyIds().length, 'the slice has classes and properties');
        assert.deepStrictEqual([...classes.filter((id) => !named.classes[id]), ...model.propertyIds().filter((id) => !named.properties[id])], []);
    });
}

/** [serialization, its names for each direction of the slice's edge, its name for the verb] */
const EDGE_NAMES = [
    ['json', { forward: 'AssetStructure', reverse: 'for' }, 'for'],
    ['rdf', { forward: 'hasAssetStructure', reverse: 'forAsset' }, 'for'],
    ['docs', { forward: 'Asset Structure', reverse: 'for' }, 'for'],
];
for (const [name, edge, verb] of EDGE_NAMES) {
    test(`${name} names each direction of an edge as it writes it, and the verb`, () => {
        const named = serialization(name).names(model);
        assert.deepStrictEqual([named.edges['edge:11'], named.verbs['local:for']], [edge, verb]);
    });
}

const VIEWS = [
    ['JSON shows an edge as where each direction is kept, and the rows OMC-JSON stores it in', () => {
        const shown = viewOf('json', 'edge', 'edge:11');
        return [factsOf(shown), JSON.parse(shown.snippet.text).map(({ on, path, inverse }) => [on, path, inverse])];
    }, [['AssetStructure', 'edges.for'], [['Asset', 'AssetStructure', 'edges.for.Asset'], ['AssetStructure', 'edges.for.Asset', 'AssetStructure']]]],
    ['RDF shows an edge as its directions\' names, and their declarations picked by the record they are about', () => {
        const shown = viewOf('rdf', 'edge', 'edge:11');
        return [factsOf(shown), ['omc:forAsset', 'omc:hasAssetStructure'].map((one) => new RegExp(`^${one}$`, 'm').test(shown.snippet.text))];
    }, [['omc:hasAssetStructure', 'omc:forAsset'], [true, true]]],
    ['the documents show an edge as its attribute row with the back edge, and its relationships rows', () => factsOf(viewOf('docs', 'edge', 'edge:11')),
        ['[Asset Structure](mlv:c-000035) →<br>←for', '1']],
    ['JSON shows a verb as its key', () => factsOf(viewOf('json', 'verb', 'local:for')), ['for']],
    ['RDF shows a verb as its super-property, declared', () => {
        const shown = viewOf('rdf', 'verb', 'local:for');
        return [factsOf(shown), /^omc:for$/m.test(shown.snippet.text)];
    }, [['omc:for'], true]],
    ['the documents show a verb with the relationships rows using it', () => factsOf(viewOf('docs', 'verb', 'local:for')), ['for', '1']],
];
for (const [name, got, wanted] of VIEWS) test(name, () => assert.deepStrictEqual(got(), wanted));

test('RDF lists the directions an override names, even one giving the generated name, and titles each override by the direction it renames', () => {
    const edge = raw.edges.find((one) => one.id === 'edge:11');
    const renaming = ((name) => openModel({ ...raw, edges: raw.edges.map((one) => (one === edge ? { ...one, rdf: { reverse: { name } } } : one)) }));
    const rdf = serialization('rdf');
    const { titles } = rdf.view(renaming('servesAsset'), 'edge', edge.id);
    assert.deepStrictEqual(
        [rdf.names(model).overridden, rdf.names(renaming('servesAsset')).overridden, rdf.names(renaming('forAsset')).overridden, titles],
        [{}, { [edge.id]: ['reverse'] }, { [edge.id]: ['reverse'] }, { forward: 'Override: Asset Structure', reverse: 'Override: for' }],
    );
});
