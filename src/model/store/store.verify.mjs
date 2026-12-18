/**
 * The meta-model's records and record store, on the slice of the v3.0 Version: model.json and
 * snapshots made from records, then the store over in-memory collections, the slice's terms standing
 * in for the vocabulary (ADR-0006, types 3 and 7). Each scenario starts from a fresh store holding
 * the slice. A write from a stale copy is checked against a real Mongo, in
 * `vocabulary/conflict.db-check.mjs`.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkModel } from '../check.js';
import { slice, sliceVocabulary, vocabTermsOf } from '../fixtures/slice.mjs';
import { openModel } from '../openModel.js';
import { SERIALIZATIONS } from '../serializations/index.js';
import { genJsonSchema } from '../serializations/json/index.js';
import { isLocal, vocabTermOf } from '../terms.js';

import {
    canonical, diffRecords, fromRecords, fromSnapshot, record, reidentify, toRecords, toSnapshot,
} from './records.js';
import { BASE_FOLDER, modelStore } from './store.js';
import { vocabulariesIn } from './viewVocabularies.js';

const ASSET = 'mlv:c-000034';
const STRUCTURE = 'mlv:c-000035';
const GEOMETRY = 'mlv:c-0003f0';
const DATATYPE = 'local:levelOfDetailRange';
const raw = slice();
const records = toRecords(raw);
const files = toSnapshot(records);
const version = raw.version.id;
const rowsIn = ((m) => Object.values(m.classes).flatMap((one) => one.properties));
/** Assert that a store call is refused as invalid, for the reason `why`. */
const refused = ((promise, why, label) => assert.rejects(promise, { name: 'ValidationError', message: why }, label));

// ---- records, model.json and snapshots ----

const scheme = { id: 'mlv:c-0009b0', scheme: true, schemeId: 'S' };
const RECORDS = [
    ['model.json assembled from the records is the slice, every term found', () => {
        const { raw: back, missing } = fromRecords(records, sliceVocabulary());
        return [missing, ['version', 'terms', 'classes', 'properties', 'vocabularies', 'edges'].filter((section) => canonical(back[section]) !== canonical(raw[section]))];
    }, [[], []]],
    ['only local terms are records', () => records.filter((one) => one.kind === 'term' && !isLocal(one.key)), []],
    ['a snapshot holds one record per line, in id order', () => files['classes.jsonl'].trim().split('\n').map((line) => JSON.parse(line).key), Object.keys(raw.classes).sort()],
    ['a snapshot reads back as the same records', () => [fromSnapshot(files).length, diffRecords(records, fromSnapshot(files))], [records.length, []]],
    ['a view\'s vocabulary takes the terms under it, each broader only by a term inside it, each once', () => vocabulariesIn({
        view: { _id: 'v' },
        terms: new Map(),
        placements: [
            { termId: 'mlv:c-0009b1', path: [{ id: 'mlv:c-0009bf' }, scheme] },
            { termId: 'mlv:c-0009b2', path: [{ id: 'mlv:c-0009bf' }, scheme, { id: 'mlv:c-0009b1' }] },
            { termId: 'mlv:c-0009b1', path: [{ id: 'mlv:c-0009be' }, scheme] },
        ],
    }), { 'mlv:c-0009b0': [{ term: 'mlv:c-0009b1', broader: null }, { term: 'mlv:c-0009b2', broader: 'mlv:c-0009b1' }] }],
];
for (const [name, got, wanted] of RECORDS) test(name, () => assert.deepStrictEqual(got(), wanted));

test('the model check runs with any one record deleted, as a save may leave a reference dangling', () => {
    const vocabulary = sliceVocabulary();
    const others = records.filter((one) => one.kind !== 'version');
    assert.ok(others.length, 'the slice has records');
    assert.deepStrictEqual(others.flatMap((gone) => {
        try {
            checkModel(openModel(fromRecords(records.filter((one) => one !== gone), vocabulary).raw));
            return [];
        } catch (err) {
            return [`without ${gone.kind} ${gone.key}: ${err.message}`];
        }
    }), []);
});

// ---- the store ----

/** The part of Mongo's collection interface the store uses, matching on top-level fields. */
function memoryCollection() {
    const docs = new Map();
    const all = ((filter) => [...docs.values()].filter((doc) => Object.entries(filter).every(([key, value]) => doc[key] === value)).map((doc) => structuredClone(doc)));
    const insert = ((doc) => {
        if (docs.has(doc._id)) throw Object.assign(new Error('duplicate key'), { code: 11000 });
        docs.set(doc._id, structuredClone(doc));
    });
    return {
        docs,
        find: ((filter) => ({ toArray: async () => all(filter) })),
        findOne: (async (filter) => all(filter)[0] ?? null),
        insertOne: (async (doc) => insert(doc)),
        insertMany: (async (list) => list.forEach(insert)),
        replaceOne: (async (filter, doc) => {
            const hit = all(filter)[0];
            if (hit) docs.set(hit._id, structuredClone(doc));
            return { matchedCount: hit ? 1 : 0 };
        }),
        deleteOne: (async (filter) => {
            const hit = all(filter)[0];
            if (hit) docs.delete(hit._id);
            return { deletedCount: hit ? 1 : 0 };
        }),
        deleteMany: (async (filter) => {
            const hits = all(filter);
            hits.forEach((doc) => docs.delete(doc._id));
            return { deletedCount: hits.length };
        }),
    };
}

// A view holding Geometry Type, as the vocabulary arranges it, and a vocabulary the slice has none of.
const VIEW = 'omc-cv';
const VIEW_HOLDS = {
    [GEOMETRY]: [{ term: 'mlv:c-0009a1', broader: null }, { term: 'mlv:c-0009a2', broader: 'mlv:c-0009a1' }],
    'mlv:c-0009a0': [{ term: 'mlv:c-0009a3', broader: null }],
};

/**
 * A store over empty in-memory collections, the slice loaded into it by `tester`.
 *
 * @returns {Promise<{store: object, vocab: Map, bases: object, loaded: object}>} The store, the
 *   vocabulary it reads terms from, its bases collection, and what the load answered
 */
const fresh = (async () => {
    const vocab = sliceVocabulary();
    ['mlv:c-0009a0', 'mlv:c-0009a1', 'mlv:c-0009a2', 'mlv:c-0009a3'].forEach((id, at) => vocab.set(id, vocabTermOf(id, { label: `View Term ${at}`, definition: '', status: 'published' })));
    const collection = memoryCollection();
    const bases = memoryCollection();
    const store = modelStore({
        records: () => collection,
        bases: () => bases,
        vocabTerms: vocabTermsOf(vocab),
        dictionaryTerms: (async (keys) => new Map([...vocab].filter(([, term]) => (term.dictionary ?? []).some((key) => keys.includes(key))))),
        viewVocabularies: (async (viewId) => {
            if (viewId !== VIEW) throw new Error(`No such view: ${viewId}`);
            return structuredClone(VIEW_HOLDS);
        }),
    });
    return {
        store, vocab, bases, loaded: await store.loadSnapshot(files, {}, 'tester'),
    };
});
/** A fresh store, and a fork of the slice in it. */
const withFork = (async (id = 'v3.1') => {
    const opened = await fresh();
    return { ...opened, fork: await opened.store.createVersion({ id, label: id, forkedFrom: version }, 'a') };
});
/** Asset's class record with a note on its first row. */
const noted = ((body) => ({ ...body, properties: body.properties.map((row, at) => (at ? row : { ...row, note: 'checked' })) }));

test('a snapshot loads as a Version, listed, its model.json the slice and its snapshot the records, stamped by who loaded them', async () => {
    const { store, loaded } = await fresh();
    assert.deepStrictEqual([loaded.version, loaded.records, loaded.findings.filter((one) => one.severity === 'error')], [version, records.length, []], 'it loads, its findings the check\'s');
    await refused(store.loadSnapshot(files, {}, 'tester'), /exists/, 'loading over it is refused unless asked');
    assert.deepStrictEqual((await store.listVersions()).map((one) => one.id), [version], 'it is listed');
    assert.equal(canonical((await store.modelJson(version)).raw.classes), canonical(raw.classes), 'its model.json is the slice');
    const stamped = fromSnapshot(await store.snapshot(version));
    assert.deepStrictEqual([diffRecords(records, stamped), [...new Set(stamped.map((one) => one.modifiedBy))]], [[], ['tester']], 'its snapshot is the records, stamped');
});

test('the store answers with a serialization\'s own names and views and a document\'s Table, and refuses what the Version does not have', async () => {
    const { store } = await fresh();
    const model = openModel((await store.modelJson(version)).raw);
    const serialization = ((name) => SERIALIZATIONS.find((one) => one.name === name));
    assert.deepStrictEqual(await store.serialization(version, 'json'), serialization('json').names(model), 'the names');
    assert.deepStrictEqual(await store.serialization(version, 'rdf', 'class', 'mlv:c-000043'), serialization('rdf').view(model, 'class', 'mlv:c-000043'), 'a view');
    const rowOnly = rowsIn(raw).map((row) => row.property).find((id) => !raw.properties[id]);
    assert.match((await store.serialization(version, 'rdf', 'property', rowOnly)).facts[0].value, /^omc:/, 'a property a row uses, with no record of its own');
    assert.match((await store.table(version, 'properties', ASSET)).caption, /^Attributes for/, 'the Table a document cites');
    await refused(store.serialization(version, 'linkml', 'class', 'mlv:c-000043'), /not a serialization/, 'a serialization that does not exist');
    await refused(store.serialization(version, 'json', 'class', 'mlv:c-0000ZZ'), /No class/, 'a record the Version does not hold');
});

test('a record is replaced only from the copy read, stamped, and reads back as saved; a refused write stores nothing', async () => {
    const { store } = await fresh();
    const asset = await store.getRecord(version, 'class', ASSET);
    await refused(store.saveRecord(version, 'class', ASSET, noted(asset.body), 'a'), /send the modified time you read/, 'a replace without the modified time read');
    await refused(store.saveRecord(version, 'class', ASSET, { ...asset.body, kind: 'gadget' }, 'a', asset.modified), /shape/, 'a body breaking model.json\'s shape');
    assert.deepStrictEqual(await store.getRecord(version, 'class', ASSET), asset, 'the refused writes stored nothing');
    const saved = await store.saveRecord(version, 'class', ASSET, noted(asset.body), 'a', asset.modified);
    assert.deepStrictEqual([saved.record.modifiedBy, saved.record.modified >= asset.modified, saved.introduced, saved.resolved], ['a', true, [], []], 'stamped, introducing nothing');
    assert.deepStrictEqual((await store.getRecord(version, 'class', ASSET)).body, noted(asset.body), 'it reads back as saved');
    await refused(store.saveRecord(version, 'term', ASSET, { label: 'x' }, 'a'), /edited in the vocabulary/, 'a term is not saved as a record');
});

test('deleting a datatype a row uses reports what it broke, and putting it back resolves the same', async () => {
    const { store } = await fresh();
    const using = Object.keys(raw.classes).find((id) => raw.classes[id].properties.some((row) => row.types.includes(`datatype:${DATATYPE}`)));
    const datatype = await store.getRecord(version, 'datatype', DATATYPE);
    const deleted = await store.deleteRecord(version, 'datatype', DATATYPE, datatype.modified);
    assert.ok(deleted.introduced.some((one) => one.severity === 'error' && one.where.includes(using)), JSON.stringify(deleted.introduced));
    assert.deepStrictEqual((await store.saveRecord(version, 'datatype', DATATYPE, datatype.body, 'a')).resolved, deleted.introduced);
});

// ---- Versions ----

test('a fork copies every record of its Version, an edit in it is the one change between them, and a reader takes the Version', async () => {
    const { store, fork } = await withFork();
    assert.deepStrictEqual([fork.copied, fork.version.body.forkedFrom], [records.length - 1, version], 'it copies every record');
    const changes = (async () => (await store.diff(version, 'v3.1')).filter((one) => one.kind !== 'version').map(({ key, change }) => [key, change]));
    assert.deepStrictEqual(await changes(), [], 'a fresh fork differs in its version record only');
    const asset = await store.getRecord('v3.1', 'class', ASSET);
    await store.saveRecord('v3.1', 'class', ASSET, noted(asset.body), 'a', asset.modified);
    assert.deepStrictEqual(await changes(), [[ASSET, 'changed']], 'an edit in it is the one change');
    assert.deepStrictEqual((await store.listVersions()).filter((one) => one.default).map((one) => one.id), [version], 'a reader takes the last Version not a fork');
});

test('an empty Version is made only with its settings, and can then be saved to', async () => {
    const { store } = await fresh();
    await refused(store.createVersion({ id: 'empty', label: 'Empty' }, 'a'), /shape/);
    const {
        id: _id, label: _label, forkedFrom: _forked, frozen: _frozen, ...settings
    } = raw.version;
    const empty = await store.createVersion({ id: 'empty', label: 'Empty', settings }, 'a');
    const datatype = await store.getRecord(version, 'datatype', DATATYPE);
    assert.deepStrictEqual([empty.copied, (await store.saveRecord('empty', 'datatype', DATATYPE, datatype.body, 'a')).record.body], [0, datatype.body]);
});

test('a new edge is keyed by the service, each one past the highest edge number, and one naming its own id is refused', async () => {
    const { store } = await fresh();
    const edge = { domain: ASSET, range: STRUCTURE, forward: { verb: 'local:for' } };
    const made = await store.createEdge(version, edge, 'a');
    assert.deepStrictEqual([made.key, Boolean(made.record), (await store.createEdge(version, edge, 'a')).key], ['edge:12', true, 'edge:13']);
    await refused(store.createEdge(version, { ...edge, id: 'edge:50' }, 'a'), /its key/, 'an edge naming its own id');
});

test('an Entity\'s row to an Entity and the edges recording it are kept in step', async () => {
    const { store } = await fresh();
    const structure = await store.getRecord(version, 'class', STRUCTURE);
    const used = new Set(structure.body.properties.map((row) => row.property));
    const property = Object.keys(raw.terms).find((id) => !used.has(id) && !raw.classes[id] && !raw.verbs[id] && !raw.vocabularies[id]);
    const rows = [...structure.body.properties, { property, types: [`class:${ASSET}`], required: false }];
    const gained = await store.saveRecord(version, 'class', STRUCTURE, { ...structure.body, properties: rows }, 'a', structure.modified);
    const edge = gained.also?.find((one) => one.kind === 'edge');
    assert.deepStrictEqual([edge?.entry.domain, edge?.entry.range, edge?.entry.forward.path, edge?.entry.reverse ?? null], [STRUCTURE, ASSET, [property], null],
        'a row gained brings the edge recording it, with no inverse yet');
    await refused(store.deleteRecord(version, 'edge', edge.key, edge.record.modified), /remove the row/, 'the edge is not deleted on its own');
    await store.saveRecord(version, 'edge', edge.key, { ...edge.record.body, reverse: { verb: 'local:for', cardinality: { minItems: 1, maxItems: 1 } } }, 'a', edge.record.modified);
    const wider = rows.map((row) => (row.property === property ? { ...row, types: [...row.types, `class:${STRUCTURE}`] } : row));
    const widened = await store.saveRecord(version, 'class', STRUCTURE, { ...structure.body, properties: wider }, 'a', gained.record.modified);
    const second = widened.also?.find((one) => one.kind === 'edge' && one.record);
    assert.deepStrictEqual([second?.entry.range, second?.entry.reverse], [STRUCTURE, { verb: 'local:for' }],
        'an Entity the row gains takes the verb its other edges have as their inverse, and not their cardinality');
    const lost = await store.saveRecord(version, 'class', STRUCTURE, structure.body, 'a', widened.record.modified);
    assert.deepStrictEqual([edge.key, second.key].map((key) => lost.also?.some((one) => one.key === key && one.entry === null)), [true, true], 'removing the row removes the edges');
    assert.equal(await store.getRecord(version, 'edge', edge.key), null);
});

test('a link two Subclasses of a held Property class both make is one edge, which goes only when neither makes it', async () => {
    const { store, vocab } = await fresh();
    const [held, first, second, holds, made] = ['mlv:c-0009e1', 'mlv:c-0009e2', 'mlv:c-0009e3', 'mlv:c-0009e4', 'mlv:c-0009e5'];
    ['Held', 'First Kind', 'Second Kind', 'Holds', 'Made'].forEach((label, at) => addTerm(vocab, [held, first, second, holds, made][at], label));
    const toAsset = { property: made, types: [`class:${ASSET}`], required: false };
    await store.saveRecord(version, 'class', held, { abstract: false, is_a: null, properties: [] }, 'a');
    const one = await store.saveRecord(version, 'class', first, { abstract: false, is_a: held, properties: [toAsset] }, 'a');
    await store.saveRecord(version, 'class', second, { abstract: false, is_a: held, properties: [toAsset] }, 'a');
    const structure = await store.getRecord(version, 'class', STRUCTURE);
    const gained = await store.saveRecord(version, 'class', STRUCTURE, {
        ...structure.body, properties: [...structure.body.properties, { property: holds, types: [`class:${held}`], required: false }],
    }, 'a', structure.modified);
    const edges = (gained.also ?? []).filter((also) => also.kind === 'edge' && also.entry?.forward?.path?.join() === [holds, made].join());
    assert.equal(edges.length, 1, 'one edge for the one link');
    const lost = await store.saveRecord(version, 'class', first, { abstract: false, is_a: held, properties: [] }, 'a', (await store.getRecord(version, 'class', first)).modified);
    assert.deepStrictEqual([one.record.key, (lost.also ?? []).some((also) => also.key === edges[0].key)], [first, false], 'the other Subclass still makes it, so it stays');
});

// ---- a frozen release, and a Patch of it ----

/** A fresh store holding `r3.0`, a fork of the slice, frozen. */
const withRelease = (async () => {
    const opened = await withFork('r3.0');
    const current = await opened.store.getRecord('r3.0', 'version', 'r3.0');
    return { ...opened, frozen: await opened.store.saveRecord('r3.0', 'version', 'r3.0', { ...current.body, frozen: true }, 'a', current.modified) };
});

test('freezing copies every term the Version names into its records, and a frozen Version refuses every write', async () => {
    const { store, vocab, frozen } = await withRelease();
    const terms = (await store.modelJson('r3.0')).raw.terms;
    const held = new Set((await store.listRecords('r3.0', 'term')).map((one) => one.key));
    assert.deepStrictEqual(Object.keys(terms).filter((id) => !held.has(id)), [], 'every term is a record');
    vocab.set(ASSET, vocabTermOf(ASSET, { ...terms[ASSET], label: 'Corrected' }));
    assert.equal((await store.modelJson('r3.0')).raw.terms[ASSET].label, terms[ASSET].label, 'so a later vocabulary change does not reach it');
    const asset = await store.getRecord('r3.0', 'class', ASSET);
    await refused(store.saveRecord('r3.0', 'class', ASSET, noted(asset.body), 'a', asset.modified), /frozen/, 'a record write');
    await refused(store.saveRecord('r3.0', 'version', 'r3.0', { ...frozen.record.body, frozen: false }, 'a', frozen.record.modified), /frozen/, 'being unfrozen');
    await refused(store.takeTerms('r3.0', [ASSET], 'a'), /frozen/, 'taking a term');
    await store.createVersion({ id: 'r3.0.1', forkedFrom: 'r3.0' }, 'a');
    await refused(store.mergePlan('r3.0.1'), /frozen/, 'a Patch merged into it');
});

test('a Build\'s docs tables carry its Dictionaries\' terms with their status, read live until freezing copies them', async () => {
    const { store, vocab } = await withFork('d3.0');
    const GREENERY = 'mlv:c-0009c0';
    const greenery = { label: 'Greenery', definition: 'Plant material.', status: 'review' };
    vocab.set(GREENERY, { ...vocabTermOf(GREENERY, greenery), dictionary: ['omc'] });
    const docTerms = (async () => JSON.parse((await store.build('d3.0', { kind: 'test', only: ['docsTables'] })).files[0].body).terms);
    const settings = (async (change) => {
        const current = await store.getRecord('d3.0', 'version', 'd3.0');
        await store.saveRecord('d3.0', 'version', 'd3.0', { ...current.body, ...change }, 'a', current.modified);
    });
    assert.equal((await docTerms())[GREENERY], undefined, 'a Version naming no Dictionary has none of its terms');
    await settings({ dictionaries: ['omc'] });
    const named = await docTerms();
    assert.deepStrictEqual([named[GREENERY], named[ASSET].status], [greenery, raw.terms[ASSET].status ?? null], 'naming one, its terms come with their status, as the model\'s do');
    vocab.set(GREENERY, { ...vocab.get(GREENERY), status: 'published' });
    assert.equal((await docTerms())[GREENERY].status, 'published', 'read from the vocabulary at each Build');
    assert.deepStrictEqual(await store.docTerms('d3.0'), Object.keys(await docTerms()), 'and served as the ids the docs tables carry');
    await settings({ frozen: true });
    assert.ok(await store.getRecord('d3.0', 'term', GREENERY), 'freezing copies it');
    vocab.set(GREENERY, vocabTermOf(GREENERY, { ...greenery, label: 'Renamed' }));
    assert.deepStrictEqual((await docTerms())[GREENERY], { ...greenery, status: 'published' }, 'so a frozen Version\'s docs keep the wording it was frozen with');
});

test('a Patch keeps its release\'s copies, lists the terms the vocabulary now words otherwise, and takes the wording chosen', async () => {
    const { store, vocab } = await withRelease();
    const terms = (await store.modelJson('r3.0')).raw.terms;
    const [copied, other] = Object.keys(terms).filter((id) => !isLocal(id));
    vocab.set(copied, vocabTermOf(copied, { ...terms[copied], label: 'Corrected' }));
    vocab.set(other, vocabTermOf(other, { ...terms[other], definition: 'A new definition.' }));
    await store.createVersion({ id: 'r3.0.1', forkedFrom: 'r3.0' }, 'a');
    const patched = (async () => (await store.modelJson('r3.0.1')).raw.terms);
    assert.equal((await patched())[copied].label, terms[copied].label, 'a fork of a frozen Version keeps its copies');
    const drift = await store.termDrift('r3.0.1');
    assert.deepStrictEqual([drift.map((one) => one.id).sort(), ['held', 'vocabulary'].map((side) => drift.find((one) => one.id === copied)[side].label)],
        [[copied, other].sort(), [terms[copied].label, 'Corrected']], 'it lists the terms the vocabulary words otherwise, with both');
    const took = await store.takeTerms('r3.0.1', [copied], 'a');
    const now = await patched();
    assert.deepStrictEqual([took.taken, now[copied].label, now[other].definition, (await store.termDrift('r3.0.1')).map((one) => one.id)],
        [1, 'Corrected', terms[other].definition, [other]], 'it takes the wording chosen, the others left as they were');
    assert.ok(await store.getRecord('r3.0.1', 'term', copied), 'as a copy still');
    await refused(store.saveRecord('r3.0.1', 'term', copied, { label: 'x', definition: '' }, 'a'), /vocabulary/, 'a copy is not saved with new wording');
    await store.deleteRecord('r3.0.1', 'term', other, (await store.getRecord('r3.0.1', 'term', other)).modified);
    assert.equal((await patched())[other].definition, 'A new definition.', 'deleting a copy takes the vocabulary\'s wording for that term alone');
});

// ---- a term given another id ----

/** Make `id` a vocabulary term named `label`. */
const addTerm = ((vocab, id, label, definition = '') => vocab.set(id, vocabTermOf(id, { label, definition, status: 'published' })));
const LOCAL_TERM = Object.keys(raw.terms).find((id) => isLocal(id) && rowsIn(raw).some((row) => row.property === id));
const VOCABULARY_TERM = rowsIn(raw).map((row) => row.property).find((id) => !isLocal(id) && !raw.classes[id] && !raw.vocabularies[id]);

test('a local term or datatype given a vocabulary term\'s id is rewritten in every record naming it, its local record gone', async () => {
    const { store, vocab } = await fresh();
    addTerm(vocab, 'mlv:c-0009ff', raw.terms[LOCAL_TERM].label, raw.terms[LOCAL_TERM].definition);
    addTerm(vocab, 'mlv:c-0009fe', raw.terms[DATATYPE].label, raw.terms[DATATYPE].definition);
    const before = (await store.modelJson(version)).raw;
    assert.ok((await store.reidentifyTerm(version, LOCAL_TERM, 'mlv:c-0009ff', 'property', 'a')).changed >= 1, 'records were rewritten');
    await store.reidentifyTerm(version, DATATYPE, 'mlv:c-0009fe', 'datatype', 'a');
    const after = (await store.modelJson(version)).raw;
    assert.deepStrictEqual(genJsonSchema(openModel(after)), genJsonSchema(openModel(before)), 'the schema it generates is unchanged');
    assert.deepStrictEqual([JSON.stringify(after).includes(`"${LOCAL_TERM}"`), JSON.stringify(after).includes(DATATYPE)], [false, false], 'nothing names either');
    assert.deepStrictEqual(
        [rowsIn(after).some((row) => row.property === 'mlv:c-0009ff'), rowsIn(after).some((row) => row.types.includes('datatype:mlv:c-0009fe')), Boolean(after.datatypes['mlv:c-0009fe'])],
        [true, true, true],
        'the rows name the new ids',
    );
    assert.equal(await store.getRecord(version, 'term', LOCAL_TERM), null, 'the local term record goes');
});

test('a vocabulary term the Version names wrongly is replaced by the one it means', async () => {
    const { store, vocab } = await fresh();
    addTerm(vocab, 'mlv:c-0009fd', 'The Right Name');
    await refused(store.reidentifyTerm(version, 'mlv:c-0009aa', ASSET, 'class', 'a'), /names no term/, 'a term the Version does not name');
    await refused(store.reidentifyTerm(version, VOCABULARY_TERM, LOCAL_TERM, 'property', 'a'), /not in the vocabulary/, 'a term the vocabulary does not hold');
    await refused(store.reidentifyTerm(version, VOCABULARY_TERM, 'mlv:c-0009fd', 'class', 'a'), /is not a class of Version/, 'a term not of the kind given');
    await refused(store.reidentifyTerm(version, VOCABULARY_TERM, 'mlv:c-0009fd', 'verb', 'a'), /not on verb/, 'a kind the editor does not replace');
    const replaced = (async (from, to) => {
        await store.reidentifyTerm(version, from, to, 'property', 'a');
        const after = (await store.modelJson(version)).raw;
        return [rowsIn(after).some((row) => row.property === to), JSON.stringify(after).includes(`"${from}"`), after.terms[to].label];
    });
    assert.deepStrictEqual(await replaced(VOCABULARY_TERM, 'mlv:c-0009fd'), [true, false, 'The Right Name'], 'by the term it means, in every record');
});

test('a term is not replaced by one a class has a row for too, its inherited rows counted', async () => {
    const { store, vocab } = await fresh();
    addTerm(vocab, 'mlv:c-0009fd', 'The Right Name');
    // Digital Object inherits Asset Structure Name, and gains a row for the term replacing it.
    const child = await store.getRecord(version, 'class', 'mlv:c-000481');
    await store.saveRecord(version, 'class', 'mlv:c-000481', {
        ...child.body, properties: [...child.body.properties, { property: 'mlv:c-0009fd', types: ['string'], required: false }],
    }, 'a', child.modified);
    await refused(store.reidentifyTerm(version, 'local:assetStructureName', 'mlv:c-0009fd', 'property', 'a'),
        /Digital Object has a row for Asset Structure Name \(local:assetStructureName\) and for The Right Name \(mlv:c-0009fd\): remove one first/);
});

test('a term shared by a property and a class is replaced on the one record given, and on what names that record', () => {
    // Asset's row Revision holds the Property class of the same term, whose Revision Of an edge reaches.
    const held = [
        record('t', 'class', 'local:asset', { properties: [{ property: 'local:rev', types: ['class:local:rev'], required: false }] }),
        record('t', 'class', 'local:rev', { properties: [{ property: 'local:revOf', types: ['class:local:asset'], required: false }] }),
        record('t', 'edge', 'edge:1', { domain: 'local:asset', range: 'local:asset', forward: { path: ['local:rev', 'local:revOf'] }, reverse: null }),
        record('t', 'term', 'local:rev', { label: 'Revision Details', definition: '' }),
    ];
    const seen = ((done) => {
        const body = ((kind, key) => done.records.find((one) => one.kind === kind && one.key === key)?.body);
        return [body('class', 'local:asset').properties[0], Object.keys(Object.fromEntries(done.records.filter((one) => one.kind === 'class').map((one) => [one.key, 1]))),
            body('edge', 'edge:1').forward.path, done.removed.map((one) => one.key)];
    });
    assert.deepStrictEqual(seen(reidentify(held, 'local:rev', 'mlv:c-0009fd', 'property')), [
        { property: 'mlv:c-0009fd', types: ['class:local:rev'], required: false }, ['local:asset', 'local:rev'], ['mlv:c-0009fd', 'local:revOf'], [],
    ], 'as a property: the row and the edge\'s path, the class and the local term kept');
    assert.deepStrictEqual(seen(reidentify(held, 'local:rev', 'mlv:c-0009fd', 'class')), [
        { property: 'local:rev', types: ['class:mlv:c-0009fd'], required: false }, ['local:asset', 'mlv:c-0009fd'], ['local:rev', 'local:revOf'], [],
    ], 'as a class: the class and the row\'s type, the property and the path kept');
    const both = reidentify(reidentify(held, 'local:rev', 'mlv:c-0009fd', 'class').records, 'local:rev', 'mlv:c-0009fc', 'property');
    assert.deepStrictEqual(both.removed.map((one) => one.key), ['local:rev'], 'the local term goes once nothing names it');
});

test('a renamed property is renamed where a serialization names it, and a renamed value leaves a narrowing that names a class', () => {
    const held = [
        record('t', 'version', 't', { json: { schemaVersion: 'https://example.com/s', referenceProperty: 'local:ident' } }),
        record('t', 'class', 'local:sync', { properties: [] }),
        record('t', 'edge', 'edge:1', { domain: 'local:asset', range: 'local:asset', forward: { verb: 'local:has' }, narrow: { range: 'local:sync' } }),
    ];
    const body = ((done, kind) => done.records.find((one) => one.kind === kind).body);
    assert.deepStrictEqual(body(reidentify(held, 'local:ident', 'mlv:c-0009fd', 'property'), 'version').json.referenceProperty, 'mlv:c-0009fd');
    assert.deepStrictEqual(body(reidentify(held, 'local:sync', 'mlv:c-0009fd', 'value'), 'edge').narrow.range, 'local:sync');
});

test('a class never shares a term with another class or a vocabulary: a new one on its term, or one given theirs, is refused', async () => {
    const { store } = await fresh();
    await refused(store.saveRecord(version, 'class', STRUCTURE, { abstract: false, is_a: null, properties: [] }, 'a'), /exists; send the modified time/, 'a second record on the term');
    await refused(store.reidentifyTerm(version, STRUCTURE, ASSET, 'class', 'a'), /are both a class of this Version/, 'a class given another class\'s term');
    const [vocabulary] = Object.keys(raw.vocabularies);
    await refused(store.reidentifyTerm(version, STRUCTURE, vocabulary, 'class', 'a'), /is already a vocabulary of this Version/, 'nor a vocabulary\'s');
});

// ---- Controlled Vocabularies imported from a view ----

/** A fresh store holding `cv`, a fork of the slice naming the view. */
const withView = (async (viewId = VIEW) => {
    const opened = await withFork('cv');
    const current = await opened.store.getRecord('cv', 'version', 'cv');
    await opened.store.saveRecord('cv', 'version', 'cv', { ...current.body, vocabularyView: viewId }, 'a', current.modified);
    const vocabularies = (async () => (await opened.store.modelJson('cv')).raw.vocabularies);
    const problems = (async () => (await opened.store.check('cv')).findings.filter((one) => one.severity === 'error' && one.layer === 'model').map((one) => `${one.where}: ${one.message}`));
    return { ...opened, vocabularies, problems };
});
const GEOMETRY_SETTINGS = { strictness: 'closed', valueSettings: { 'mlv:c-0009a2': { json: { name: 'tv' } } } };

test('each vocabulary the Version\'s view holds is imported, its values the view\'s, and one the Version holds values for too is listed', async () => {
    const { vocabularies, problems } = await withView();
    const imported = await vocabularies();
    assert.deepStrictEqual(
        [imported[GEOMETRY].imported, imported[GEOMETRY].values.map(({ term, broader }) => [term, broader]), imported['mlv:c-0009a0'].imported, imported['mlv:c-0009a0'].strictness],
        [true, [['mlv:c-0009a1', null], ['mlv:c-0009a2', 'mlv:c-0009a1']], true, 'suggested'],
        'imported',
    );
    assert.match((await problems()).join('\n'), /^vocabulary mlv:c-0003f0: holds values of its own/m);
});

test('an imported vocabulary\'s record holds its settings alone, a write to it answering with the model entry the view gives it', async () => {
    const { store, vocabularies, problems } = await withView();
    const own = await store.getRecord('cv', 'vocabulary', GEOMETRY);
    await refused(store.saveRecord('cv', 'vocabulary', GEOMETRY, own.body, 'a', own.modified), /imported from the view omc-cv/, 'a save giving it values');
    await refused(store.saveRecord('cv', 'vocabulary', 'mlv:c-0009a0', { strictness: 'closed', imported: true }, 'a'), /never stored/, 'imported, never stored');
    const saved = await store.saveRecord('cv', 'vocabulary', GEOMETRY, GEOMETRY_SETTINGS, 'a', own.modified);
    const geometry = (await vocabularies())[GEOMETRY];
    assert.deepStrictEqual([geometry.strictness, geometry.values.length, await problems()], ['closed', 2, []], 'its settings are held, and the clash goes');
    assert.deepStrictEqual(saved.record.body, GEOMETRY_SETTINGS, 'the save answers with the record as stored');
    assert.deepStrictEqual([canonical(saved.entry), saved.entry.values[1].json?.name], [canonical(geometry), 'tv'], 'and its entry: the view\'s values, the record\'s value settings');
    assert.deepStrictEqual(Object.keys(saved.terms), [GEOMETRY, 'mlv:c-0009a1', 'mlv:c-0009a2'], 'and the entries of the terms it names');
    assert.equal(canonical(saved.missing), canonical((await store.modelJson('cv')).missing), 'and every term nothing holds');
    const dropped = await store.deleteRecord('cv', 'vocabulary', GEOMETRY, saved.record.modified);
    assert.deepStrictEqual([canonical(dropped.entry), dropped.entry.strictness, dropped.entry.values.length], [canonical((await vocabularies())[GEOMETRY]), 'suggested', 2],
        'deleting it answers with what model.json still shows: the view\'s values, its settings the defaults');
});

test('a write answers with no entry for a record model.json shows only as stored, and with the id of an edge or the Version', async () => {
    const { store } = await withView();
    const datatype = await store.getRecord('cv', 'datatype', DATATYPE);
    const gone = await store.deleteRecord('cv', 'datatype', DATATYPE, datatype.modified);
    assert.deepStrictEqual([gone.entry, gone.terms], [null, {}], 'a datatype deleted');
    const edge = await store.createEdge('cv', { domain: ASSET, range: STRUCTURE, forward: { verb: 'local:for' } }, 'a');
    assert.deepStrictEqual([edge.entry.id, edge.entry.domain, edge.key in edge.terms], [edge.key, ASSET, false], 'an edge, as model.json lists it');
    const current = await store.getRecord('cv', 'version', 'cv');
    const saved = await store.saveRecord('cv', 'version', 'cv', current.body, 'a', current.modified);
    assert.deepStrictEqual([saved.entry.id, saved.entry.vocabularyView], ['cv', VIEW], 'the Version');
});

test('a record of settings the view does not hold is listed and given no values, and so is a view that cannot be read', async () => {
    const { store, vocabularies, problems } = await withView();
    await store.saveRecord('cv', 'vocabulary', 'mlv:c-0009a4', { strictness: 'closed' }, 'a');
    assert.match((await problems()).join('\n'), /^vocabulary mlv:c-0009a4: holds settings and no values, and the view omc-cv does not hold it/m);
    assert.deepStrictEqual((await vocabularies())['mlv:c-0009a4'].values, []);
    assert.match((await (await withView('nowhere')).problems()).join('\n'), /^version: its vocabulary view nowhere could not be read/m);
});

test('freezing a Version copies each imported vocabulary\'s values into its record and stops it naming the view, so it holds the same values', async () => {
    const { store, vocabularies } = await withView();
    const own = await store.getRecord('cv', 'vocabulary', GEOMETRY);
    await store.saveRecord('cv', 'vocabulary', GEOMETRY, GEOMETRY_SETTINGS, 'a', own.modified);
    const before = await vocabularies();
    const current = await store.getRecord('cv', 'version', 'cv');
    await store.saveRecord('cv', 'version', 'cv', { ...current.body, frozen: true }, 'a', current.modified);
    const frozen = (await store.getRecord('cv', 'version', 'cv')).body;
    assert.deepStrictEqual([frozen.frozen, 'vocabularyView' in frozen], [true, false]);
    assert.deepStrictEqual(
        [(await store.getRecord('cv', 'vocabulary', 'mlv:c-0009a0')).body.values.length, (await store.getRecord('cv', 'vocabulary', GEOMETRY)).body.strictness],
        [1, 'closed'],
    );
    assert.equal(canonical(await vocabularies()), canonical(Object.fromEntries(Object.entries(before).map(([id, { imported: _gone, ...one }]) => [id, one]))));
});

// ---- merging a fork into its parent ----

const [IN_FORK, IN_PARENT, IN_BOTH] = Object.keys(raw.classes).filter((key) => key !== ASSET).sort().slice(0, 3);
/** Change a class record of a Version. */
const touch = (async (store, on, key, change) => {
    const was = await store.getRecord(on, 'class', key);
    return store.saveRecord(on, 'class', key, change(was.body), 'a', was.modified);
});
const deprecate = ((body) => ({ ...body, deprecated: true }));

test('a merge takes what changed in the fork only, keeps what changed in the parent only, and settles what changed in both', async () => {
    const { store } = await withFork('work');
    await touch(store, 'work', IN_FORK, deprecate);
    await touch(store, version, IN_PARENT, deprecate);
    const plan = await store.mergePlan('work');
    assert.deepStrictEqual([plan.into, plan.taken.map((one) => one.key), plan.kept.map((one) => one.key), plan.conflicts], [version, [IN_FORK], [IN_PARENT], []], 'one side only');
    await touch(store, 'work', IN_BOTH, (body) => ({ ...body, rank: 99 }));
    await touch(store, version, IN_BOTH, deprecate);
    const { conflicts } = await store.mergePlan('work');
    assert.deepStrictEqual(conflicts.map((one) => [one.key, one.base.deprecated ?? false, one.parent.deprecated, one.fork.rank]), [[IN_BOTH, false, true, 99]],
        'a record changed in both is a conflict, with the base and each side');
    await refused(store.merge('work', {}, 'a'), /changed in both/, 'the merge waits for every conflict to be settled');
    const merged = await store.merge('work', { [`class|${IN_BOTH}`]: 'fork' }, 'a');
    const classes = (await store.modelJson(version)).raw.classes;
    assert.deepStrictEqual(
        [merged.into, merged.merged, Array.isArray(merged.introduced), classes[IN_FORK].deprecated, classes[IN_PARENT].deprecated, classes[IN_BOTH].rank, classes[IN_BOTH].deprecated ?? false],
        [version, 2, true, true, true, 99, false],
        'merging writes the fork\'s changes and the side chosen into the parent, keeping the parent\'s own, and reports',
    );
    const again = await store.mergePlan('work');
    assert.deepStrictEqual(
        [again.taken, again.kept, again.conflicts, (await store.modelJson('work')).raw.classes[IN_PARENT].deprecated, (await store.getRecord('work', 'version', 'work')).body.label],
        [[], [], [], true, 'work'],
        'the fork carries on level with its parent, the parent\'s own change taken too',
    );
});

test('a fork\'s snapshot carries its base, so a fork that lost its base has it again once loaded', async () => {
    const { store, bases } = await withFork('work');
    const forkFiles = await store.snapshot('work');
    assert.equal(JSON.parse(forkFiles[`${BASE_FOLDER}version.json`]).key, version);
    bases.docs.clear();
    await refused(store.mergePlan('work'), /no base/, 'a fork with no base is not merged');
    await store.loadSnapshot(forkFiles, { replace: true }, 'a');
    assert.deepStrictEqual((await store.mergePlan('work')).conflicts, []);
});
