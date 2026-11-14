/**
 * Runnable check of the meta-model's record store, on the slice of the v3.0 Version.
 *
 * `node src/model/store/store.verify.mjs`
 *
 * The store runs against an in-memory collection with the slice's terms standing in for the
 * vocabulary. Throws on failure; prints a summary on success. Reaches no network service.
 */

import { readFileSync } from 'node:fs';

import { checkModel } from '../check.js';
import { openModel } from '../openModel.js';
import { genJsonSchema } from '../serializations/json/index.js';
import { parity } from '../serializations/json/parity.js';
import { isProposed, vocabTermOf } from '../terms.js';

import {
    canonical, diffRecords, fromRecords, fromSnapshot, termIdsIn, toRecords, toSnapshot,
} from './records.js';
import { ConflictError, ValidationError, modelStore } from './store.js';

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

/**
 * Expect a call to be refused.
 *
 * @param {string} what
 * @param {Promise} promise
 * @param {Function} kind - The error class
 * @param {RegExp} pattern
 */
async function refused(what, promise, kind, pattern) {
    try {
        await promise;
    } catch (err) {
        ok(what, err instanceof kind && pattern.test(err.message), `${err.name}: ${err.message}`);
        return err;
    }
    throw new Error(`${what}: it was not refused`);
}

const raw = JSON.parse(readFileSync(new URL('../fixtures/slice.model.json', import.meta.url), 'utf8'));

// The slice's terms in the vocabulary's own shape; its draft: terms are the proposals.
const vocab = new Map(Object.entries(raw.terms).filter(([id]) => !isProposed(id)).map(([id, term]) => [id, vocabTermOf(id, term)]));

// ---- records and model.json ----

const records = toRecords(raw);
const { raw: back, missing } = fromRecords(records, vocab);
ok('every term the records name is found', !missing.length, missing.join(' '));
ok('model.json assembled from the records is the slice', ['version', 'terms', 'classes', 'properties', 'vocabularies', 'edges']
    .every((section) => canonical(back[section]) === canonical(raw[section])));
ok('and generates the same schema', !parity(genJsonSchema(openModel(raw)), genJsonSchema(openModel(back))).length);
ok('only proposed terms are records', records.filter((one) => one.kind === 'term').every((one) => one.key.startsWith('draft:')));

const files = toSnapshot(records);
ok('a snapshot holds one record per line, in id order', files['classes.jsonl'].trim().split('\n')
    .map((line) => JSON.parse(line).key).join() === Object.keys(raw.classes).sort().join());
ok('a snapshot reads back as the same records', fromSnapshot(files).length === records.length && !diffRecords(records, fromSnapshot(files)).length);

// A save may leave a reference dangling, so the check must run whichever record is gone.
const crashes = records.filter((one) => one.kind !== 'version').flatMap((gone) => {
    try {
        checkModel(openModel(fromRecords(records.filter((one) => one !== gone), vocab).raw));
        return [];
    } catch (err) {
        return [`without ${gone.kind} ${gone.key}: ${err.message}`];
    }
});
ok('the model check runs with any one record deleted', !crashes.length, crashes.slice(0, 5).join('\n  '));

// ---- the store, over an in-memory collection ----

/** The part of Mongo's collection interface the store uses, matching on top-level fields. */
function memoryCollection() {
    const docs = new Map();
    const matches = ((doc, filter) => Object.entries(filter).every(([key, value]) => doc[key] === value));
    const all = ((filter) => [...docs.values()].filter((doc) => matches(doc, filter)).map((doc) => structuredClone(doc)));
    return {
        docs,
        find: ((filter) => ({ toArray: async () => all(filter) })),
        findOne: (async (filter) => all(filter)[0] ?? null),
        insertOne: (async (doc) => {
            if (docs.has(doc._id)) throw Object.assign(new Error('duplicate key'), { code: 11000 });
            docs.set(doc._id, structuredClone(doc));
        }),
        insertMany: (async (list) => {
            list.forEach((doc) => {
                if (docs.has(doc._id)) throw Object.assign(new Error('duplicate key'), { code: 11000 });
                docs.set(doc._id, structuredClone(doc));
            });
        }),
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

const collection = memoryCollection();
const store = modelStore({
    records: () => collection,
    vocabTerms: async (ids) => new Map(ids.filter((id) => vocab.has(id)).map((id) => [id, vocab.get(id)])),
});
const version = raw.version.id;

const loaded = await store.loadSnapshot(files, {}, 'tester');
ok('a snapshot loads as a Version', loaded.version === version && loaded.records === records.length);
ok('its findings are the model check\'s', !loaded.findings.some((f) => f.severity === 'error'));
await refused('loading over a Version that exists is refused unless asked', store.loadSnapshot(files, {}, 'tester'), ValidationError, /exists/);
ok('the Version is listed', (await store.listVersions()).map((one) => one.id).join() === version);
ok('model.json from the store is the slice', canonical((await store.modelJson(version)).raw.classes) === canonical(raw.classes));
const jsonNamesOf = await store.serialization(version, 'json');
const audioInRdf = await store.serialization(version, 'rdf', 'class', 'mlv:c-000043');
ok('a serialization names every record of a Version, and shows one as it writes it',
    jsonNamesOf.classes['mlv:c-000043'] === 'digital.audio' && audioInRdf.snippet?.language === 'turtle'
    && audioInRdf.snippet.text.startsWith('omc:DigitalAudio') && audioInRdf.derived.name === 'DigitalAudio');
await refused('a serialization that does not exist is refused', store.serialization(version, 'linkml', 'class', 'mlv:c-000043'), ValidationError, /not a serialization/);
await refused('a record the Version does not hold is refused', store.serialization(version, 'json', 'class', 'mlv:c-0000ZZ'), ValidationError, /No class/);
const stampedSnapshot = await store.snapshot(version);
ok('the store\'s snapshot holds the records loaded, now stamped', !diffRecords(records, fromSnapshot(stampedSnapshot)).length
&& fromSnapshot(stampedSnapshot).every((one) => one.modifiedBy === 'tester'));

const assetId = 'mlv:c-000034';
const asset = await store.getRecord(version, 'class', assetId);
const withNote = { ...asset.body, properties: asset.body.properties.map((row, at) => (at ? row : { ...row, note: 'checked' })) };

await refused('replacing a record without the modified time read is refused',
    store.saveRecord(version, 'class', assetId, withNote, 'a'), ValidationError, /send the modified time you read/);
const saved = await store.saveRecord(version, 'class', assetId, withNote, 'a', asset.modified);
ok('a save sending the current modified time is written and stamped', saved.record.modifiedBy === 'a' && saved.record.modified !== asset.modified);
ok('a save that breaks no rule introduces nothing', !saved.introduced.length && !saved.resolved.length);
const stale = await refused('a save from a copy someone has since changed is refused',
    store.saveRecord(version, 'class', assetId, asset.body, 'b', asset.modified), ConflictError, /changed by a/);
ok('and carries the record as it now stands', stale.current.body.properties[0].note === 'checked');

await refused('a body that breaks model.json\'s shape is refused',
    store.saveRecord(version, 'class', assetId, { ...withNote, kind: 'gadget' }, 'a', saved.record.modified), ValidationError, /shape/);
await refused('a vocabulary term is not held as a record',
    store.saveRecord(version, 'term', assetId, { label: 'x' }, 'a'), ValidationError, /proposed term/);

const propertyId = withNote.properties[0].property;
const property = await store.getRecord(version, 'property', propertyId);
const deleted = await store.deleteRecord(version, 'property', propertyId, property.modified);
ok('deleting a property a class uses is written, and reports what it broke',
    deleted.introduced.some((f) => f.severity === 'error' && f.where.includes(assetId)), JSON.stringify(deleted.introduced));
const restored = await store.saveRecord(version, 'property', propertyId, property.body, 'a');
ok('putting it back resolves the same findings', restored.resolved.length === deleted.introduced.length);

// ---- Versions: fork, diff, freeze ----

const fork = await store.createVersion({ id: 'v3.1', label: 'OMC v3.1', forkedFrom: version }, 'a');
ok('a fork copies every record of its Version', fork.copied === records.length - 1 && fork.version.body.forkedFrom === version);
ok('a fresh fork differs from its Version in its version record only', (await store.diff(version, 'v3.1')).every((one) => one.kind === 'version'));
await refused('an empty Version with no settings is refused, since nothing could be saved to it', store.createVersion({ id: 'empty', label: 'Empty' }, 'a'), ValidationError, /shape/);
const {
    id: _id, label: _label, forkedFrom: _forked, frozen: _frozen, ...settings
} = raw.version;
const empty = await store.createVersion({ id: 'empty', label: 'Empty', settings }, 'a');
ok('an empty Version with its settings is made, and can be saved to', empty.copied === 0
&& Boolean((await store.saveRecord('empty', 'property', propertyId, property.body, 'a')).record));
const forkAsset = await store.getRecord('v3.1', 'class', assetId);
await store.saveRecord('v3.1', 'class', assetId, asset.body, 'a', forkAsset.modified);
const changes = (await store.diff(version, 'v3.1')).filter((one) => one.kind !== 'version');
ok('an edit in the fork is the one change between the Versions', changes.length === 1 && changes[0].key === assetId && changes[0].change === 'changed');

const versionRecord = await store.getRecord(version, 'version', version);
const frozen = await store.saveRecord(version, 'version', version, { ...versionRecord.body, frozen: true }, 'a', versionRecord.modified);
await refused('a frozen Version refuses a record write', store.saveRecord(version, 'class', assetId, asset.body, 'a', (await store.getRecord(version, 'class', assetId)).modified), ValidationError, /frozen/);
await store.saveRecord(version, 'version', version, { ...versionRecord.body, frozen: false }, 'a', frozen.record.modified);
ok('and is writable again once unfrozen', !(await store.getRecord(version, 'version', version)).body.frozen);

// ---- a proposed term becomes a vocabulary term ----

const draftId = Object.keys(raw.terms).find((id) => id.startsWith('draft:') && raw.properties[id]);
const madeId = 'mlv:c-0009ff';
vocab.set(madeId, { ...[...vocab.values()][0], _id: madeId, label: [{ value: raw.terms[draftId].label, language: 'en', labelType: 'pref' }] });
const renamed = await store.reidentifyTerm(version, draftId, madeId, 'a');
const afterRename = (await store.modelJson(version)).raw;
ok('reidentifying a proposed term rewrites every record that names it', renamed.changed > 1
&& !JSON.stringify(afterRename).includes(`"${draftId}"`) && Boolean(afterRename.properties[madeId]));
ok('and its proposal goes', !(await store.getRecord(version, 'term', draftId)));
ok('and the schema it generates is unchanged', !parity(genJsonSchema(openModel(raw)), genJsonSchema(openModel(afterRename))).length);

const datatypeDraft = Object.keys(raw.datatypes).find(isProposed);
const datatypeMade = 'mlv:c-0009fe';
vocab.set(datatypeMade, { ...[...vocab.values()][0], _id: datatypeMade, label: [{ value: raw.terms[datatypeDraft].label, language: 'en', labelType: 'pref' }] });
await store.reidentifyTerm(version, datatypeDraft, datatypeMade, 'a');
const afterDatatype = (await store.modelJson(version)).raw;
ok('reidentifying a proposed datatype rewrites the property types naming it', Boolean(afterDatatype.datatypes[datatypeMade])
&& !JSON.stringify(afterDatatype).includes(datatypeDraft)
&& Object.values(afterDatatype.properties).some((p) => p.types.includes(`datatype:${datatypeMade}`)));

ok('an edge the Version proposes is not taken for a term', !termIdsIn({ ...raw, edges: [{ ...raw.edges[0], id: 'draft:eNew' }] }).has('draft:eNew'));

console.log(`model store: ${checked} checks pass`);
