/**
 * Runnable check of the model check, the serializations' names, and the JSON Schema and RDF
 * generators, on a slice of the v3.0 Version.
 *
 * `node src/model/model.verify.mjs`
 *
 * The slice (`fixtures/slice.model.json`) is Entity, Asset, Asset Structure and Asset Function with
 * their property classes and vocabularies. Its test instances (`fixtures/slice.cases.json`) carry the
 * verdict the published v3.0 schema gives, so the generated schema must agree with each one.
 *
 * Throws on failure; prints a summary on success. Reaches no network service.
 */

import { readFileSync } from 'node:fs';

import Ajv2019 from 'ajv/dist/2019.js';
import addFormats from 'ajv-formats';

import { makeBuild, plannedOutputs, publicationRefusals } from './build/build.js';
import { genEdgeRows } from './build/edgeRows.js';
import { checkModel, checkShape } from './check.js';
import { editingFormat, formatSchema, withRowListsInStep } from './format.js';
import { openModel } from './openModel.js';
import { applyDocs } from './seed/applyDocs.js';
import { assemble } from './seed/assemble.js';
import { matchTerms } from './seed/matchTerms.js';
import { swatchOf } from './seed/presentation.js';
import {
    readAttribute, readCaption, readDocs, readRelationship,
} from './seed/readDocs.js';
import { readSchema } from './seed/readSchema.js';
import { seedEdges } from './seed/seedEdges.js';
import {
    camel, lowerFirst, pascal, wordsOf,
} from './serializations/casing.js';
import { openDocs } from './serializations/docs/openDocs.js';
import { SERIALIZATIONS } from './serializations/index.js';
import {
    genGeneralConfig, genJsonSchema, genSubclassTable, openJson,
} from './serializations/json/index.js';
import { parity } from './serializations/json/parity.js';
import { checkTurtle } from './serializations/rdf/checkTurtle.js';
import { jsonToRdf } from './serializations/rdf/fromJson.js';
import { genOntology, genShapes, openRdf } from './serializations/rdf/index.js';
import { cvImport } from './store/cvImport.js';
import { mergeTerms } from './store/mergeTerms.js';
import {
    bagsToRoot, draftToLocal, dropClosed, dropMixins, edgesToModel, rowsHoldTypes, typeAlwaysRequired, verbsCamelCase,
} from './store/migrations.js';
import { record, toRecords } from './store/records.js';
import { termEntry } from './terms.js';

let checked = 0;

/**
 * @param {string} what
 * @param {boolean} pass
 * @param {string} [detail]
 */
function ok(what, pass, detail = '') {
    if (!pass) throw new Error(`${what}${detail ? `\n  ${detail}` : ''}`);
    checked += 1;
}

const readJson = ((name) => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8')));
const raw = readJson('./fixtures/slice.model.json');
/** Every class row naming a property, in a model.json. */
const rowsNaming = ((m, propertyId) => Object.values(m.classes).flatMap((c) => c.properties.filter((row) => row.property === propertyId)));
/** A copy of a model.json, changed. */
const changed = ((m, change) => {
    const copy = structuredClone(m);
    change(copy);
    return copy;
});

const cases = readJson('./fixtures/slice.cases.json');
const model = openModel(raw);
/** The slice's generated schema; made by the JSON serialization below. */
const sliceSchemaOf = ((m) => genJsonSchema(m));
const json = openJson(model);
const rdf = openRdf(model);

// ---- the model's format holds no serialization; each serialization adds its own block ----

const own = readJson('./format.schema.json');
const format = formatSchema();
const recordShapes = [own.properties.version, own.properties.classes.additionalProperties, own.properties.properties.additionalProperties,
    own.properties.vocabularies.additionalProperties, own.properties.vocabularies.additionalProperties.properties.values.items];
ok('the model\'s own format gives no record a serialization\'s block',
    recordShapes.every((shape) => !shape.properties.json && !shape.properties.rdf && shape.additionalProperties === false));
ok('each serialization\'s block is added to the records it describes',
    Boolean(format.properties.classes.additionalProperties.properties.json?.properties.typeField)
    && Boolean(format.properties.properties.additionalProperties.properties.rdf?.properties.name)
    && format.properties.version.required.includes('json') && format.properties.version.required.includes('rdf'));
ok('the docs block names the document a subset is',
    Boolean(format.properties.version.properties.subsets.additionalProperties.properties.docs?.properties.path)
    && !own.properties.version.properties.subsets.additionalProperties.properties.docs);

// ---- names are derived from the model name, by each serialization ----

ok('casing: camelCase lowers a leading acronym and keeps later ones', camel('LUT UID') === 'lutUID' && camel('URL') === 'url' && camel('Asset Name') === 'assetName');
ok('casing: PascalCase raises each word', pascal('Asset Structure') === 'AssetStructure' && pascal('CG Model') === 'CGModel');
ok('casing: a token is turned back into words', wordsOf('lastUpdateOn') === 'Last Update On' && wordsOf('lutUID') === 'Lut UID');
ok('JSON: a class, a value key and an edge key', json.className('mlv:c-000035') === 'AssetStructure'
&& json.jsonKey('mlv:c-0003AC') === 'identifierScope' && json.jsonKey('mlv:c-000035') === 'AssetStructure');
ok('JSON: a Type value is the segments below its root, each overridable', json.typeValue('mlv:c-000043') === 'digital.audio'
&& json.typeValue('mlv:c-000035') === 'assetStructure' && json.typeKey('mlv:c-000035') === 'assetStructureType'
&& json.bagKey('mlv:c-000035') === 'assetStructureProperties');
ok('RDF: a class is PascalCase and a property has has', rdf.className('mlv:c-000043') === 'DigitalAudio'
&& rdf.propertyName('mlv:c-0003AC') === 'hasIdentifierScope');
const isNamed = structuredClone(raw);
isNamed.terms['mlv:c-0003AC'].label = 'Is Scoped';
ok('RDF: a property already named Is keeps it', openRdf(openModel(isNamed)).propertyName('mlv:c-0003AC') === 'isScoped');
const short = structuredClone(raw);
delete short.classes['mlv:c-000043'].json;
const full = structuredClone(short);
full.classes['mlv:c-000035'].json.typeField.shortSegments = false;
ok('JSON: a segment leaves out the words of the classes above, below the root, unless short segments are off',
    openJson(openModel(short)).typeValue('mlv:c-000043') === 'digital.audio' && openJson(openModel(short)).derivedClassName('mlv:c-000043') === 'audio'
    && openJson(openModel(full)).derivedClassName('mlv:c-000043') === 'digitalAudio');
{
    const byLabel = structuredClone(raw);
    byLabel.version.json.labelSubtypes = true;
    delete byLabel.classes['mlv:c-000043'].json;
    const labelled = openJson(openModel(byLabel));
    ok('JSON: subtypes by label are each class\'s name in camelCase; the root keeps its own',
        labelled.typeValue('mlv:c-000043') === 'digitalAudio' && labelled.typeValue('mlv:c-000035') === 'assetStructure');
    byLabel.classes['mlv:c-000043'].json = { name: 'sound' };
    ok('JSON: by label, a subtype\'s name override is its whole value', openJson(openModel(byLabel)).typeValue('mlv:c-000043') === 'sound');
    byLabel.classes['mlv:c-000043'].abstract = true;
    ok('JSON: an abstract class is no Type value', !openJson(openModel(byLabel)).typeValues('mlv:c-000035').includes('digitalAudio'));
}
{
    // Mesh › NURBS Surface › Cube, one beneath the other.
    const nested = ((listed, dotted = false) => {
        const m = structuredClone(raw);
        const [id] = Object.keys(m.vocabularies);
        m.vocabularies[id].values = [
            { term: 'local:mesh', broader: null }, { term: 'local:nurbsSurface', broader: 'local:mesh' }, { term: 'local:cube', broader: 'local:nurbsSurface' }];
        if (listed) m.vocabularies[id].listed = listed;
        if (dotted) m.version.json.dottedValues = true;
        return { id, model: openModel(m) };
    });
    const listedOf = ((listed) => {
        const { id, model: m } = nested(listed);
        return m.listedValues(id).map((one) => one.term).join(' ');
    });
    ok('vocabulary: it lists every term, the narrowest or the top ones',
        listedOf(undefined) === 'local:mesh local:nurbsSurface local:cube' && listedOf('narrowest') === 'local:cube' && listedOf('top') === 'local:mesh');
    const plain = nested();
    const dotted = nested(undefined, true);
    const cube = plain.model.raw.vocabularies[plain.id].values[2];
    ok('JSON: a value is its own name, or joined to its broader values with dots where the Version says so',
        openJson(plain.model).valueName(plain.id, cube) === 'cube' && openJson(dotted.model).valueName(dotted.id, cube) === 'mesh.nurbsSurface.cube');
    const narrowest = nested('narrowest');
    const jsonView = SERIALIZATIONS.find((one) => one.name === 'json').view(narrowest.model, 'vocabulary', narrowest.id);
    ok('JSON: only the listed values are written', JSON.stringify(JSON.parse(jsonView.snippet.text)) === '{"x-controlledValues":["cube"]}');
    const blockOf = ((turtle, label) => turtle.split('\n\n').find((one) => one.includes(`skos:prefLabel "${label}"`)) ?? '');
    const ontology = genOntology(narrowest.model);
    ok('RDF: every term is a concept of the scheme, the top one its top concept, and only a listed one a value',
        blockOf(ontology, 'Mesh').includes('skos:topConceptOf') && !blockOf(ontology, 'Mesh').includes('skos:notation')
        && !/rdf:type skos:Concept,/.test(blockOf(ontology, 'Mesh')) && /rdf:type skos:Concept, omc:/.test(blockOf(ontology, 'Cube'))
        && blockOf(ontology, 'Cube').includes('skos:broader') && ontology.includes('skos:hasTopConcept'));
    {
        const { id, model: m } = nested('top');
        m.raw.vocabularies[id].values[1].broader = 'local:gone';
        const turtle = genOntology(m);
        ok('vocabulary: a term whose broader term it lacks is at the top, listed there as the ontology places it',
            m.listedValues(id).map((one) => one.term).join(' ') === 'local:mesh local:nurbsSurface'
            && blockOf(turtle, 'NURBS Surface').includes('skos:topConceptOf') && /rdf:type skos:Concept, omc:/.test(blockOf(turtle, 'NURBS Surface')));
    }
    const inList = genShapes(narrowest.model).match(/sh:in \(([^)]*)\)/)?.[1].trim().split(/\s+/) ?? [];
    ok('RDF: a shape allows only the listed values', inList.length === 1 && inList[0].includes('ube'));
    const docs = openDocs(narrowest.model).valuesTable(narrowest.id);
    ok('docs: a values table indents each term beneath its broader one, those that are not values in italics and noted',
        docs.caption === `Values of ${narrowest.model.label(narrowest.id)} (suggested)` && docs.markdown.includes('| *Mesh* |') && docs.markdown.includes('| &emsp;*NURBS Surface* |') && docs.markdown.includes('| &emsp;&emsp;Cube |')
        && docs.markdown.includes('Terms in italics group'));
    const undefinedTerms = structuredClone(narrowest.model.raw);
    ['local:mesh', 'local:nurbsSurface', 'local:cube'].forEach((term) => {
        undefinedTerms.terms[term].definition = '';
    });
    const bare = openDocs(openModel(undefinedTerms)).valuesTable(narrowest.id).markdown;
    ok('docs: a values table has a Definition column only where a term has a definition',
        docs.markdown.includes('**Definition**') && !bare.includes('**Definition**'));
}

// ---- each serialization shows a record as it writes it ----

const jsonOf = ((kind, key) => SERIALIZATIONS.find((one) => one.name === 'json').view(model, kind, key));
const rdfOf = ((kind, key) => SERIALIZATIONS.find((one) => one.name === 'rdf').view(model, kind, key));
ok('JSON view: a class a Type chooses is its Entity with a Type value, shown as its subtype schema', jsonOf('class', 'mlv:c-000043').facts
    .some((one) => one.label === 'assetStructureType' && one.value === 'digital.audio')
    && JSON.parse(jsonOf('class', 'mlv:c-000043').snippet.text).properties.assetStructureType.const === 'digital.audio');
ok('JSON view: a class with a definition shows it, and the name its override replaces',
    JSON.parse(jsonOf('class', 'mlv:c-000034').snippet.text).properties.entityType.const === 'Asset' && jsonOf('class', 'mlv:c-000481').derived.name === 'digitalObject');
ok('JSON view: a vocabulary is its list of values, to be read, not edited', !('values' in jsonOf('vocabulary', Object.keys(raw.vocabularies)[0]))
&& Array.isArray(JSON.parse(jsonOf('vocabulary', Object.keys(raw.vocabularies)[0]).snippet.text)['x-controlledValues']));
ok('RDF view: a property is its declaration and shapes, as Turtle', rdfOf('property', 'mlv:c-0003AC').snippet.text.startsWith('omc:hasIdentifierScope')
&& rdfOf('property', 'mlv:c-0003AC').snippet.text.includes('omc:hasIdentifierScopeValueShape'));
ok('names: every class, property and value has one in each serialization', SERIALIZATIONS.every((one) => {
    const names = one.names(model);
    return Object.keys(raw.classes).every((id) => names.classes[id]) && model.propertyIds().every((id) => names.properties[id]);
}));

// ---- named datatypes, in each serialization ----

const lodSchema = JSON.stringify(sliceSchemaOf(model));
ok('JSON writes a named datatype where it is used: its base, narrowed', lodSchema.includes('"type":["integer","null"],"minimum":1,"maximum":100'));
const lodTurtle = SERIALIZATIONS.find((one) => one.name === 'rdf').view(model, 'datatype', 'local:levelOfDetailRange').snippet.text;
ok('RDF declares a named datatype as an OWL 2 restriction of its base', /rdf:type rdfs:Datatype/.test(lodTurtle) && /owl:onDatatype xsd:integer/.test(lodTurtle)
&& /xsd:minInclusive 1/.test(lodTurtle));
ok('the docs name a named datatype in the Type column', SERIALIZATIONS.find((one) => one.name === 'docs').view(model, 'property', 'mlv:c-0003f5').snippet.text.includes('*Level of Detail Range*'));
ok('a union of datatypes is allowed', !checkModel(openModel(changed(raw, (m) => rowsNaming(m, 'mlv:c-0003e4').forEach((row) => {
    row.types = ['string', 'datatype:local:levelOfDetailRange'];
})))).some((one) => one.severity === 'error'));
{
    const withBase = checkModel(openModel(changed(raw, (m) => rowsNaming(m, 'mlv:c-0003e4').forEach((row) => {
        row.types = ['integer', 'datatype:local:levelOfDetailRange'];
    }))));
    ok('a named datatype beside its own base is a warning: the restriction does nothing',
        withBase.some((one) => one.severity === 'warning' && /holds integer and .*restriction does nothing/.test(one.message)));
}

// ---- the documents' attributes tables ----

const docsOf = ((kind, key) => SERIALIZATIONS.find((one) => one.name === 'docs').view(model, kind, key).snippet.text);
const tableRow = ((text, start) => text.split('\n').find((line) => line.startsWith(`| ${start}`)) ?? '');
const assetDocs = docsOf('class', 'mlv:c-000034');
ok('docs: a table is captioned with the class and what it is a Subclass of', assetDocs.startsWith('*Attributes for Asset (subclass of Entity)*'));
ok('docs: the columns are Attribute, Type and Notes', assetDocs.includes('| **Attribute** | **Type** | **Notes** |'));
ok('docs: a relationship to an Entity ends in an arrow, the Entity linked in its Type, with no key line the documents do not write',
    tableRow(assetDocs, '[Asset Structure](mlv:c-000035) →').includes('[*Asset Structure*](mlv:c-000035)') && !assetDocs.includes('a relationship to an Entity, held by reference'));
const entityDocs = docsOf('class', 'mlv:c-000552');
ok('docs: an attribute is linked to its term, in italics where it is the concept it holds, a list is marked, and a required one says so',
    tableRow(entityDocs, '[*Identifier*](mlv:c-000020) […]').includes('Required.'));
ok('docs: a value property names its datatype, and an optional one says nothing of it', tableRow(entityDocs, 'Label').startsWith('| Label | String |')
&& !/Required|Optional/.test(tableRow(entityDocs, 'Label')));
{
    const defined = model.cls('mlv:c-000552').properties.find((row) => !row.note && model.term(row.property)?.definition);
    ok('docs: a row with no note takes its property\'s definition as its Notes', Boolean(defined)
    && entityDocs.split('\n').some((line) => line.includes(`(${defined.property})`) && line.includes(model.term(defined.property).definition)));
}
ok('docs: a class with Subclasses lists them', docsOf('class', 'mlv:c-000035').includes('Subclasses: '));
const valued = model.everyRow().find((row) => row.vocabulary)?.property;
ok('docs: a property from a Controlled Vocabulary says which, and how strict it is', valued && /Values from .*, (enumerated|suggested)\./.test(docsOf('property', valued)));
ok('docs: an intrinsic edge\'s back edge follows its attribute', tableRow(assetDocs, '[Asset Structure](mlv:c-000035) →<br>←for |').length > 0);
ok('docs: and is a row of the relationships table of the class it reaches, noted as the attribute\'s inverse',
    tableRow(docsOf('class', 'mlv:c-000035'), '[*Asset Structure*](mlv:c-000035) | for→').includes('The inverse of Asset\'s Asset Structure attribute.'));
{
    const related = structuredClone(raw);
    related.verbs = { ...related.verbs, 'local:has': { pair: 'local:for' }, 'local:for': { pair: 'local:has' } };
    related.terms['local:has'] = { label: 'Has', definition: '' };
    related.edges.push({
        id: 'mlv:e-000004', domain: 'mlv:c-000034', range: 'mlv:c-000035', forward: { verb: 'local:has' }, narrow: { range: 'local:mesh' }, docs: { note: 'A note.' },
    });
    const relatedView = SERIALIZATIONS.find((one) => one.name === 'docs').view(openModel(related), 'class', 'mlv:c-000034');
    const relatedDocs = relatedView.snippet.text;
    const relatedTables = openDocs(openModel(related));
    ok('docs: a class\'s properties and relationships are Tables apart, as a document cites them',
        relatedTables.tableFor('properties', 'mlv:c-000034').caption.startsWith('Attributes for Asset') && !relatedTables.tableFor('properties', 'mlv:c-000034').markdown.includes('Relationships for')
        && relatedTables.tableFor('edges', 'mlv:c-000034').caption === 'Relationships for Asset' && relatedTables.tableFor('edges', 'mlv:c-000034').markdown.includes('has→<br>←for'));
    ok('docs: a class with no relationships has a Table saying so, though its own view leaves the section out',
        JSON.stringify(openDocs(model).tableFor('edges', 'mlv:c-000034')) === JSON.stringify({ caption: 'Relationships for Asset', markdown: 'No relationships.' })
        && !SERIALIZATIONS.find((one) => one.name === 'docs').view(model, 'class', 'mlv:c-000034').snippet.text.includes('Relationships for'));
    ok('docs: a Table is refused, saying why, for a term that is not that kind of record, and for a view no document draws',
        /is not a Controlled Vocabulary of this Version, so it has no values/.test(openDocs(model).tableFor('values', 'mlv:c-000034').refused)
        && /is not a class in the entity structure, so it has no edges/.test(openDocs(model).tableFor('edges', 'mlv:c-0000zz').refused)
        && /draws no rows table; it draws properties, edges, values/.test(openDocs(model).tableFor('rows', 'mlv:c-000034').refused)
        && /draws no toString table/.test(openDocs(model).tableFor('toString', 'mlv:c-000034').refused));
    ok('docs: a verb edge is a row from its domain, its reverse after it, its narrowed end marked, its note last',
        tableRow(relatedDocs, '[*Asset*](mlv:c-000034) | has→<br>←for |') === `| [*Asset*](mlv:c-000034) | has→<br>←for | [*Asset Structure\\[${model.label('local:mesh')}\\]*](mlv:c-000035) | A note. |`);
}

{
    const namesOf = ((name) => SERIALIZATIONS.find((one) => one.name === name).names(model));
    ok('names: each direction of an edge as each serialization writes it, and each verb',
        JSON.stringify(['json', 'rdf', 'docs'].map((name) => [namesOf(name).edges['mlv:e-000001'], namesOf(name).verbs['local:for']]))
        === JSON.stringify([
            [{ forward: 'AssetStructure', reverse: 'for' }, 'for'],
            [{ forward: 'hasAssetStructure', reverse: 'forAsset' }, 'for'],
            [{ forward: 'Asset Structure', reverse: 'for' }, 'for'],
        ]));
}

{
    const version = { ...raw.version, frozen: false };
    const paths = ((kind, at = version) => Object.fromEntries(plannedOutputs(at, kind).map((one) => [one.id, one.path])));
    ok('build: a test writes under its Version, never where consumers read',
        paths('test').jsonSchema === `build/${version.id}/json/OMC-JSON-${version.id}.schema.json` && !('publishedSchema' in paths('test')) && !('edgeSource' in paths('test'))
        && paths('publication').edgeSource === 'build/source/omc-edges.json');
    const moved = paths('test', { ...version, build: { paths: { jsonSchema: 'out/{version}.json', report: null } } });
    ok('build: a Version moves an output, or leaves it out, in its own settings', moved.jsonSchema === `out/${version.id}.json` && !('report' in moved));
    ok('build: publication waits for a frozen Version with no errors and nothing unpublished',
        publicationRefusals(version, [{ severity: 'error' }, { severity: 'release' }]).length === 3 && !publicationRefusals({ frozen: true }, [{ severity: 'warning' }]).length);
    const findings = [{ severity: 'error', layer: 'model', where: 'class x', message: 'broken' }];
    const made = makeBuild({
        version, records: toRecords(raw), raw, findings, kind: 'test',
    });
    const named = ((suffix) => made.files.find((file) => file.name.endsWith(suffix)));
    ok('build: a test makes every output, a folder output as its files, its report saying why it would not publish',
        Boolean(named('/version.json') && named('/classes.jsonl') && named('.schema.json') && named('omc-ontology.ttl') && named('omc-edges.json'))
        && /## Why it would not publish/.test(named('REPORT.md').body) && /class x: broken/.test(named('REPORT.md').body));
    const tables = JSON.parse(named('docs/tables.json').body);
    ok('build: the docs tables hold each class\'s two Tables, as the Doc Editor is served them, and each term\'s name',
        JSON.stringify(tables.tables['mlv:c-000034'].properties) === JSON.stringify(openDocs(model).tableFor('properties', 'mlv:c-000034'))
        && JSON.stringify(tables.tables['mlv:c-000034'].edges) === JSON.stringify(openDocs(model).tableFor('edges', 'mlv:c-000034'))
        && tables.terms['mlv:c-000034'].label === 'Asset' && typeof tables.terms['mlv:c-000034'].definition === 'string');
    ok('build: only the outputs asked for', makeBuild({
        version, records: toRecords(raw), raw, findings: [], kind: 'test', only: ['jsonSchema'],
    }).files.length === 1);
    ok('build: a refused publication makes nothing', makeBuild({
        version, records: toRecords(raw), raw, findings, kind: 'publication',
    }).files.length === 0);
}

{
    const rowOf = ((property) => ({ property, required: false }));
    const body = { properties: [rowOf('mlv:c-000001')], json: { typeField: {}, inPropertiesObject: ['mlv:c-000001', 'local:moved'] } };
    ok('a class\'s lists of its own rows keep only the rows it has: one moved away leaves none naming it',
        JSON.stringify(withRowListsInStep(body).json.inPropertiesObject) === JSON.stringify(['mlv:c-000001']));
    ok('and a list left empty is taken out, the rest of the block kept',
        JSON.stringify(withRowListsInStep({ ...body, properties: [] }).json) === JSON.stringify({ typeField: {} }));
    const inStep = { ...body, json: { typeField: {}, inPropertiesObject: ['mlv:c-000001'] } };
    ok('and a class already in step is returned as it was', withRowListsInStep(inStep) === inStep);
}

{
    const v = 'vx';
    const ownRecords = [
        record(v, 'version', v, { label: 'X', entity: 'mlv:c-000001' }),
        record(v, 'vocabulary', 'local:mix', { strictness: 'suggested', values: [{ term: 'local:mixFinal', broader: null }, { term: 'mlv:c-0000aa', broader: null, json: { name: 'tv' } }] }),
        record(v, 'vocabulary', 'mlv:c-0000dd', { strictness: 'closed', values: [{ term: 'local:dupFinal', broader: null }] }),
        record(v, 'class', 'mlv:c-000001', {
            is_a: null,
            properties: [
                { property: 'local:mix', types: ['string'], vocabulary: 'local:mix', required: false },
                { property: 'mlv:c-0000dd', types: ['string'], vocabulary: 'mlv:c-0000dd', required: false },
            ],
        }),
        record(v, 'edge', 'local:e1', { domain: 'mlv:c-000001', range: 'mlv:c-000001', forward: { verb: 'local:has' }, narrow: { range: 'local:mixFinal' } }),
        record(v, 'term', 'local:mix', { label: 'Mix', definition: '' }),
        record(v, 'term', 'local:mixFinal', { label: 'finalDeliverable', definition: '' }),
        record(v, 'term', 'local:dupFinal', { label: 'finalDeliverable', definition: '' }),
    ];
    const done = cvImport(ownRecords, {
        view: 'view:cv',
        vocabularies: [
            { model: 'local:mix', head: 'mlv:c-0000bb', values: [{ model: 'local:mixFinal', term: 'mlv:c-0000cc', json: { name: 'finalDeliverable' } }, { model: 'mlv:c-0000aa', term: 'mlv:c-0000aa' }] },
            { model: 'mlv:c-0000dd', head: 'mlv:c-0000bb', values: [{ model: 'local:dupFinal', term: 'mlv:c-0000cc' }] },
        ],
    }, (one) => one);
    const at = ((kind, key) => done.records.find((one) => one.kind === kind && one.key === key));
    ok('importing: a vocabulary is kept under its head, its settings and its values\' JSON names, its values gone',
        JSON.stringify(at('vocabulary', 'mlv:c-0000bb')?.body) === JSON.stringify({ strictness: 'suggested', valueSettings: { 'mlv:c-0000cc': { json: { name: 'finalDeliverable' } }, 'mlv:c-0000aa': { json: { name: 'tv' } } } })
        && !at('vocabulary', 'local:mix') && !at('vocabulary', 'mlv:c-0000dd'));
    const rowAt = ((records, property) => records.find((one) => one.kind === 'class' && one.key === 'mlv:c-000001').body.properties.find((row) => row.property === property));
    ok('importing: each row takes its vocabulary\'s head, keeping its own term',
        rowAt(done.records, 'local:mix').vocabulary === 'mlv:c-0000bb' && rowAt(done.records, 'mlv:c-0000dd').vocabulary === 'mlv:c-0000bb' && Boolean(at('term', 'local:mix')));
    ok('importing: a local value is the vocabulary\'s term wherever it is named, and its own term goes',
        at('edge', 'local:e1').body.narrow.range === 'mlv:c-0000cc' && !at('term', 'local:mixFinal') && !at('term', 'local:dupFinal'));
    ok('importing: the Version imports from the view', at('version', v).body.vocabularyView === 'view:cv');
    const moved = cvImport(ownRecords, { view: 'view:cv', vocabularies: [{ model: 'local:mix', head: 'mlv:c-0000ee', sameTerm: true, values: [] }] }, (one) => one).records;
    const movedAt = ((kind, key) => moved.find((one) => one.kind === kind && one.key === key));
    ok('importing: a head made from the model\'s own term takes its place, the property sharing it moving too',
        Boolean(movedAt('vocabulary', 'mlv:c-0000ee')) && rowAt(moved, 'mlv:c-0000ee')?.vocabulary === 'mlv:c-0000ee' && !rowAt(moved, 'local:mix') && !movedAt('term', 'local:mix'));
}

// ---- the model check passes the slice ----

const findings = checkModel(model);
const errors = findings.filter((f) => f.severity === 'error');
ok('the slice has no errors', errors.length === 0, errors.map((f) => `${f.where}: ${f.message}`).join('\n  '));
const overrides = Object.values(raw.classes).filter((c) => c.json?.name || c.rdf?.name).length
    + Object.values(raw.properties).filter((p) => p.json?.name || p.rdf?.name).length;
ok('each name override is listed as a warning by its serialization',
    findings.filter((f) => /name override/.test(f.message) && f.layer === 'json').length === overrides);
ok('a local term is the Version\'s own: the release cut asks nothing of it', !findings.some((f) => f.severity === 'release' && /local:/.test(f.where)));
ok('a term keeps the vocabulary\'s own status', termEntry({ prefLabel: [], definition: {}, status: 'review' }).status === 'review');
const inReview = { ...raw, terms: { ...raw.terms, 'mlv:c-000034': { ...raw.terms['mlv:c-000034'], status: 'review' } } };
ok('a term the vocabulary has not yet Published is left for the release cut, its status named',
    checkModel(openModel(inReview)).some((f) => f.severity === 'release' && f.message === 'the term for Asset is review in the vocabulary, not published'));
const edgeWarnings = ((edge, verbs = raw.verbs) => checkModel(openModel({ ...raw, verbs, edges: [{ ...raw.edges[0], ...edge }] }))
    .filter((f) => f.severity === 'warning' && f.where.startsWith('edge')).map((f) => f.message));
ok('an edge with no inverse is warned of, and one with an inverse is not',
    edgeWarnings({ reverse: null }).includes('has no inverse') && !edgeWarnings({}).includes('has no inverse'));
{
    const paired = { 'local:for': { pair: 'local:has' }, 'local:has': { pair: 'local:for' } };
    const turned = { id: 'mlv:e-000009', domain: 'mlv:c-000035', range: 'mlv:c-000034', forward: { verb: 'local:for' } };
    const ends = openModel({ ...raw, verbs: paired, terms: { ...raw.terms, 'local:has': { label: 'Has', definition: '' } }, edges: [turned] }).edgeEnds();
    ok('an edge naming no reverse takes its forward verb\'s pair', ends.length === 2 && ends[1].end.verb === 'local:has');
}
ok('a class is an Entity beneath the Version\'s root Entity, and otherwise a Property class',
    model.kindOf('mlv:c-000552') === 'entity' && model.kindOf('mlv:c-000043') === 'entity' && model.kindOf('mlv:c-000020') === 'propertyClass');

{
    // Asset's assetStructure holds Asset Structure, whose Subclasses have rows of their own.
    const { choices } = model.pathChoices('mlv:c-000034', ['mlv:c-000035']);
    ok('a row path may go on through a row only a Subclass of the held class has',
        choices.length === 2 && choices[1].some((one) => one.property === 'mlv:c-000443')
        && choices[0].find((one) => one.property === 'mlv:c-000035')?.leadsOn === true);
    const toValue = choices[1].find((one) => !one.leadsOn);
    ok('a row path ends where its last row holds no class, and not where a step is no choice',
        model.pathChoices('mlv:c-000034', ['mlv:c-000035', toValue.property]).ends
        && !model.pathChoices('mlv:c-000034', ['mlv:c-000035']).ends && !model.pathChoices('mlv:c-000034', ['local:nothing']).ends);
    const tied = structuredClone(raw);
    Object.values(tied.classes).forEach((one) => Reflect.deleteProperty(one, 'rank'));
    const unranked = openModel(tied).subclasses('mlv:c-000035');
    ok('Subclasses of the same rank are ordered by name', unranked.map((id) => tied.terms[id]?.label ?? id).join('|')
    === [...unranked].map((id) => tied.terms[id]?.label ?? id).sort(new Intl.Collator('en', { sensitivity: 'base', numeric: true }).compare).join('|'));
}
{
    const { blocks, choices } = editingFormat();
    ok('an editor is given each serialization\'s block on every kind it describes, as the shape holds it',
        SERIALIZATIONS.every((one) => Object.entries(one.blocks).every(([kind, block]) => blocks[one.name][kind] === block.schema)));
    ok('an editor is given the choices the shape offers', choices.datatypes.includes('any') && !choices.bases.includes('any') && choices.listed.includes('top'));
}

// ---- and refuses each broken copy ----

/** Every finding a broken copy raised that names no record, which should be none. */
const unplaced = [];

/**
 * @param {string} what
 * @param {function(object): void} breakIt
 * @param {RegExp} pattern - The error message expected
 * @param {string} [layer] - The layer expected to raise it
 */
function refuses(what, breakIt, pattern, layer) {
    const broken = structuredClone(raw);
    breakIt(broken);
    const found = checkModel(openModel(broken));
    unplaced.push(...found.filter((f) => !f.about?.length).map((f) => `${what}: ${f.where}: ${f.message}`));
    const hit = found.find((f) => f.severity === 'error' && pattern.test(f.message) && (!layer || f.layer === layer));
    ok(`refuses ${what}`, Boolean(hit));
}

refuses('a model record carrying a serialization\'s name', (m) => {
    m.properties['mlv:c-0003AC'] = { alias: 'scope' };
}, /shape/);
refuses('a term with no name', (m) => {
    m.terms['mlv:c-0003e4'].label = '';
}, /shape/);
refuses('a class that is its own parent', (m) => {
    m.classes['mlv:c-000043'].is_a = 'mlv:c-000043';
}, /own ancestor/, 'model');
refuses('Subclasses JSON has no Type to choose among', (m) => {
    delete m.classes['mlv:c-000035'].json;
}, /nothing in JSON says which/, 'json');
refuses('a name override on an Entity, whose name is its entityType', (m) => {
    m.classes['mlv:c-000034'].json = { ...m.classes['mlv:c-000034'].json, name: 'Thing' };
}, /on an Entity/, 'json');
refuses('a Type field under another', (m) => {
    m.classes['mlv:c-000481'].json.typeField = {};
}, /has one already/, 'json');
refuses('two Subclasses given one Type value', (m) => {
    m.classes['mlv:c-00003D'].json.name = 'audio';
}, /names both/, 'json');
refuses('a Version that does not say what a reference holds', (m) => {
    delete m.version.json.referenceProperty;
}, /what a reference to an Entity holds/, 'json');
{
    const renamed = structuredClone(raw);
    renamed.classes['mlv:c-000020'].json = { name: 'Id' };
    const reference = genJsonSchema(openModel(renamed)).$defs.core?.properties?.reference ?? genJsonSchema(openModel(renamed)).$defs.reference;
    ok('a reference holds the property the Version names, whatever JSON calls the class it holds', Boolean(reference?.properties?.identifier));
}
{
    const clashing = structuredClone(raw);
    clashing.classes['mlv:c-00003D'].json.name = 'audio';
    const found = checkModel(openModel(clashing)).find((f) => /names both/.test(f.message) && f.where.startsWith('Type values'));
    ok('a Type value clash names the two classes given it', found?.message === 'digital.audio names both mlv:c-000043 and mlv:c-00003D');
    const looped = structuredClone(raw);
    looped.classes['mlv:c-000043'].is_a = 'mlv:c-00003D';
    looped.classes['mlv:c-00003D'].is_a = 'mlv:c-000043';
    looped.classes['mlv:c-0003ef'].is_a = 'mlv:c-000043';
    const inCycle = checkModel(openModel(looped)).filter((f) => f.message === 'is its own ancestor').map((f) => f.where).sort();
    ok('each class in a cycle is its own ancestor, and one that only leads into it is not', inCycle.join() === 'class mlv:c-00003D,class mlv:c-000043');
}
refuses('a row holding both a class and a datatype', (m) => {
    rowsNaming(m, 'mlv:c-000035')[0].types = ['class:mlv:c-000035', 'string'];
}, /holds both classes and datatypes/);
refuses('a row holding both an Entity and a Property class', (m) => {
    rowsNaming(m, 'mlv:c-000035')[0].types = ['class:mlv:c-000035', 'class:mlv:c-000020'];
}, /both Entities and Property classes/);
refuses('a pattern on a datatype narrowing a number', (m) => {
    m.datatypes['local:levelOfDetailRange'].pattern = '^1';
}, /a pattern is for a string/);
refuses('a range on a datatype narrowing a string', (m) => {
    m.datatypes['local:levelOfDetailRange'] = { base: 'string', maximum_value: 10 };
}, /needs an integer or a number/);
refuses('a row naming a datatype the Version does not have', (m) => {
    rowsNaming(m, 'mlv:c-0003e4')[0].types = ['datatype:local:nowhere'];
}, /not a datatype of this Version/);
refuses('a vocabulary on a row whose datatype narrows a number', (m) => {
    Object.values(m.classes).flatMap((c) => c.properties).find((row) => row.vocabulary).types = ['datatype:local:levelOfDetailRange'];
}, /a vocabulary value is a string/);
refuses('a class taking in Mixins, which the model does not have', (m) => {
    m.classes['mlv:c-000034'].mixins = [];
}, /shape/);
refuses('a Version whose root Entity has a parent', (m) => {
    m.classes['mlv:c-000552'].is_a = 'mlv:c-000034';
}, /root Entity/);
refuses('a list that holds more at least than at most', (m) => {
    m.classes['mlv:c-000552'].properties[0].cardinality = { minItems: 3, maxItems: 2 };
}, /at least 3 but at most 2/);
refuses('a JSON key used twice on one class', (m) => {
    m.properties['local:label'] = { json: { name: 'description' } };
}, /names both/, 'json');
refuses('two properties given one RDF name', (m) => {
    m.properties['local:label'] = { rdf: { name: rdf.propertyName('mlv:c-0003AC') } };
}, /names both/, 'rdf');
refuses('a value broader than itself', (m) => {
    const vocabulary = Object.values(m.vocabularies).find((one) => one.values.length > 1);
    vocabulary.values[0].broader = vocabulary.values[1].term;
    vocabulary.values[1].broader = vocabulary.values[0].term;
}, /broader than itself/, 'model');
refuses('a row naming a property that does not exist', (m) => {
    m.classes['mlv:c-000034'].properties.push({ property: 'mlv:c-0000ZZ', required: false });
}, /shape|not a property/);
refuses('an edge path that does not lead to its range', (m) => {
    m.edges[0].forward.path = ['mlv:c-000553'];
}, /the path .* leads from Asset to .*, not to Asset Structure/);
refuses('an edge to a class that is not an Entity', (m) => {
    m.edges[0].range = 'mlv:c-00004D';
}, /is not an Entity/);
refuses('two edges holding one verb to one Entity', (m) => {
    m.edges.push({ ...structuredClone(m.edges[0]), id: 'mlv:e-000002' });
}, /for to Asset is held by two edges/);
refuses('an edge naming a verb the Version does not have', (m) => {
    m.edges[0].reverse.verb = 'local:has';
    m.terms['local:has'] = { label: 'Has', definition: '' };
}, /is not a verb/);
refuses('an edge excepting a class not beneath its end', (m) => {
    m.edges[0].except = { range: ['mlv:c-000034'] };
}, /which is not beneath/);
refuses('an edge narrowed to a value no vocabulary of its class holds', (m) => {
    m.edges[0].narrow = { domain: 'mlv:c-000034' };
}, /neither a value of a Controlled Vocabulary it holds/);
refuses('a verb paired with one that is not a verb', (m) => {
    m.verbs['local:for'].pair = 'mlv:c-000034';
}, /is not a verb/);
refuses('two edges with one id', (m) => {
    m.edges.push({ ...structuredClone(m.edges[0]), reverse: null });
}, /id is held by two edges/);

// ---- subsets, an Entity's colour, and its merge key ----

const ASSET_NAME_FULL = ['local:assetName', 'mlv:c-000561'];
/** The slice with two subsets, Asset filed in one, coloured and given a merge key. */
const presented = ((from) => {
    const copy = structuredClone(from);
    copy.version.subsets = { Asset: { rank: 0 }, MediaCreationContext: { title: 'Media Creation Context', rank: 1 } };
    copy.classes['mlv:c-000034'].inSubset = ['Asset'];
    copy.classes['mlv:c-000034'].presentation = { color: 'purple.100' };
    copy.classes['mlv:c-000034'].json = { ...copy.classes['mlv:c-000034'].json, mergeKey: [ASSET_NAME_FULL] };
    return copy;
});
{
    const shown = openModel(presented(raw));
    const problems = checkModel(shown).filter((f) => f.severity === 'error');
    ok('a subset, a colour and a merge key on an Entity pass the check', !problems.length, problems.map((f) => f.message).join('; '));
    const unfiled = checkModel(shown).filter((f) => f.severity === 'warning' && / is in no subset$/.test(f.message)).map((f) => f.where);
    ok('once the Version declares subsets, a class in none is warned of, and one in a subset is not',
        unfiled.includes('class mlv:c-000035') && !unfiled.includes('class mlv:c-000034'));
    const orphaned = structuredClone(raw);
    orphaned.terms['local:orphan'] = { label: 'Orphan', definition: '' };
    orphaned.classes['local:orphan'] = { abstract: false, is_a: null, properties: [] };
    const unheld = checkModel(openModel(orphaned)).filter((f) => f.severity === 'warning' && / is held by no property$/.test(f.message)).map((f) => f.where);
    ok('a Property class no property holds is warned of, and one held through a class beneath it is not',
        unheld.join() === 'class local:orphan');
    ok('generalConfig: an Entity\'s group is its subset\'s title or name, its colour a swatch name, its merge key dotted JSON keys',
        JSON.stringify(genGeneralConfig(shown).Asset) === JSON.stringify({ group: 'Asset', color: 'purple.100', mergeKey: ['assetName.fullName'] })
        && JSON.stringify(genGeneralConfig(shown).AssetStructure) === JSON.stringify({ mergeKey: [] }));
    const viewed = SERIALIZATIONS.find((one) => one.name === 'json').view(shown, 'class', 'mlv:c-000034');
    ok('JSON view: each part of a merge key is given as JSON writes it, and not again among the facts',
        JSON.stringify(viewed.paths) === JSON.stringify([{ path: ASSET_NAME_FULL, text: 'assetName.fullName' }]) && !viewed.facts.some((one) => one.label === 'Merge key'));
    const sampleRate = model.propertyIds().find((id) => json.jsonKey(id) === 'audioSampleRate');
    ok('JSON: a path through a row only Subclasses have goes through the properties object, and resolves back',
        json.keysAlong('mlv:c-000035', [sampleRate]).join('.') === 'assetStructureProperties.audioSampleRate'
        && json.resolvePath('mlv:c-000035', ['assetStructureProperties', 'audioSampleRate']).join() === sampleRate);
    const nested = presented(raw);
    nested.version.subsets.AssetFunctions = { title: 'Asset Functions', parent: 'Asset', rank: 0 };
    nested.properties['mlv:c-0003AC'] = { inSubset: ['Asset', 'AssetFunctions'] };
    const nestedErrors = checkModel(openModel(nested)).filter((f) => f.severity === 'error');
    ok('a subset inside another, and a property filed in two, pass the check', !nestedErrors.length, nestedErrors.map((f) => f.message).join('; '));
}
refuses('a subset inside one the Version does not declare', (m) => {
    m.version.subsets = { Functions: { parent: 'Asset', rank: 0 } };
}, /does not declare/, 'model');
refuses('a subset inside itself', (m) => {
    m.version.subsets = { A: { parent: 'B', rank: 0 }, B: { parent: 'A', rank: 0 } };
}, /sits inside itself/, 'model');
refuses('a vocabulary filed in a subset the Version does not declare', (m) => {
    Object.values(m.vocabularies)[0].inSubset = ['Nowhere'];
}, /does not declare/, 'model');
{
    const parent = Object.keys(raw.classes).find((id) => model.subclasses(id).length > 1);
    const ranked = structuredClone(raw);
    const [first, ...rest] = model.subclasses(parent);
    ranked.classes[rest[rest.length - 1]].rank = 0;
    const order = openModel(ranked).subclasses(parent);
    ok('a ranked Subclass comes first, and those with no rank keep model order after it',
        order[0] === rest[rest.length - 1] && JSON.stringify(order.slice(1)) === JSON.stringify([first, ...rest.slice(0, -1)]));
}
ok('seed: a header colour is the swatch whose light fill it is, and another colour is none',
    swatchOf('#EBDEF0') === 'purple.100' && swatchOf('#2980B9') === 'blue.500' && swatchOf('#123456') === null);
{
    const verbEnd = ((verb, rdfName) => ({
        placement: 'edges', verb, rdfName, json: true, rdf: true,
    }));
    const stored = [{ kind: 'version', key: 'x', body: {} }, {
        kind: 'edge',
        key: 'mlv:e-000005',
        body: {
            domain: 'mlv:c-000035', range: 'mlv:c-000034', forward: verbEnd('for', 'forAsset'), reverse: { placement: 'property', path: ['mlv:c-000035'], json: true, rdf: false }, status: 'draft',
        },
    }];
    const { records: after, unmatched } = edgesToModel(stored, (one) => one);
    const edge = after.find((one) => one.kind === 'edge').body;
    ok('migration: an edge is turned so its intrinsic direction is forward, its verb a local term and a verb record',
        edge.domain === 'mlv:c-000034' && edge.forward.path?.[0] === 'mlv:c-000035' && edge.reverse.verb === 'local:for'
        && after.some((one) => one.kind === 'verb' && one.key === 'local:for') && after.some((one) => one.kind === 'term' && one.key === 'local:for')
        && !('status' in edge));
    ok('migration: a direction once left out of RDF is reported, now in both', unmatched.some((note) => /left out of RDF/.test(note)));
    const named = verbsCamelCase([
        { version: 'v', kind: 'verb', key: 'local:featuresIn', body: {} },
        { version: 'v', kind: 'term', key: 'local:featuresIn', body: { label: 'Features In', definition: '' } },
        { version: 'v', kind: 'term', key: 'local:other', body: { label: 'Some Thing', definition: '' } },
    ], (one) => one);
    ok('migration: a verb is named in camelCase, any other term left as it is',
        named.records[1].body.label === 'featuresIn' && named.records[2].body.label === 'Some Thing' && named.changed.length === 1);
    ok('a verb not named in camelCase is a warning', checkModel(openModel({ ...raw, terms: { ...raw.terms, [Object.keys(raw.verbs)[0]]: { label: 'Features In', definition: '' } } }))
        .some((f) => f.severity === 'warning' && /not written in camelCase \(featuresIn\)/.test(f.message)));
}
{
    const stored = [{ kind: 'version', key: 'x', body: {} }, { kind: 'class', key: 'mlv:c-000034', body: { abstract: false, is_a: null, mixins: [], properties: [] } }];
    const dropped = dropMixins(stored, (one) => ({ ...one, modified: 'now' }));
    ok('migration: an empty Mixins list is dropped from a class, and the class restamped',
        !('mixins' in dropped.records[1].body) && dropped.records[1].modified === 'now' && dropped.changed.length === 1 && dropped.records[0] === stored[0]);
    let refused = null;
    try {
        dropMixins([{ kind: 'class', key: 'local:assetVersion', body: { mixin: true, mixins: [], properties: [] } }], (one) => one);
    } catch (err) {
        refused = err.message;
    }
    ok('migration: a Version with a Mixin is refused, not stripped of it', /local:assetVersion/.test(refused ?? ''));
}
{
    const stored = [
        { kind: 'version', key: 'x', body: {} },
        { kind: 'class', key: 'mlv:c-000034', body: { abstract: false, is_a: null, closed: true, properties: [] } },
        { kind: 'class', key: 'mlv:c-000035', body: { abstract: false, is_a: null, properties: [] } },
    ];
    const dropped = dropClosed(stored, (one) => ({ ...one, modified: 'now' }));
    ok('migration: the closed flag is taken off a class that has it, and only that class restamped',
        !('closed' in dropped.records[1].body) && dropped.records[1].modified === 'now' && dropped.records[2] === stored[2] && dropped.changed.length === 1);
}
{
    const typed = ((key, body) => ({ kind: 'class', key, body: { is_a: null, properties: [], ...body } }));
    const stored = [
        typed('a', { json: { typeField: { required: false, shortSegments: false } } }),
        typed('b', { abstract: true, json: { typeField: { required: true } } }),
        typed('c', {}),
    ];
    const moved = typeAlwaysRequired(stored, (one) => ({ ...one, modified: 'now' }));
    ok('migration: required comes off each Type field, the rest of it kept',
        JSON.stringify(moved.records[0].body.json.typeField) === '{"shortSegments":false}'
        && JSON.stringify(moved.records[1].body.json.typeField) === '{}' && moved.records[2] === stored[2]);
}
{
    const abstractRoot = structuredClone(raw);
    abstractRoot.classes['mlv:c-000035'].abstract = true;
    const structureType = genJsonSchema(openModel(abstractRoot)).$defs.Asset.properties.AssetStructure;
    ok('JSON: an abstract Type root is still written, and is no value of its Type',
        Boolean(structureType) && !structureType.properties.assetStructureType['x-controlledSubtypes'].includes('assetStructure'));
    ok('JSON: a Type is always required, and never null',
        genJsonSchema(model).$defs.Asset.properties.AssetStructure.required.includes('assetStructureType')
        && genJsonSchema(model).$defs.Asset.properties.AssetStructure.properties.assetStructureType.type === 'string');
    ok('JSON view: an Entity offers no name override, and no class offers short segments',
        jsonOf('class', 'mlv:c-000034').hidden.join() === 'name,typeField.shortSegments' && jsonOf('class', 'mlv:c-000043').hidden.join() === 'typeField.shortSegments');
}
{
    const stored = [
        { kind: 'version', key: 'x', body: {} },
        { kind: 'class', key: 'a', body: { is_a: null, properties: [{ property: 'p', required: false, note: 'n' }] } },
        { kind: 'class', key: 'b', body: { is_a: null, properties: [{ property: 'p', required: true }] } },
        { kind: 'property', key: 'p', body: { types: ['string'], vocabulary: 'v', inSubset: ['S'] } },
        { kind: 'property', key: 'q', body: { types: ['integer'] } },
    ];
    const moved = rowsHoldTypes(stored, (one) => ({ ...one, modified: 'now' }));
    const body = ((kind, key) => moved.records.find((one) => one.kind === kind && one.key === key)?.body);
    ok('migration: each row takes its property\'s types and vocabulary, after its property and before the rest',
        JSON.stringify(body('class', 'a').properties[0]) === JSON.stringify({
            property: 'p', types: ['string'], vocabulary: 'v', required: false, note: 'n',
        }) && body('class', 'b').properties[0].types.join() === 'string');
    ok('migration: a property record keeps what is said of the term, and one left saying nothing goes',
        JSON.stringify(body('property', 'p')) === JSON.stringify({ inSubset: ['S'] }) && !body('property', 'q'));
    ok('migration: run again, it moves nothing', !rowsHoldTypes(moved.records, (one) => one).changed.length);
    let refused = null;
    try {
        rowsHoldTypes([{ kind: 'class', key: 'a', body: { properties: [{ property: 'r', required: false }] } }], (one) => one);
    } catch (error) {
        refused = error.message;
    }
    ok('migration: a row whose property has no record is refused, naming it', /a\.r/.test(refused ?? ''));
}
{
    // One term, two classes, two things held: Members of an Asset Group and of a Participant Group.
    const shared = changed(raw, (m) => {
        m.terms['local:members'] = { label: 'Members', definition: 'Holds the members of the group.' };
        m.classes['mlv:c-000560'].properties.push({ property: 'local:members', types: ['string'], required: false });
        m.classes['mlv:c-000020'].properties.push({ property: 'local:members', types: ['integer'], required: false });
    });
    const sharedModel = openModel(shared);
    const sharedErrors = checkModel(sharedModel).filter((one) => one.severity === 'error');
    ok('one term used by two classes holding different things passes the check', !sharedErrors.length, sharedErrors.map((one) => one.message).join('; '));
    const held = [];
    const walk = ((node) => {
        if (!node || typeof node !== 'object') return;
        if (node.properties?.members) held.push(JSON.stringify(node.properties.members.type));
        Object.values(node).forEach(walk);
    });
    walk(genJsonSchema(sharedModel));
    ok('JSON: each class\'s definition holds what its own row holds', held.sort().join(' ') === '["integer","null"] ["string","null"]', held.join(' '));
    const shapes = genShapes(sharedModel);
    const sharedRdf = openRdf(sharedModel);
    ok('SHACL: one shape per class for what its row holds, not a union over both',
        shapes.includes(`sh:targetClass omc:${sharedRdf.className('mlv:c-000560')} ;\n  sh:property [ sh:path omc:hasMembers ; sh:datatype xsd:string ]`)
        && shapes.includes(`sh:targetClass omc:${sharedRdf.className('mlv:c-000020')} ;\n  sh:property [ sh:path omc:hasMembers ; sh:datatype xsd:integer ]`),
        shapes.split('\n').filter((line) => /Members/.test(line)).join('\n'));
}

// ---- a Type root's own rows written in its properties object (the v3.0 bags) ----
{
    const bagged = structuredClone(raw);
    bagged.classes['mlv:c-000035'].json.inPropertiesObject = ['local:assetStructureName'];
    const m = openModel(bagged);
    const j = openJson(m);
    const def = genJsonSchema(m).$defs.Asset.properties.AssetStructure;
    ok('JSON: a root\'s row listed in the properties object is written there, not at the top level',
        !('assetStructureName' in def.properties) && 'assetStructureName' in def.properties.assetStructureProperties.properties);
    ok('JSON: a path through it goes through the properties object, and resolves back',
        j.keysAlong('mlv:c-000035', ['local:assetStructureName']).join('.') === 'assetStructureProperties.assetStructureName'
        && j.resolvePath('mlv:c-000035', ['assetStructureProperties', 'assetStructureName']).join() === 'local:assetStructureName'
        && j.resolvePath('mlv:c-000035', ['assetStructureName']) === null);
    const structureValues = j.subclassTable().find((one) => one.class === 'mlv:c-000035').values;
    ok('JSON: the subclass table says which keys go in the properties object',
        structureValues.find((one) => one.class === 'mlv:c-000481').keys.find((one) => one.key === 'assetStructureName').inPropertiesObject === true
        && structureValues[0].keys.find((one) => one.key === 'identifier').inPropertiesObject === false);
    ok('a root\'s rows in the properties object pass the check', !checkModel(m).some((f) => f.severity === 'error'));
}
refuses('rows in a properties object on a class with no Type field', (m) => {
    m.classes['mlv:c-000034'].json = { inPropertiesObject: ['local:assetName'] };
}, /shape/);
refuses('a row in the properties object the class does not have', (m) => {
    m.classes['mlv:c-000035'].json.inPropertiesObject = ['local:assetName'];
}, /is not one of its own rows/, 'json');
{
    const row = ((property, more = {}) => ({ property, required: false, ...more }));
    const at = ((key, body) => ({ kind: 'class', key, body }));
    const stored = [
        at('root', { is_a: null, properties: [], json: { typeField: {} } }),
        at('one', { is_a: 'root', properties: [row('p'), row('q'), row('r')] }),
        at('two', { is_a: 'root', properties: [row('p'), row('q', { required: true })] }),
    ];
    const seeded = { classes: { root: { json: { inPropertiesObject: ['p', 'q', 'r'] } } } };
    const moved = bagsToRoot(stored, seeded, (one) => ({ ...one, modified: 'now' }));
    const body = ((key) => moved.records.find((one) => one.key === key).body);
    ok('migration: a key the same on every first-level Subclass goes onto the root once, written in its properties object',
        body('root').properties.map((one) => one.property).join() === 'p' && body('root').json.inPropertiesObject.join() === 'p'
        && body('one').properties.map((one) => one.property).join() === 'q,r' && body('two').properties.map((one) => one.property).join() === 'q');
    ok('migration: a key that differs, or is missing from one, is left and listed',
        moved.unmatched.length === 2 && moved.unmatched.every((one) => /not the same on every first-level Subclass/.test(one)));
    ok('migration: run again, it moves nothing', !bagsToRoot(moved.records, seeded, (one) => one).changed.length);
}
{
    const at = ((kind, key, body) => ({
        _id: `v|${kind}|${key}`, version: 'v', kind, key, body,
    }));
    const stored = [
        at('term', 'draft:frameRate', { label: 'Frame Rate', definition: '', status: 'draft' }),
        at('class', 'draft:frameRate', { is_a: null, properties: [{ property: 'draft:playbackFPS', required: false }], json: { inPropertiesObject: ['draft:playbackFPS'] } }),
        at('property', 'mlv:c-000001', { types: ['class:draft:frameRate', 'datatype:draft:rate', 'string'], note: 'draft: not an id' }),
        at('version', 'v', { entity: 'mlv:c-000552' }),
    ];
    const migrated = draftToLocal(stored, (one) => ({ ...one, modified: 'now' }));
    const found = ((kind, key) => migrated.records.find((one) => one.kind === kind && one.key === key));
    ok('migration: a draft: id becomes local: as a key, a value, a type and a key in a body, its record id with it',
        found('class', 'local:frameRate')?._id === 'v|class|local:frameRate'
        && found('class', 'local:frameRate').body.properties[0].property === 'local:playbackFPS'
        && found('class', 'local:frameRate').body.json.inPropertiesObject[0] === 'local:playbackFPS'
        && found('property', 'mlv:c-000001').body.types.join() === 'class:local:frameRate,datatype:local:rate,string');
    ok('migration: text that only starts like an id is left, and a local term loses its status',
        found('property', 'mlv:c-000001').body.note === 'draft: not an id' && !('status' in found('term', 'local:frameRate').body));
    ok('migration: a record with nothing to change is left as it was, and a rerun changes nothing',
        found('version', 'v') === stored[3] && migrated.changed.length === 3 && !draftToLocal(migrated.records, (one) => one).changed.length);
}
{
    const at = ((kind, key, body) => ({ _id: `v|${kind}|${key}`, version: 'v', kind, key, body }));
    const group = ((member) => ({ properties: [{ property: member, types: [`class:${member}Held`], required: false }] }));
    const stored = [
        at('term', 'local:m1', { label: 'Asset Group Members', definition: 'The Assets.' }),
        at('term', 'local:m2', { label: 'Task Group Member', definition: 'The Tasks.' }),
        at('class', 'a', group('local:m1')),
        at('class', 't', group('local:m2')),
        at('property', 'local:m1', { json: { name: 'Member' } }),
        at('property', 'local:m2', { json: { name: 'Member' } }),
        at('edge', 'e', { domain: 't', forward: { path: ['local:m2'] } }),
    ];
    const restamp = ((one) => ({ ...one, modified: 'now' }));
    const done = mergeTerms(stored, 'local:m1', ['local:m2'], restamp, { label: 'Members', definition: 'Holds the members of the group.' });
    const found = ((kind, key) => done.records.find((one) => one.kind === kind && one.key === key));
    ok('term merge: rows and edge paths name the term kept, each row keeping what it holds',
        found('class', 't').body.properties[0].property === 'local:m1' && found('class', 't').body.properties[0].types[0] === 'class:local:m2Held'
        && found('edge', 'e').body.forward.path[0] === 'local:m1');
    ok('term merge: the merged term and property records go, and the kept term takes the wording',
        !found('term', 'local:m2') && !found('property', 'local:m2') && found('property', 'local:m1')
        && found('term', 'local:m1').body.label === 'Members');
    const refused = ((records, pattern) => {
        try {
            mergeTerms(records, 'local:m1', ['local:m2'], restamp);
            return false;
        } catch (err) {
            return pattern.test(err.message);
        }
    });
    ok('term merge: refused where the property records differ',
        refused(stored.map((one) => (one.key === 'local:m2' && one.kind === 'property' ? at('property', 'local:m2', { json: { name: 'Task' } }) : one)), /differs/));
    ok('term merge: refused where a class would hold the term on two rows',
        refused([...stored, at('class', 'both', { properties: [...group('local:m1').properties, ...group('local:m2').properties] })], /on 2 rows/));
}
refuses('a class in a subset the Version does not declare', (m) => {
    m.classes['mlv:c-000034'].inSubset = ['Nowhere'];
}, /which the Version does not declare/, 'model');
refuses('a presentation on a value class', (m) => {
    m.classes['mlv:c-000020'].presentation = { color: 'grey.300' };
}, /only an Entity has/, 'model');
refuses('a colour that is not a hue and a step', (m) => {
    m.classes['mlv:c-000034'].presentation = { color: '#EBDEF0' };
}, /shape/);
refuses('a merge key through a row that is not there', (m) => {
    Object.assign(m, presented(m));
    m.classes['mlv:c-000034'].json.mergeKey = [['local:assetName', 'mlv:c-0003AC']];
}, /Identifier Scope is not a row where the key takes it/, 'json');
refuses('a merge key ending on a structured value', (m) => {
    Object.assign(m, presented(m));
    m.classes['mlv:c-000034'].json.mergeKey = [['local:assetName']];
}, /ends on a structured value/, 'json');
refuses('a merge key on a value class', (m) => {
    m.classes['mlv:c-000560'].json = { mergeKey: [['mlv:c-000561']] };
}, /which only an Entity has/, 'json');
ok('every finding names the records it is about, the slice\'s and each broken copy\'s',
    !unplaced.length && findings.every((f) => f.about?.length), unplaced.join('\n  '));
{
    const aboutOf = ((m, test) => checkModel(openModel(m)).find(test)?.about ?? null);
    const keyClash = structuredClone(raw);
    const [first, second] = keyClash.classes['mlv:c-000034'].properties;
    keyClash.properties[second.property] = { ...keyClash.properties[second.property], json: { name: json.jsonKey(first.property) } };
    const clashAbout = aboutOf(keyClash, (f) => f.where === 'JSON keys of mlv:c-000034');
    ok('a clash of JSON keys is about the class and both properties',
        JSON.stringify(clashAbout) === JSON.stringify([{ kind: 'class', key: 'mlv:c-000034' }, { kind: 'property', key: first.property }, { kind: 'property', key: second.property }]),
        JSON.stringify(clashAbout));
    const threeNames = structuredClone(raw);
    const named3 = Object.keys(threeNames.classes).slice(0, 3);
    named3.forEach((id) => Object.assign(threeNames.classes[id], { rdf: { ...threeNames.classes[id].rdf, name: 'Clashed' } }));
    const clashes3 = checkModel(openModel(threeNames)).filter((f) => f.message.startsWith('Clashed names'));
    ok('a name given to three classes is one finding about all three', clashes3.length === 1
    && named3.every((id) => clashes3[0].about.some((one) => one.kind === 'class' && one.key === id)), JSON.stringify(clashes3));
    const badTerm = structuredClone(raw);
    badTerm.terms['mlv:c-000034'].gadget = true;
    ok('a shape error in a term is about the records keyed by it, not the term',
        JSON.stringify(checkShape(badTerm)[0]?.about) === JSON.stringify([{ kind: 'class', key: 'mlv:c-000034' }]), JSON.stringify(checkShape(badTerm)));
    const subsetLoop = structuredClone(raw);
    subsetLoop.version.subsets = { ...subsetLoop.version.subsets, LoopA: { rank: 98, parent: 'LoopB' }, LoopB: { rank: 99, parent: 'LoopA' } };
    ok('a finding about a subset is about the Version, whose settings declare it',
        JSON.stringify(aboutOf(subsetLoop, (f) => f.message === 'sits inside itself')) === JSON.stringify([{ kind: 'version' }]));
    const badShape = structuredClone(raw);
    badShape.classes['mlv:c-000034'].gadget = true;
    ok('a shape error is about the record its path falls in',
        JSON.stringify(checkShape(badShape)[0]?.about) === JSON.stringify([{ kind: 'class', key: 'mlv:c-000034' }]), JSON.stringify(checkShape(badShape)));
}

/** The slice with one more edge, checked. */
const withEdge = ((edge) => {
    const copy = structuredClone(raw);
    copy.edges.push(edge);
    copy.verbs['local:related'] = { pair: 'local:related' };
    copy.terms['local:related'] = { label: 'Related', definition: '' };
    return checkModel(openModel(copy)).filter((f) => f.severity === 'error');
});
ok('a symmetric edge holding one verb at both ends is one edge, not two',
    !withEdge({ id: 'mlv:e-000002', domain: 'mlv:c-000034', range: 'mlv:c-000034', forward: { verb: 'local:related' } }).length);
ok('a verb paired with itself is symmetric, and pairs back',
    !edgeWarnings({}, { ...raw.verbs, 'local:for': { pair: 'local:for' } }).length);

// ---- the JSON Schema ----

const sliceSchema = genJsonSchema(model);
ok('an edge written in the edges object is under its verb, on the Entity holding it',
    Boolean(sliceSchema.$defs.Asset.properties.AssetStructure.properties.edges.properties.for?.properties.Asset));
const shared = genJsonSchema(openModel({ ...raw, version: { ...raw.version, json: { ...raw.version.json, layout: { ...raw.version.json.layout, edges: '#/$defs/core/properties/edges' } } } }));
ok('with the layout naming one, every Entity shares one edges object',
    shared.$defs.Asset.properties.Asset.properties.edges.$ref === '#/$defs/core/properties/edges'
    && Boolean(shared.$defs.core.properties.edges.properties.for.properties.Asset));
const structureDef = sliceSchema.$defs.Asset.properties.AssetStructure.properties;
ok('a Type root gets its Type field, listing itself and every Subclass, and its open properties object',
    structureDef.assetStructureType?.['x-controlledSubtypes']?.[0] === 'assetStructure'
    && structureDef.assetStructureType['x-controlledSubtypes'].includes('digital.audio')
    && structureDef.assetStructureProperties?.additionalProperties === true);
const table = genSubclassTable(model).roots.find((one) => one.class === 'mlv:c-000035');
ok('the subclass table gives each Type value the keys allowed on it, inherited ones included',
    table?.typeKey === 'assetStructureType' && table.values.find((one) => one.value === 'digital.audio')?.keys.some((one) => one.key === 'identifier'));

const ajv = new Ajv2019({ allErrors: true, strict: true, allowUnionTypes: true });
addFormats(ajv);
ajv.addKeyword({ keyword: 'x-controlledValues', schemaType: 'array' });
ajv.addKeyword({ keyword: 'x-controlledSubtypes', schemaType: 'array' });
const validate = ajv.compile(sliceSchema);
checked += 1;

cases.filter((one) => one.expect.json).forEach((one) => {
    const valid = validate(one.instance);
    ok(`${one.name} is ${one.expect.json}`, valid === (one.expect.json === 'valid'), JSON.stringify(validate.errors));
});
{
    // A subtype's schema, beside the published one its $refs reach: only what it says about the Type and the properties object.
    const audio = genJsonSchema(model, { subtype: 'mlv:c-000043' });
    const bag = audio.properties.assetStructureProperties.properties;
    const rootBag = sliceSchema.$defs.Asset.properties.AssetStructure.properties.assetStructureProperties.properties;
    const other = Object.keys(rootBag).find((key) => !(key in bag));
    const validateAudio = ajv.compile(audio);
    const errorsAt = ((instance, path) => {
        validateAudio(instance);
        return (validateAudio.errors ?? []).filter((one) => one.instancePath.startsWith(path));
    });
    ok('a subtype schema refers to its root\'s published definition and fixes the Type value',
        audio.allOf[0].$ref === `${raw.version.json.schemaVersion}#/$defs/Asset/properties/AssetStructure`
        && audio.properties.assetStructureType.const === json.typeValue('mlv:c-000043') && !('$id' in audio));
    ok('a subtype schema accepts its own value and keys, and refuses another value or a key it does not allow',
        Boolean(other) && !errorsAt({ assetStructureType: 'digital.audio', assetStructureProperties: {} }, '/assetStructure').length
        && errorsAt({ assetStructureType: 'digital.image' }, '/assetStructureType').some((one) => one.keyword === 'const')
        && errorsAt({ assetStructureType: 'digital.audio', assetStructureProperties: { [other]: null } }, '/assetStructureProperties')
            .some((one) => one.keyword === 'additionalProperties'));
}

// ---- the seed's schema reader gives back what the generator wrote ----

const read = readSchema(sliceSchema);
ok('reading the generated schema finds nothing it cannot place', read.findings.length === 0, JSON.stringify(read.findings));
const readClass = ((name) => read.classes.find((one) => one.name === name));
const keysOf = ((rows) => rows.map((row) => row.key).join(' '));
const assetId = 'mlv:c-000034';
ok('Asset is read as an Entity with its rows, inherited ones included',
    readClass('Asset')?.kind === 'entity' && keysOf(readClass('Asset').rows) === model.allRows(assetId).map((row) => json.jsonKey(row.property)).join(' '));
const assetRow = ((key) => readClass('Asset').rows.find((row) => row.key === key));
ok('an intrinsic edge is read as an edge to its Entity', assetRow('AssetStructure').value.edge
&& assetRow('AssetStructure').value.types[0].class === 'AssetStructure' && assetRow('AssetStructure').max === 1);
ok('a required row is read with min 1', readClass('Asset').rows.find((row) => row.key === 'identifier').min === 1);
ok('the Subclass-only rows are read from the open properties object',
    keysOf(readClass('AssetStructureProperties').rows) === model.subclassOnlyRows('mlv:c-000035').map((row) => json.jsonKey(row.property)).join(' '));
ok('a closed class is read as closed', readClass('Identifier').closed && !readClass('AssetStructureProperties').closed);

// ---- seeding from the generated schema gives a model that generates the same schema ----

// The slice's terms in the vocabulary's shape, each with its JSON name as token, and an Entity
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
        ...raw.classes[id].properties.map((row) => ({ id: row.property, label: raw.terms[row.property].label, collection: id, tags: [], children: [] })),
        ...model.subclasses(id).map(nodeOf),
    ],
}));
const testStructure = { view: { id: 'view:test' }, tree: Object.keys(raw.classes).filter((id) => !raw.classes[id].is_a).map(nodeOf) };
const { raw: seeded } = assemble(read, matchTerms(read, vocabTerms, testStructure), raw.version, 'mlv:c-000552');
// As the seed does: an edge for each intrinsic row, since the slice brings no Edge Editor records.
seeded.edges = seedEdges([], openModel(seeded)).edges;
const seededModel = openModel(seeded);
ok('seeding gives an Entity\'s intrinsic row an edge, with no inverse yet', seeded.edges.some((edge) => edge.domain === 'mlv:c-000034' && edge.forward.path?.join() === 'mlv:c-000035' && edge.reverse === null));
const seededErrors = checkModel(seededModel).filter((f) => f.severity === 'error');
ok('the seeded model passes the model check', !seededErrors.length, seededErrors.map((f) => `${f.where}: ${f.message}`).join('\n  '));
const under = ((m, rootId) => Object.keys(m.raw.classes).filter((id) => openJson(m).typeRoot(id) === rootId).sort().join());
ok('the seed finds the Subclasses each Type value names', under(seededModel, 'mlv:c-000035') === under(model, 'mlv:c-000035'));
const roundTrip = parity(sliceSchema, genJsonSchema(seededModel));
ok('the schema generated from the seed matches the first, key by key', !roundTrip.length, JSON.stringify(roundTrip.slice(0, 5)));

// ---- RDF: both files parse and nothing dangles; the test instances convert ----

const sliceOntology = genOntology(model);
const sliceShapes = genShapes(model);
const parsed = checkTurtle(sliceOntology, sliceShapes, raw.version.rdf.namespace);
ok('the ontology and shapes parse, and nothing in them dangles', parsed.problems.length === 0, parsed.problems.join('\n  '));
ok('a Subclass is a class, and RDF declares no Type property',
    sliceOntology.includes('omc:DigitalAudio\n') && !/assetStructureType/i.test(sliceOntology));
ok('a Subclass-only property used elsewhere is a warning, not a violation',
    /omc:hasAudioSampleRateUsageShape[^.]*sh:severity sh:Warning/s.test(sliceShapes));
{
    const optional = structuredClone(raw);
    Object.assign(optional.classes['mlv:c-000034'].properties.find((row) => row.property === 'local:assetName'), { required: false, cardinality: { minItems: 2, maxItems: null } });
    const shapes = genShapes(openModel(optional));
    ok('an optional list holding at least two when given is, in SHACL, none or at least two',
        shapes.includes('sh:or ( [ sh:property [ sh:path omc:hasAssetName ; sh:maxCount 0 ] ] [ sh:property [ sh:path omc:hasAssetName ; sh:minCount 2 ] ] )')
        && !checkTurtle(genOntology(openModel(optional)), shapes, raw.version.rdf.namespace).problems.length);
}
{
    const rdfModel = openModel(raw);
    const viewOf = ((kind, key) => SERIALIZATIONS.find((one) => one.name === 'rdf').view(rdfModel, kind, key).snippet?.text ?? '');
    ok('a class\'s RDF view is its declaration and its own shapes, picked by the record they are about',
        viewOf('class', 'mlv:c-000034').startsWith('omc:Asset\n') && viewOf('class', 'mlv:c-000034').includes('omc:AssetShape\n'));
    ok('the Version\'s RDF view opens with the prefixes', viewOf('version', raw.version.id).startsWith('@prefix omc:'));
}
ok('an edge verb is a property beneath the generic verb, inverse of the intrinsic end',
    /omc:forAsset\n[^.]*rdfs:subPropertyOf omc:for[^.]*owl:inverseOf omc:hasAssetStructure/s.test(sliceOntology));
{
    const below = Object.keys(raw.classes).find((id) => model.isEntity(id) && model.subclasses(id).length > 1);
    const [kept, dropped] = model.subclasses(below);
    const excepting = structuredClone(raw);
    excepting.edges.push({
        id: 'mlv:e-000003', domain: 'mlv:c-000035', range: below, forward: { verb: 'local:for' }, reverse: null, except: { range: [dropped] },
    });
    const reach = openModel(excepting).edgeReach(excepting.edges[1], 'range');
    ok('an edge reaches the Subclasses of its end, less its exceptions, theirs, and the classes above them',
        !reach.includes(below) && reach.includes(kept) && !reach.includes(dropped));
    const statedRdf = openRdf(openModel(excepting));
    const name = `${statedRdf.verbName('local:for')}${statedRdf.className(below)}`;
    const turtle = genOntology(openModel(excepting));
    const ranges = turtle.slice(turtle.indexOf(`omc:${name}\n`)).split(' .\n')[0].split('\n').find((line) => line.includes('rangeIncludes'));
    ok('RDF states an edge with exceptions over the classes covering what it reaches, not the class above them',
        ranges.includes(`omc:${statedRdf.className(kept)}`) && !ranges.includes(`omc:${statedRdf.className(dropped)}`)
        && !ranges.includes(`omc:${statedRdf.className(below)},`) && !ranges.endsWith(`omc:${statedRdf.className(below)}`));
    const edgesOf = genJsonSchema(openModel(excepting)).$defs.Asset.properties.AssetStructure.properties.edges.properties.for.properties;
    ok('and JSON writes the same ends', Boolean(edgesOf.Asset) && !edgesOf.AssetStructure);
}
cases.filter((one) => one.instance && one.expect.json === 'valid').forEach((one) => {
    const { unknown } = jsonToRdf(model, one.instance);
    ok(`${one.name} converts to RDF with every key known`, !unknown.length, unknown.join(', '));
});
{
    const { document: edgeDoc, problems: edgeProblems } = genEdgeRows(model);
    const rowAt = ((domain, path) => edgeDoc.rows.find((one) => one.domain === domain && one.path === path));
    ok('edge rows: an intrinsic edge is a row at its property, named by its key, its reverse where the verb stores it',
        rowAt('Asset', 'AssetStructure')?.predicate === 'AssetStructure' && rowAt('Asset', 'AssetStructure').inverse.path === 'edges.for.Asset'
        && rowAt('Asset', 'AssetStructure').maxItems === 1 && !edgeProblems.length);
    ok('edge rows: its back edge is a row under its verb, its RDF property the one the RDF writes, its reverse the property',
        rowAt('AssetStructure', 'edges.for.Asset')?.omcPredicate === 'omc:forAsset' && rowAt('AssetStructure', 'edges.for.Asset').inverse.path === 'AssetStructure');
    ok('edge rows: the inverse map pairs each predicate with its reverse\'s', edgeDoc.inverses.for === 'AssetStructure' && edgeDoc.inverses.AssetStructure === 'for');
}

// ---- the model documents, read and laid over a seed ----

{
    const both = readRelationship('*for→ \\[…\\]*<br>*←has*');
    const after = readRelationship('usedAt→\\[…\\]<br>uses←');
    ok('docs reader: a relationship\'s verbs, its […], and a reverse written either side of its arrow',
        both.forward.verb === 'for' && both.forward.many && both.reverse.verb === 'has' && after.reverse.verb === 'uses' && !after.reverse.many);
    const member = readAttribute('*Member*\\[…\\]→<br>←memberOf');
    ok('docs reader: an attribute\'s name, its arrow, its […] and its back edge', member.name === 'Member' && member.relationship && member.many && member.back[0] === 'memberOf');
    const caption = readCaption('Attributes for Narrative Prop (subclass of Narrative Object); member of Portrayable');
    ok('docs reader: a caption\'s class and parent', caption.subject.name === 'Narrative Prop' && caption.parent === 'Narrative Object');
    const documents = {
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
    const docsRead = readDocs(documents);
    ok('docs reader: a wrapped caption is one, and a blank Domain is the row above\'s',
        docsRead.tables.length === 3 && docsRead.tables[0].parent === 'Asset Structure' && docsRead.tables[2].rows[1][0] === '');
    const { raw: laid, changes } = applyDocs(raw, docsRead);
    const laidModel = openModel(laid);
    ok('docs over the seed: a Part is a subset naming its document, and the classes it gives join it',
        laid.version.subsets.Part3?.docs.path === 'ML_Ontology_Pt3_Assets_v3.0.md' && laid.classes['mlv:c-000034'].inSubset.includes('Part3'));
    ok('docs over the seed: a row the documents give a class is taken off its Subclasses, which inherit it',
        laid.classes['mlv:c-000481'].properties.some((row) => laidModel.label(row.property) === 'Codec')
        && !laid.classes['mlv:c-00003D'].properties.some((row) => laidModel.label(row.property) === 'Codec'));
    const intrinsic = laid.edges.find((edge) => edge.domain === 'mlv:c-000034' && edge.forward.path?.[0] === 'mlv:c-000035');
    ok('docs over the seed: an attribute\'s back edge becomes the intrinsic edge\'s reverse verb, named in camelCase', laidModel.label(intrinsic.reverse.verb) === 'describes');
    const narrowed = laid.edges.find((edge) => edge.narrow?.domain === 'local:audio');
    ok('docs over the seed: a relationship is a new edge, its end narrowed to the Subclass of a Property class it holds, its […] and note kept',
        Boolean(narrowed) && laidModel.label(narrowed.forward.verb) === 'has' && Boolean(narrowed.forward.cardinality) && narrowed.docs?.note === 'A note.');
    ok('docs over the seed: a blank Domain takes the row above\'s, and the verbs the documents pair are paired',
        laid.edges.some((edge) => edge.domain === 'mlv:c-000034' && edge.range === 'mlv:c-000034' && laidModel.label(edge.forward.verb) === 'refinedBy')
        && laid.verbs[laid.edges.find((edge) => laidModel.label(edge.forward.verb ?? '') === 'refinedBy')?.forward.verb]?.pair !== undefined);
    ok('docs over the seed: what changed is listed', changes.some((one) => one.kind === 'row' && /taken off/.test(one.message)));
    const laidErrors = checkModel(laidModel).filter((f) => f.severity === 'error');
    ok('docs over the seed: the result passes the model check', !laidErrors.length, laidErrors.map((f) => `${f.where}: ${f.message}`).join('; '));
}

// ---- each serialization's view of an edge and of a verb ----

{
    const viewOf = ((name, kind, key) => SERIALIZATIONS.find((one) => one.name === name).view(model, kind, key));
    const jsonEdge = viewOf('json', 'edge', 'mlv:e-000001');
    const stored = JSON.parse(jsonEdge.snippet.text);
    ok('JSON view of an edge: the rows OMC-JSON stores it in, each direction where it is kept',
        stored.some((row) => row.on === 'Asset' && row.path === 'AssetStructure') && stored.some((row) => row.on === 'AssetStructure' && row.path === 'edges.for.Asset')
        && jsonEdge.facts.map((fact) => fact.value).join() === 'AssetStructure,edges.for');
    const rdfEdge = viewOf('rdf', 'edge', 'mlv:e-000001');
    ok('RDF view of an edge: its directions\' names, and their declarations picked by the record they are about',
        rdfEdge.facts.map((fact) => fact.value).join() === 'omc:hasAssetStructure,omc:forAsset'
        && rdfEdge.snippet.text.includes('omc:forAsset\n') && rdfEdge.snippet.text.includes('omc:hasAssetStructure\n'));
    const docsEdge = viewOf('docs', 'edge', 'mlv:e-000001');
    ok('docs view of an edge: its attribute row with the back edge, and its relationships row',
        docsEdge.facts[0].value.endsWith('→<br>←for') && /\| for→/.test(docsEdge.snippet.text));
    ok('views of a verb: its JSON key and the rows using it, its RDF super-property, and its relationships rows',
        viewOf('json', 'verb', 'local:for').facts[0].value === 'for'
        && viewOf('rdf', 'verb', 'local:for').snippet.text.includes('omc:for\n')
        && viewOf('docs', 'verb', 'local:for').facts[1].value === '1');
}

{
    const facts = model.edgeFacts();
    const [edge] = raw.edges;
    ok('the edge facts are each edge reach at both ends, and the reverse each verb gives', Object.keys(facts.reach).length === raw.edges.length
    && facts.reach[edge.id].domain.join() === model.edgeReach(edge, 'domain').join()
    && facts.reach[edge.id].range.join() === model.edgeReach(edge, 'range').join()
    && Object.keys(facts.reverseByVerb).length === Object.keys(raw.verbs).length);
    const withDefaultVerb = ((verb) => checkModel(openModel(changed(raw, (m) => Object.assign(m.version, { defaultVerb: verb }))))
        .filter((f) => f.message.includes('default verb')));
    ok('a default verb that is not one of the Version verbs is an error', withDefaultVerb('local:nothing').some((f) => f.severity === 'error'));
    ok('a default verb among its verbs passes', !withDefaultVerb('local:for').length);
}

console.log(`model: ${checked} checks pass`);
