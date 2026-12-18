/**
 * A build of a Version: where each output is written, when a publication is refused, what a build
 * makes, and the edge rows it writes (ADR-0006, types 1, 2 and 6).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { collecting, narrating, slice } from '../fixtures/slice.mjs';
import { openModel } from '../openModel.js';
import { openDocs } from '../serializations/docs/openDocs.js';
import { toRecords } from '../store/records.js';

import { makeBuild, plannedOutputs, publicationRefusals } from './build.js';
import { genEdgeRows } from './edgeRows.js';

const ASSET = 'mlv:c-000034';
const raw = slice();
const model = openModel(raw);
const version = { ...raw.version, frozen: false };
const paths = ((kind, at = version) => Object.fromEntries(plannedOutputs(at, kind).map((one) => [one.id, one.path])));
const build = ((kind, more = {}) => makeBuild({
    version, records: toRecords(raw), raw, findings: [{ severity: 'error', layer: 'model', where: 'class x', message: 'broken' }], kind, ...more,
}));
const made = build('test');
const named = ((suffix) => made.files.find((file) => file.name.endsWith(suffix)));
const tables = JSON.parse(named('docs/tables.json').body);

const PLANNED = [
    ['a test writes under its Version, never where consumers read', () => [paths('test').jsonSchema, 'publishedSchema' in paths('test'), 'edgeSource' in paths('test')],
        [`build/${version.id}/json/OMC-JSON-${version.id}.schema.json`, false, false]],
    ['a publication writes where consumers read', () => paths('publication').edgeSource, 'build/source/omc-edges.json'],
    ['a Version moves an output, or leaves it out, in its own settings', () => {
        const moved = paths('test', { ...version, build: { paths: { jsonSchema: 'out/{version}.json', report: null } } });
        return [moved.jsonSchema, 'report' in moved];
    }, [`out/${version.id}.json`, false]],
    ['publication waits for a frozen Version with no errors and nothing unpublished',
        () => [publicationRefusals(version, [{ severity: 'error' }, { severity: 'release' }]).length, publicationRefusals({ frozen: true }, [{ severity: 'warning' }])], [3, []]],
];
for (const [name, got, wanted] of PLANNED) test(name, () => assert.deepStrictEqual(got(), wanted));

const MADE = [
    ['a test makes every output, a folder output as its files', () => ['/version.json', '/classes.jsonl', '.schema.json', 'omc-ontology.ttl', 'omc-edges.json'].filter((suffix) => !named(suffix)), []],
    ['the docs tables hold each class\'s two Tables, as the Doc Editor is served them, and each term\'s name',
        () => [tables.tables[ASSET].properties, tables.tables[ASSET].edges, tables.terms[ASSET].label, typeof tables.terms[ASSET].definition],
        [openDocs(model).tableFor('properties', ASSET), openDocs(model).tableFor('edges', ASSET), 'Asset', 'string']],
    ['only the outputs asked for', () => build('test', { only: ['jsonSchema'] }).files.map((file) => file.name), [`build/${version.id}/json/OMC-JSON-${version.id}.schema.json`]],
    ['a refused publication makes nothing', () => build('publication').files, []],
];

test('a test\'s report says why it would not publish', () => assert.match(named('REPORT.md').body, /## Why it would not publish[\s\S]*class x: broken/));
for (const [name, got, wanted] of MADE) test(name, () => assert.deepStrictEqual(got(), wanted));

const { document: edgeRows, problems } = genEdgeRows(model);
const rowAt = ((domain, path) => edgeRows.rows.find((one) => one.domain === domain && one.path === path));

const EDGE_ROWS = [
    ['the slice\'s edges are written with no problem', () => problems, []],
    ['an intrinsic edge is a row at its property, named by its key, its reverse where the verb stores it', () => {
        const row = rowAt('Asset', 'AssetStructure');
        return [row?.predicate, row?.inverse.path, row?.maxItems];
    }, ['AssetStructure', 'edges.for.Asset', 1]],
    ['its back edge is a row under its verb, its RDF property the one the RDF writes, its reverse the property, any number', () => {
        const row = rowAt('AssetStructure', 'edges.for.Asset');
        return [row?.omcPredicate, row?.inverse.path, row?.maxItems];
    }, ['omc:forAsset', 'AssetStructure', undefined]],
    ['a verb\'s direction given a cardinality reaches at most its max', () => {
        const limited = slice();
        const edge = limited.edges.find((one) => one.id === 'edge:11');
        edge.reverse = { ...openModel(limited).reverseOf(edge), cardinality: { minItems: 0, maxItems: 1 } };
        return genEdgeRows(openModel(limited)).document.rows.find((one) => one.domain === 'AssetStructure' && one.path === 'edges.for.Asset')?.maxItems;
    }, 1],
    ['a verb\'s direction with no cardinality reaches any number', () => {
        const open = slice();
        const edge = open.edges.find((one) => one.id === 'edge:11');
        edge.reverse = { verb: edge.reverse.verb };
        return genEdgeRows(openModel(open)).document.rows.find((one) => one.domain === 'AssetStructure' && one.path === 'edges.for.Asset')?.maxItems;
    }, undefined],
    ['the inverse map pairs each predicate with its reverse\'s', () => [edgeRows.inverses.for, edgeRows.inverses.AssetStructure], ['AssetStructure', 'for']],
];
for (const [name, got, wanted] of EDGE_ROWS) test(name, () => assert.deepStrictEqual(got(), wanted));

const mapped = genEdgeRows(openModel(collecting()));
const mappedAt = ((domain, path) => mapped.document.rows.find((one) => one.domain === domain && one.path === path));
const narrated = genEdgeRows(openModel(narrating()));
const narratedAt = ((domain, path) => narrated.document.rows.find((one) => one.domain === domain && one.path === path));
const CONCRETE_CLASS_ROWS = [
    ['a map reaching every Entity is written with no problem, not as a spread', () => [mapped.problems, Object.keys(mapped.document.spread).includes('includes')], [[], false]],
    ['it is a row per entityType, at its key under the property, named by it', () => ['Asset', 'AssetStructure', 'Collection', 'Kit'].map((type) => mappedAt('Collection', `includes.${type}`)?.predicate),
        ['Asset', 'AssetStructure', 'Collection', 'Kit']],
    ['an array over named classes is one row at the property', () => mapped.document.rows.filter((one) => one.domain === 'Kit').map((one) => [one.path, one.predicate]), [['Includes', 'Includes']]],
    ['a path from an abstract Entity is a row on each class beneath it', () => [narrated.problems, ['Scene', 'Prop'].map((domain) => narratedAt(domain, 'Source')?.allowed)],
        [[], [['Asset'], ['Asset']]]],
    ['a path from an abstract Entity that a class beneath it does not have is a problem there, not a row', () => {
        const m = narrating();
        m.edges.push({ id: 'edge:5', domain: 'local:narrative', range: 'local:narrative', forward: { path: ['local:lead'] }, reverse: null });
        const rows = genEdgeRows(openModel(m));
        return [rows.problems, rows.document.rows.filter((one) => one.path === 'Lead').map((one) => one.domain)];
    }, [['edge:5: Prop is beneath Narrative but has no Lead, so cannot store it'], ['Scene']]],
    ['a verb from any Entity to any Entity is one spread group each way', () => ['informs', 'informedBy'].map((verb) => [
        narrated.document.spread[verb]?.inverse, narrated.document.spread[verb]?.connects.length, narrated.document.spread[verb]?.connects[0].range.length]),
    [['informedBy', 1, 6], ['informs', 1, 6]]],
];
for (const [name, got, wanted] of CONCRETE_CLASS_ROWS) test(name, () => assert.deepStrictEqual(got(), wanted));
