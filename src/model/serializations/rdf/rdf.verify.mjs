/**
 * What the RDF serialization writes of the slice: its names, the ontology and the SHACL shapes,
 * which must parse with nothing dangling, and each valid test instance in `fixtures/slice.cases.json`
 * converted with every key known (ADR-0006, types 1 and 6).
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
    DETAILS, REVISION_OF, changed, detailing, excepting, nested, sharedTerm, slice,
} from '../../fixtures/slice.mjs';
import { openModel } from '../../openModel.js';
import { SERIALIZATIONS } from '../index.js';

import { checkTurtle } from './checkTurtle.js';
import { jsonToRdf } from './fromJson.js';

import { genOntology, genShapes, openRdf } from './index.js';

const raw = slice();
const model = openModel(raw);
const rdf = openRdf(model);
const ontology = genOntology(model);
const shapes = genShapes(model);
const viewOf = ((kind, key, m = model) => SERIALIZATIONS.find((one) => one.name === 'rdf').view(m, kind, key));
/** The Turtle block describing the concept labelled `label`. */
const blockOf = ((turtle, label) => turtle.split('\n\n').find((one) => one.includes(`skos:prefLabel "${label}"`)) ?? '');

const NAMES = [
    ['a class is PascalCase', () => rdf.className('mlv:c-000043'), 'DigitalAudio'],
    ['a property has has', () => rdf.propertyName('mlv:c-0003AC'), 'hasIdentifierScope'],
    ['a property already named Is keeps it', () => openRdf(openModel(changed((m) => { m.terms['mlv:c-0003AC'].label = 'Is Scoped'; }))).propertyName('mlv:c-0003AC'), 'isScoped'],
];
for (const [name, got, wanted] of NAMES) test(name, () => assert.deepStrictEqual(got(), wanted));

test('the ontology and shapes parse, and nothing in them dangles', () => {
    assert.deepStrictEqual(checkTurtle(ontology, shapes, raw.version.rdf.namespace).problems, []);
});

test('a Subclass is a class, and RDF declares no Type property', () => {
    assert.match(ontology, /^omc:DigitalAudio$/m);
    assert.doesNotMatch(ontology, /assetStructureType/i);
});

test('a Subclass-only property used elsewhere is a warning, not a violation', () => assert.match(shapes, /omc:hasAudioSampleRateUsageShape[^.]*sh:severity sh:Warning/s));

test('an edge verb is a property beneath the generic verb, inverse of the intrinsic end', () => {
    assert.match(ontology, /omc:forAsset\n[^.]*rdfs:subPropertyOf omc:for[^.]*owl:inverseOf omc:hasAssetStructure/s);
});

// Asset holds Details, a Property class of the same term, whose Revision Of holds an Asset, and an edge runs along it.
const detailed = (() => detailing((m) => m.edges.push({
    id: 'edge:9', domain: 'mlv:c-000034', range: 'mlv:c-000034', forward: { path: [DETAILS, REVISION_OF] }, reverse: { verb: 'local:for' },
})));

test('an edge end through a Property class is a property between the Entities, defined by the path and inverse of the other end', () => {
    const m = openModel(detailed());
    const turtle = genOntology(m);
    const blockNamed = ((name) => turtle.split('\n\n').find((one) => one.startsWith(`omc:${name}\n`)) ?? '');
    assert.deepStrictEqual(checkTurtle(turtle, genShapes(m), m.raw.version.rdf.namespace).problems, [], 'it parses, and nothing dangles');
    assert.match(blockNamed('isRevisionOfAsset'), /schema:domainIncludes omc:Asset ;.*?owl:propertyChainAxiom \( omc:hasDetails omc:isRevisionOf \) ;\s+owl:inverseOf omc:forAsset/s);
    assert.match(blockNamed('forAsset'), /owl:inverseOf [^.]*omc:isRevisionOfAsset/);
    assert.deepStrictEqual([/inverseOf/.test(blockNamed('isRevisionOf')), /isRevisionOfAsset(Usage|Value)Shape/.test(genShapes(m))], [false, false],
        'the row\'s own property, whose subject is Details, is no inverse; and the path\'s property, never written, has no shape');
});

test('a path\'s property named as another property is is a clash the RDF check reports', () => {
    const m = openModel(detailing((one) => {
        one.edges.push({ id: 'edge:9', domain: 'mlv:c-000034', range: 'mlv:c-000034', forward: { path: [DETAILS, REVISION_OF] }, reverse: null, rdf: { forward: { name: 'hasDetails' } } });
    }));
    const said = SERIALIZATIONS.find((one) => one.name === 'rdf').check(m).filter((one) => /hasDetails/.test(one.message)).map((one) => one.severity);
    assert.deepStrictEqual(said, ['error', 'warning'], 'the clash, and the override listed');
});

/** The slice with a second verb, uses, and its edge's directions given these RDF names. */
const renamed = ((names) => {
    const m = slice();
    m.verbs['local:uses'] = {};
    m.terms['local:uses'] = { label: 'uses', definition: 'Makes use of.' };
    m.edges[0].rdf = names;
    return openModel(m);
});
const rdfFindings = ((m) => SERIALIZATIONS.find((one) => one.name === 'rdf').check(m).filter((one) => one.about.some((about) => about.kind === 'edge'))
    .map((one) => [one.severity, one.message]));

const DIRECTION_NAMES = [
    ['a direction named as another verb is an error, its override listed', () => rdfFindings(renamed({ reverse: { name: 'uses' } })), [
        ['warning', 'name override: RDF reverse direction uses, in place of forAsset'],
        ['error', 'its reverse direction is named uses, the name of the verb uses: RDF would merge it into that verb\'s property'],
    ]],
    ['an intrinsic direction named as a verb is an error', () => rdfFindings(renamed({ forward: { name: 'for' } })).map(([severity]) => severity), ['warning', 'error']],
    ['a direction named as its own verb is no error, only its override listed', () => rdfFindings(renamed({ reverse: { name: 'for' } })).map(([severity]) => severity), ['warning']],
    ['a verb\'s direction named as a property is a warning', () => rdfFindings(renamed({ reverse: { name: 'hasAssetStructure' } })), [
        ['warning', 'name override: RDF reverse direction hasAssetStructure, in place of forAsset'],
        ['warning', 'its reverse direction is named hasAssetStructure, as the property Asset Structure is: RDF merges the two into one property'],
    ]],
    ['an intrinsic direction named as a property not its own is a warning', () => rdfFindings(renamed({ forward: { name: 'hasAssetFunction' } })), [
        ['warning', 'name override: RDF forward direction hasAssetFunction, in place of hasAssetStructure'],
        ['warning', 'its forward direction is named hasAssetFunction, as the property Asset Function is: RDF merges the two into one property'],
    ]],
    ['a direction named as its own verb is that verb\'s property, not a sub-property of itself', () => {
        const block = genOntology(renamed({ reverse: { name: 'for' } })).split('\n\n').find((one) => /^omc:for$/m.test(one)) ?? '';
        return [Boolean(block), /rdfs:subPropertyOf/.test(block)];
    }, [true, false]],
];
for (const [name, got, wanted] of DIRECTION_NAMES) test(name, () => assert.deepStrictEqual(got(), wanted));

test('a verb named as a property is a clash, its override listed', () => {
    const m = slice();
    m.verbs['local:for'] = { ...m.verbs['local:for'], rdf: { name: 'hasAssetStructure' } };
    const said = SERIALIZATIONS.find((one) => one.name === 'rdf').check(openModel(m))
        .filter((one) => one.about.some((about) => about.kind === 'verb')).map((one) => one.severity);
    assert.deepStrictEqual(said.sort(), ['error', 'warning']);
});

test('an optional list holding at least two when given is, in SHACL, none or at least two', () => {
    const optional = openModel(changed((m) => Object.assign(m.classes['mlv:c-000034'].properties.find((row) => row.property === 'local:assetName'), {
        required: false, cardinality: { minItems: 2, maxItems: null },
    })));
    const written = genShapes(optional);
    assert.ok(written.includes('sh:or ( [ sh:property [ sh:path omc:hasAssetName ; sh:maxCount 0 ] ] [ sh:property [ sh:path omc:hasAssetName ; sh:minCount 2 ] ] )'));
    assert.deepStrictEqual(checkTurtle(genOntology(optional), written, raw.version.rdf.namespace).problems, []);
});

test('each class\'s shape holds what its own row holds, not a union over both', () => {
    const shared = openModel(sharedTerm());
    const at = openRdf(shared);
    const written = genShapes(shared);
    for (const [id, datatype] of [['mlv:c-000560', 'string'], ['mlv:c-000020', 'integer']]) {
        assert.ok(written.includes(`sh:targetClass omc:${at.className(id)} ;\n  sh:property [ sh:path omc:hasMembers ; sh:datatype xsd:${datatype} ]`), at.className(id));
    }
});

test('an edge with exceptions is stated over the classes covering what it reaches, not the class above them', () => {
    const m = openModel(excepting());
    const at = openRdf(m);
    const turtle = genOntology(m);
    const name = `omc:${at.verbName('local:for')}${at.className('mlv:c-000552')}`;
    const ranges = turtle.slice(turtle.indexOf(`${name}\n`)).split(' .\n')[0].split('\n').find((line) => line.includes('rangeIncludes'));
    assert.deepStrictEqual(['mlv:c-000034', 'mlv:c-000035', 'mlv:c-000552'].map((id) => new RegExp(`omc:${at.className(id)}\\b`).test(ranges)), [true, false, false]);
});

// ---- a vocabulary of Mesh › NURBS Surface › Cube, listing only the narrowest ----

const narrowest = nested('narrowest');
const narrowestModel = openModel(narrowest.raw);
const vocabulary = genOntology(narrowestModel);

test('every term is a concept of the scheme, and the scheme names its top one', () => {
    assert.match(blockOf(vocabulary, 'Mesh'), /skos:topConceptOf/);
    assert.match(blockOf(vocabulary, 'Cube'), /skos:broader/);
    assert.match(vocabulary, /skos:hasTopConcept/);
});

test('only a listed term is a value', () => {
    assert.doesNotMatch(blockOf(vocabulary, 'Mesh'), /skos:notation|rdf:type skos:Concept,/);
    assert.match(blockOf(vocabulary, 'Cube'), /rdf:type skos:Concept, omc:/);
});

test('a term whose broader term the vocabulary lacks is a top concept, and a value where the top ones are listed', () => {
    const top = nested('top');
    top.raw.vocabularies[top.id].values[1].broader = 'local:gone';
    const block = blockOf(genOntology(openModel(top.raw)), 'NURBS Surface');
    assert.match(block, /skos:topConceptOf/);
    assert.match(block, /rdf:type skos:Concept, omc:/);
});

test('a shape allows only the listed values', () => {
    const allowed = genShapes(narrowestModel).match(/sh:in \(([^)]*)\)/)?.[1].trim().split(/\s+/) ?? [];
    assert.equal(allowed.length, 1);
    assert.match(allowed[0], /ube/);
});

// ---- the view of a record ----

test('a named datatype is declared as an OWL 2 restriction of its base', () => {
    const turtle = viewOf('datatype', 'local:levelOfDetailRange').snippet.text;
    for (const part of [/rdf:type rdfs:Datatype/, /owl:onDatatype xsd:integer/, /xsd:minInclusive 1/]) assert.match(turtle, part);
});

test('a property is its declaration and its shapes, as Turtle', () => {
    const turtle = viewOf('property', 'mlv:c-0003AC').snippet.text;
    assert.match(turtle, /^omc:hasIdentifierScope/);
    assert.match(turtle, /omc:hasIdentifierScopeValueShape/);
});

test('a class is its declaration and its own shapes, picked by the record they are about', () => {
    const turtle = viewOf('class', 'mlv:c-000034').snippet.text;
    assert.match(turtle, /^omc:Asset\n/);
    assert.match(turtle, /^omc:AssetShape$/m);
});

test('the Version opens with the prefixes', () => assert.match(viewOf('version', raw.version.id).snippet.text, /^@prefix omc:/));

// ---- the test instances convert ----

const cases = JSON.parse(readFileSync(new URL('../../fixtures/slice.cases.json', import.meta.url), 'utf8'));
for (const one of cases.filter((each) => each.instance && each.expect.json === 'valid')) {
    test(`${one.name} converts to RDF with every key known`, () => assert.deepStrictEqual(jsonToRdf(model, one.instance).unknown, []));
}
