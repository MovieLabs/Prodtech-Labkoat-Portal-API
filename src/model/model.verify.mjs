/**
 * Runnable check of the model check and the JSON Schema generator, on a slice of the v3.0 Line.
 *
 * `node src/model/model.verify.mjs`
 *
 * The slice (`fixtures/slice.model.json`) is Entity, Asset, Asset Structure and Asset Function with
 * their utility classes and vocabularies. Its test instances (`fixtures/slice.cases.json`) carry the
 * verdict the published v3.0 schema gives, so the generated schema must agree with each one.
 *
 * Throws on failure; prints a summary on success. Reaches no network service.
 */

import { readFileSync } from 'node:fs';

import Ajv2019 from 'ajv/dist/2019.js';
import addFormats from 'ajv-formats';

import { checkModel } from './check.js';
import { genJsonSchema } from './generators/jsonSchema.js';
import { genOntology, genShapes } from './generators/rdf.js';
import { jsonToRdf } from './jsonToRdf.js';
import { openModel } from './openModel.js';
import { parity } from './parity.js';
import { checkRdf } from './rdfCheck.js';
import { assemble } from './seed/assemble.js';
import { matchTerms } from './seed/matchTerms.js';
import { readSchema } from './seed/readSchema.js';

let checked = 0;

/**
 * @param {string} what
 * @param {boolean} ok
 * @param {string} [detail]
 */
function ok(what, pass, detail = '') {
    if (!pass) throw new Error(`${what}${detail ? `\n  ${detail}` : ''}`);
    checked += 1;
}

const readJson = ((name) => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8')));
const raw = readJson('./fixtures/slice.model.json');
const cases = readJson('./fixtures/slice.cases.json');

// ---- the model check passes the slice ----

const findings = checkModel(openModel(raw));
const errors = findings.filter((f) => f.severity === 'error');
ok('the slice has no errors', errors.length === 0, errors.map((f) => `${f.where}: ${f.message}`).join('\n  '));
ok('each name override is listed as a warning', findings.filter((f) => /name override/.test(f.message)).length === 2);
ok('Draft records are left for the release cut', findings.some((f) => f.severity === 'release'));

// ---- and refuses each broken copy ----

/**
 * @param {string} what
 * @param {function(object): void} breakIt
 * @param {RegExp} pattern - The error message expected
 */
function refuses(what, breakIt, pattern) {
    const broken = structuredClone(raw);
    breakIt(broken);
    const hit = checkModel(openModel(broken)).find((f) => f.severity === 'error' && pattern.test(f.message));
    ok(`refuses ${what}`, Boolean(hit));
}

refuses('a selector property allowed 3 values', (m) => {
    m.classes['mlv:c-000035'].properties[0].max = 3;
}, /max must be 1/);
refuses('a term with no omcToken', (m) => {
    delete m.terms['mlv:c-0003e4'].omcToken;
}, /no omcToken/);
refuses('a class that is its own parent', (m) => {
    m.classes['mlv:c-000043'].is_a = 'mlv:c-000043';
}, /own ancestor/);
refuses('a selector value that names no class', (m) => {
    m.vocabularies['draft:assetFunctionType'].values.find((v) => v.notation === 'cg').selects = null;
}, /selects no class/);
refuses('a value range on a string property', (m) => {
    m.properties['mlv:c-0003e4'].maximum_value = 10;
}, /needs a numeric type/);
refuses('a Mixin with a parent', (m) => {
    m.classes['draft:entityProperties'].is_a = 'mlv:c-000552';
}, /Mixin has no parent/);
refuses('a Subclass selected by two values', (m) => {
    m.vocabularies['draft:assetStructureType'].values.push({ term: 'mlv:c-000043', notation: 'digital.audio2', broader: null, selects: 'mlv:c-000043' });
}, /selected by 2 values/);
refuses('a Published class whose term is a Draft', (m) => {
    m.terms['mlv:c-000034'].status = 'draft';
}, /Published, but its term is not/);
refuses('a Mixin used as a type', (m) => {
    m.properties['mlv:c-000553'].types = ['class:draft:entityProperties'];
}, /a Mixin is taken in/);
refuses('a JSON key used twice on one class', (m) => {
    m.terms['draft:label'].omcToken = 'description';
}, /names both/);
refuses('a row naming a property that does not exist', (m) => {
    m.classes['mlv:c-000034'].properties.push({ property: 'mlv:c-0000ZZ', min: 0, max: 1 });
}, /shape|not a property/);
refuses('an edge path that does not lead to its range', (m) => {
    m.edges[0].forward.path = ['mlv:c-000553'];
}, /does not lead from Asset to Asset Structure/);
refuses('an edge to a class that is not an Entity', (m) => {
    m.edges[0].range = 'draft:assetFunctionType';
}, /is not an Entity/);
refuses('two edges holding one verb to one Entity', (m) => {
    m.edges.push({ ...structuredClone(m.edges[0]), id: 'mlv:e-000002' });
}, /edges\.for\.Asset is held by two edges/);
refuses('two edges with one id', (m) => {
    m.edges.push({ ...structuredClone(m.edges[0]), reverse: null });
}, /id is held by two edges/);

/** The slice with one more edge, checked. */
const withEdge = ((edge) => {
    const copy = structuredClone(raw);
    copy.edges.push(edge);
    return checkModel(openModel(copy)).filter((f) => f.severity === 'error');
});
const verbEnd = ((verb) => ({ placement: 'edges', verb, rdfName: verb, json: true, rdf: true }));
ok('a symmetric edge holding one verb at both ends is one edge, not two',
    !withEdge({ id: 'mlv:e-000002', domain: 'mlv:c-000034', range: 'mlv:c-000034', forward: verbEnd('related'), reverse: verbEnd('related'), status: 'published' }).length);
const sliceSchema = genJsonSchema(openModel(raw));
ok('an edge written in the edges object is under its verb, on the Entity holding it',
    Boolean(sliceSchema.$defs.Asset.properties.AssetStructure.properties.edges.properties.for?.properties.Asset));
const shared = genJsonSchema(openModel({ ...raw, line: { ...raw.line, json: { ...raw.line.json, layout: { ...raw.line.json.layout, edges: '#/$defs/core/properties/edges' } } } }));
ok('with the layout naming one, every Entity shares one edges object',
    shared.$defs.Asset.properties.Asset.properties.edges.$ref === '#/$defs/core/properties/edges'
    && Boolean(shared.$defs.core.properties.edges.properties.for.properties.Asset));

// ---- the generated schema compiles strictly and agrees with v3.0 on every case ----

const ajv = new Ajv2019({ allErrors: true, strict: true, allowUnionTypes: true });
addFormats(ajv);
ajv.addKeyword({ keyword: 'x-controlledValues', schemaType: 'array' });
const validate = ajv.compile(genJsonSchema(openModel(raw)));
checked += 1;

cases.filter((one) => one.expect.json).forEach((one) => {
    const valid = validate(one.instance);
    ok(`${one.name} is ${one.expect.json}`, valid === (one.expect.json === 'valid'), JSON.stringify(validate.errors));
});

// ---- the seed's schema reader gives back what the generator wrote ----

const model = openModel(raw);
const read = readSchema(genJsonSchema(model));
ok('reading the generated schema finds nothing it cannot place', read.findings.length === 0, JSON.stringify(read.findings));
const readClass = ((name) => read.classes.find((one) => one.name === name));
const keysOf = ((rows) => rows.map((row) => row.key).join(' '));
const assetId = 'mlv:c-000034';
ok('Asset is read as an Entity with its rows, Mixin rows included',
    readClass('Asset')?.kind === 'entity' && keysOf(readClass('Asset').rows) === model.allRows(assetId).map((row) => model.jsonKey(row.property)).join(' '));
const assetRow = ((key) => readClass('Asset').rows.find((row) => row.key === key));
ok('an intrinsic edge is read as an edge to its Entity', assetRow('AssetStructure').value.edge
&& assetRow('AssetStructure').value.types[0].class === 'AssetStructure' && assetRow('AssetStructure').max === 1);
ok('a required row is read with min 1', readClass('Asset').rows.find((row) => row.key === 'identifier').min === 1);
ok('the Subclass-only rows are read from the open properties object',
    keysOf(readClass('AssetStructureProperties').rows) === model.subclassOnlyRows('mlv:c-000035').map((row) => model.jsonKey(row.property)).join(' '));
ok('a closed class is read as closed', readClass('Identifier').closed && !readClass('AssetStructureProperties').closed);

// ---- seeding from the generated schema gives a model that generates the same schema ----

// The slice's terms in the vocabulary's own shape, and an Entity Structure that nests each class
// under its parent with its own properties beside its Subclasses, as the real view files them.
const vocabTerms = Object.entries(raw.terms).map(([id, term]) => ({
    _id: id,
    label: [{ value: term.label, language: 'en', labelType: 'pref' }, { value: term.omcToken, language: 'en', labelType: 'omcToken' }],
    definition: { en: term.definition },
    status: term.status,
}));
const nodeOf = ((id) => ({
    id,
    label: raw.terms[id].label,
    collection: 'view:test',
    tags: [],
    children: [
        ...raw.classes[id].properties.map((row) => ({ id: row.property, label: raw.terms[row.property].label, collection: id, tags: [], children: [] })),
        ...model.subclasses(id).map(nodeOf),
    ],
}));
const testStructure = { view: { id: 'view:test' }, tree: Object.keys(raw.classes).filter((id) => !raw.classes[id].is_a).map(nodeOf) };
const firstSchema = genJsonSchema(model);
const reread = readSchema(firstSchema);
const { raw: seeded } = assemble(reread, matchTerms(reread, vocabTerms, testStructure), raw.line, 'mlv:c-000552');
const seededModel = openModel(seeded);
const seededErrors = checkModel(seededModel).filter((f) => f.severity === 'error');
ok('the seeded model passes the model check', !seededErrors.length, seededErrors.map((f) => `${f.where}: ${f.message}`).join('\n  '));
ok('the seed finds the Subclasses the values select', Object.keys(seeded.classes).filter((id) => seededModel.selectionRoot(id) === 'mlv:c-000035').length
=== Object.keys(raw.classes).filter((id) => model.selectionRoot(id) === 'mlv:c-000035').length);
const roundTrip = parity(firstSchema, genJsonSchema(seededModel));
ok('the schema generated from the seed matches the first, key by key', !roundTrip.length, JSON.stringify(roundTrip.slice(0, 5)));

// ---- RDF: both files parse and nothing dangles; the test instances convert ----

const sliceOntology = genOntology(openModel(raw));
const sliceShapes = genShapes(openModel(raw));
const rdf = checkRdf(sliceOntology, sliceShapes, raw.line.rdf.namespace);
ok('the ontology and shapes parse, and nothing in them dangles', rdf.problems.length === 0, rdf.problems.join('\n  '));
ok('a value that selects a Subclass is that class, with no RDF property of its own',
    sliceOntology.includes('omc:DigitalAudio\n') && !sliceOntology.includes('omc:assetStructureType'));
ok('a Subclass-only property used elsewhere is a warning, not a violation',
    /omc:audioSampleRateUsageShape[^.]*sh:severity sh:Warning/s.test(sliceShapes));
ok('an edge verb is a property beneath the generic verb, inverse of the intrinsic end',
    /omc:forAsset\n[^.]*rdfs:subPropertyOf omc:for[^.]*owl:inverseOf omc:hasAssetStructure/s.test(sliceOntology));
cases.filter((one) => one.instance && one.expect.json === 'valid').forEach((one) => {
    const { unknown } = jsonToRdf(openModel(raw), one.instance);
    ok(`${one.name} converts to RDF with every key known`, !unknown.length, unknown.join(', '));
});

console.log(`model: ${checked} checks pass`);
