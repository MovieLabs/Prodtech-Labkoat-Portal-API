/**
 * Each format migration of a Version's records: what it changes, what it refuses, and that a second
 * run changes nothing (ADR-0006, types 1, 2 and 7). `tools/model/version-migrate.mjs` runs them.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
    MIGRATIONS, bagsToRoot, draftToLocal, dropClosed, dropMixins, edgesToModel, rowsHoldTypes, typeAlwaysRequired, verbsCamelCase,
} from './migrations.js';
import { record } from './records.js';

const restamp = ((one) => ({ ...one, modified: 'now' }));
const keep = ((one) => one);
const at = ((kind, key, body) => record('v', kind, key, body));
const row = ((property, more = {}) => ({ property, required: false, ...more }));
const bodyOf = ((done, kind, key) => done.records.find((one) => one.kind === kind && one.key === key)?.body);

const verbEnd = ((verb, rdfName) => ({
    placement: 'edges', verb, rdfName, json: true, rdf: true,
}));
const OLD_EDGES = [at('version', 'x', {}), at('edge', 'mlv:e-000005', {
    domain: 'mlv:c-000035', range: 'mlv:c-000034', forward: verbEnd('for', 'forAsset'), reverse: { placement: 'property', path: ['mlv:c-000035'], json: true, rdf: false }, status: 'draft',
})];
const edges = edgesToModel(OLD_EDGES, keep);

test('an edge is turned so its intrinsic direction is forward, its verb a local term and a verb record, its status gone', () => {
    assert.deepStrictEqual(edges.records.slice(1).map(({ kind, key, body }) => [kind, key, body]), [
        ['edge', 'mlv:e-000005', {
            domain: 'mlv:c-000034',
            range: 'mlv:c-000035',
            forward: { path: ['mlv:c-000035'] },
            reverse: { verb: 'local:for', cardinality: { minItems: 0, maxItems: null } },
            rdf: { reverse: { name: 'forAsset' } },
        }],
        ['verb', 'local:for', {}],
        ['term', 'local:for', { label: 'for', definition: '' }],
    ]);
});

test('a direction once left out of RDF is reported, now in both', () => assert.match(edges.unmatched.join('\n'), /left out of RDF, and is now in both/));

const VERB_TERMS = [
    at('verb', 'local:featuresIn', {}), at('term', 'local:featuresIn', { label: 'Features In', definition: '' }), at('term', 'local:other', { label: 'Some Thing', definition: '' })];

test('a verb is named in camelCase, any other term left as it is', () => {
    const named = verbsCamelCase(VERB_TERMS, keep);
    assert.deepStrictEqual([named.records.slice(1).map((one) => one.body.label), named.changed.length], [['featuresIn', 'Some Thing'], 1]);
});

const MIXINS = [at('version', 'x', {}), at('class', 'mlv:c-000034', {
    abstract: false, is_a: null, mixins: [], properties: [],
})];

test('an empty Mixins list is dropped from a class, and only the class restamped', () => {
    const dropped = dropMixins(MIXINS, restamp);
    assert.deepStrictEqual(
        [dropped.records[1].body, dropped.records[1].modified, dropped.records[0] === MIXINS[0], dropped.changed.length],
        [{ abstract: false, is_a: null, properties: [] }, 'now', true, 1],
    );
});

const CLOSED = [
    at('version', 'x', {}),
    at('class', 'mlv:c-000034', {
        abstract: false, is_a: null, closed: true, properties: [],
    }),
    at('class', 'mlv:c-000035', { abstract: false, is_a: null, properties: [] }),
];

test('the closed flag is taken off a class that has it, and only that class restamped', () => {
    const dropped = dropClosed(CLOSED, restamp);
    assert.deepStrictEqual(
        [dropped.records[1].body, dropped.records[1].modified, dropped.records[2] === CLOSED[2], dropped.changed.length],
        [{ abstract: false, is_a: null, properties: [] }, 'now', true, 1],
    );
});

const typed = ((key, body) => at('class', key, { is_a: null, properties: [], ...body }));
const TYPE_FIELDS = [
    typed('a', { json: { typeField: { required: false, shortSegments: false } } }), typed('b', { abstract: true, json: { typeField: { required: true } } }), typed('c', {})];

test('required comes off each Type field, the rest of it kept', () => {
    const moved = typeAlwaysRequired(TYPE_FIELDS, restamp);
    assert.deepStrictEqual([moved.records[0].body.json.typeField, moved.records[1].body.json.typeField, moved.records[2] === TYPE_FIELDS[2]], [{ shortSegments: false }, {}, true]);
});

const PROPERTY_TYPES = [
    at('version', 'x', {}),
    at('class', 'a', { is_a: null, properties: [row('p', { note: 'n' })] }),
    at('class', 'b', { is_a: null, properties: [row('p', { required: true })] }),
    at('property', 'p', { types: ['string'], vocabulary: 'v', inSubset: ['S'] }),
    at('property', 'q', { types: ['integer'] }),
];
const held = rowsHoldTypes(PROPERTY_TYPES, restamp);

test('each row takes its property\'s types and vocabulary, after its property and before the rest', () => {
    assert.deepStrictEqual(['a', 'b'].map((key) => Object.entries(bodyOf(held, 'class', key).properties[0])), [
        Object.entries({
            property: 'p', types: ['string'], vocabulary: 'v', required: false, note: 'n',
        }),
        Object.entries({
            property: 'p', types: ['string'], vocabulary: 'v', required: true,
        }),
    ]);
});

test('a property record keeps what is said of the term, and one left saying nothing goes', () => {
    assert.deepStrictEqual([bodyOf(held, 'property', 'p'), bodyOf(held, 'property', 'q')], [{ inSubset: ['S'] }, undefined]);
});

const BAGS = [
    at('class', 'root', { is_a: null, properties: [], json: { typeField: {} } }),
    at('class', 'one', { is_a: 'root', properties: [row('p'), row('q'), row('r')] }),
    at('class', 'two', { is_a: 'root', properties: [row('p'), row('q', { required: true })] }),
];
const SEEDED = { classes: { root: { json: { inPropertiesObject: ['p', 'q', 'r'] } } } };
const bagged = bagsToRoot(BAGS, SEEDED, restamp);
const rowsOf = ((key) => bodyOf(bagged, 'class', key).properties.map((one) => one.property));

test('a key the same on every first-level Subclass goes onto the root once, written in its properties object', () => {
    assert.deepStrictEqual([rowsOf('root'), bodyOf(bagged, 'class', 'root').json.inPropertiesObject, rowsOf('one'), rowsOf('two')], [['p'], ['p'], ['q', 'r'], ['q']]);
});

test('a key that differs, or is missing from one, is left and listed', () => {
    assert.equal(bagged.unmatched.length, 2);
    bagged.unmatched.forEach((one) => assert.match(one, /not the same on every first-level Subclass/));
});

const DRAFTS = [
    at('term', 'draft:frameRate', { label: 'Frame Rate', definition: '', status: 'draft' }),
    at('class', 'draft:frameRate', { is_a: null, properties: [row('draft:playbackFPS')], json: { inPropertiesObject: ['draft:playbackFPS'] } }),
    at('property', 'mlv:c-000001', { types: ['class:draft:frameRate', 'datatype:draft:rate', 'string'], note: 'draft: not an id' }),
    at('version', 'v', { entity: 'mlv:c-000552' }),
];
const local = draftToLocal(DRAFTS, restamp);
const found = ((kind, key) => local.records.find((one) => one.kind === kind && one.key === key));

test('a draft: id becomes local: as a key, a value, a type and a key in a body, its record id with it', () => {
    assert.deepStrictEqual([found('class', 'local:frameRate')?._id, found('class', 'local:frameRate')?.body, found('property', 'mlv:c-000001').body.types], [
        'v|class|local:frameRate',
        { is_a: null, properties: [row('local:playbackFPS')], json: { inPropertiesObject: ['local:playbackFPS'] } },
        ['class:local:frameRate', 'datatype:local:rate', 'string'],
    ]);
});

test('text that only starts like an id is left, and a local term loses its status', () => {
    assert.deepStrictEqual([found('property', 'mlv:c-000001').body.note, found('term', 'local:frameRate')?.body], ['draft: not an id', { label: 'Frame Rate', definition: '' }]);
});

test('a record with nothing to change is left as it was', () => assert.deepStrictEqual([found('version', 'v') === DRAFTS[3], local.changed.length], [true, 3]));

// A Collection holding an entity map class with a row for each of the two Entities a document holds,
// a Kit holding one with Asset alone, and the path edges along both.
const listed = { minItems: 0, maxItems: null };
const entityRow = ((id) => row(id, { types: [`class:${id}`], cardinality: listed }));
const MAP_CLASSES = [
    at('version', 'v', { entity: 'root', json: { schemaVersion: 'x:', layout: { entityMap: '#/$defs/map', classes: { EntityMap: '#/$defs/map', Other: '#/$defs/other' } } } }),
    at('class', 'root', { abstract: true, is_a: null, properties: [] }),
    at('class', 'asset', { abstract: false, is_a: 'root', properties: [] }),
    at('class', 'collection', { abstract: false, is_a: 'root', properties: [row('local:includes', { types: ['class:local:entityMap'] })] }),
    at('class', 'kit', { abstract: false, is_a: 'root', properties: [row('local:parts', { types: ['class:local:parts'] })] }),
    at('class', 'local:entityMap', { abstract: false, is_a: null, properties: [entityRow('asset'), entityRow('collection'), entityRow('kit')] }),
    at('class', 'local:parts', { abstract: false, is_a: null, properties: [entityRow('asset')] }),
    at('edge', 'mlv:e-1', { domain: 'collection', range: 'asset', forward: { path: ['local:includes', 'asset'] }, reverse: null }),
    at('edge', 'mlv:e-2', { domain: 'kit', range: 'asset', forward: { path: ['local:parts', 'asset'] }, reverse: null }),
    at('edge', 'local:e7', { domain: 'asset', range: 'kit', forward: { verb: 'for' }, reverse: null }),
    at('term', 'local:entityMap', { label: 'Entity Map', definition: '' }),
    at('term', 'local:parts', { label: 'Parts', definition: '' }),
];
const mapsDone = MIGRATIONS['entity-map-rows'].run(MAP_CLASSES, { restamp: keep });
const keysOf = ((kind) => mapsDone.records.filter((one) => one.kind === kind).map((one) => one.key));

const ENTITY_MAP_ROWS = [
    ['a row holding the map of every Entity holds the root Entity, as a list', () => bodyOf(mapsDone, 'class', 'collection').properties[0], row('local:includes', { types: ['class:root'], cardinality: listed })],
    ['a row holding a narrower map holds its Entities', () => bodyOf(mapsDone, 'class', 'kit').properties[0].types, ['class:asset']],
    ['each property is marked an entity map', () => [bodyOf(mapsDone, 'property', 'local:includes'), bodyOf(mapsDone, 'property', 'local:parts')], [{ json: { entityMap: true } }, { json: { entityMap: true } }]],
    ['the map classes and their terms go, a term something else names stays', () => [keysOf('class').sort(), keysOf('term')], [['asset', 'collection', 'kit', 'root'], ['local:parts']]],
    ['the edges along a map go, one per Entity a row holds takes their place, numbered past the last', () => mapsDone.records.filter((one) => one.kind === 'edge').map((one) => [one.key, one.body.range, one.body.forward]),
        [['local:e7', 'kit', { verb: 'for' }], ['local:e8', 'root', { path: ['local:includes'] }], ['local:e9', 'asset', { path: ['local:parts'] }]]],
    ['the layout loses its entry for the map class, keeping the rest', () => bodyOf(mapsDone, 'version', 'v').json.layout.classes, { Other: '#/$defs/other' }],
];
for (const [name, got, wanted] of ENTITY_MAP_ROWS) test(name, () => assert.deepStrictEqual(got(), wanted));

/** MAP_CLASSES with the Kit's row holding its map beside a string. */
const mixedMap = (() => MAP_CLASSES.map((one) => {
    if (one.key !== 'kit') return one;
    return at('class', 'kit', { ...one.body, properties: [row('local:parts', { types: ['class:local:parts', 'string'] })] });
}));

/** [what is refused, the run, why] */
const REFUSED = [
    ['a Version with a Mixin, not stripped of it', () => dropMixins([at('class', 'local:assetVersion', { mixin: true, mixins: [], properties: [] })], keep), /local:assetVersion/],
    ['a row whose property has no record, naming it', () => rowsHoldTypes([at('class', 'a', { properties: [row('r')] })], keep), /a\.r/],
    ['edges in the current format already', () => edgesToModel(edges.records, keep), /in the current format already/],
    ['a row holding an entity map beside another type, naming it', () => MIGRATIONS['entity-map-rows'].run(mixedMap(), { restamp: keep }), /kit\.local:parts/],
];
for (const [name, run, why] of REFUSED) test(`a migration refuses ${name}`, () => assert.throws(run, why));

/** [migration, records it changes] */
const AGAIN = [
    ['drop-mixins', MIXINS], ['drop-closed', CLOSED], ['type-always-required', TYPE_FIELDS], ['rows-hold-types', PROPERTY_TYPES],
    ['bags-to-root', BAGS], ['draft-to-local', DRAFTS], ['verbs-camel-case', VERB_TERMS], ['entity-map-rows', MAP_CLASSES],
];
const runOf = ((name, records) => MIGRATIONS[name].run(records, { seeded: SEEDED, restamp }));
for (const [name, records] of AGAIN) test(`${name}, run again, changes nothing`, () => assert.deepStrictEqual(runOf(name, runOf(name, records).records).changed, []));
