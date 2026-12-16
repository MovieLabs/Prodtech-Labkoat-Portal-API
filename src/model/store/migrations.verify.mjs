/**
 * Each format migration of a Version's records: what it changes, what it refuses, and that a second
 * run changes nothing (ADR-0006, types 1, 2 and 7). `tools/model/version-migrate.mjs` runs them.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
    MIGRATIONS, draftToLocal, dropClosed, dropMixins, rowsHoldTypes, typeAlwaysRequired, verbsCamelCase,
} from './migrations.js';
import { record } from './records.js';

const restamp = ((one) => ({ ...one, modified: 'now' }));
const keep = ((one) => one);
const at = ((kind, key, body) => record('v', kind, key, body));
const row = ((property, more = {}) => ({ property, required: false, ...more }));
const bodyOf = ((done, kind, key) => done.records.find((one) => one.kind === kind && one.key === key)?.body);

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

test('the entity map setting goes from each property, and an empty json block with it', () => {
    const marked = [
        at('property', 'local:includes', { json: { entityMap: true } }),
        at('property', 'local:named', { json: { name: 'kept', entityMap: true } }),
        at('property', 'local:plain', { note: 'left' }),
    ];
    const done = MIGRATIONS['drop-entity-map'].run(marked, { restamp: keep });
    assert.deepStrictEqual([bodyOf(done, 'property', 'local:includes'), bodyOf(done, 'property', 'local:named'), done.records[2] === marked[2], done.changed.map((one) => one.key)],
        [{}, { json: { name: 'kept' } }, true, ['local:includes', 'local:named']]);
});

const LAID_OUT = [at('version', 'v', { json: { schemaVersion: 's', layout: { classes: { Asset: '#/$defs/Asset/properties/Asset' } } } })];

test('the JSON layout goes from the Version, its other JSON settings kept', () => {
    assert.deepStrictEqual(bodyOf(MIGRATIONS['drop-layout'].run(LAID_OUT, { restamp }), 'version', 'v'), { json: { schemaVersion: 's' } });
});

/** [what is refused, the run, why] */
const REFUSED = [
    ['a Version with a Mixin, not stripped of it', () => dropMixins([at('class', 'local:assetVersion', { mixin: true, mixins: [], properties: [] })], keep), /local:assetVersion/],
    ['a row whose property has no record, naming it', () => rowsHoldTypes([at('class', 'a', { properties: [row('r')] })], keep), /a\.r/],
];
for (const [name, run, why] of REFUSED) test(`a migration refuses ${name}`, () => assert.throws(run, why));

/** [migration, records it changes] */
const AGAIN = [
    ['drop-mixins', MIXINS], ['drop-closed', CLOSED], ['type-always-required', TYPE_FIELDS], ['rows-hold-types', PROPERTY_TYPES],
    ['draft-to-local', DRAFTS], ['verbs-camel-case', VERB_TERMS], ['drop-layout', LAID_OUT],
];
const runOf = ((name, records) => MIGRATIONS[name].run(records, { restamp }));
for (const [name, records] of AGAIN) test(`${name}, run again, changes nothing`, () => assert.deepStrictEqual(runOf(name, runOf(name, records).records).changed, []));
