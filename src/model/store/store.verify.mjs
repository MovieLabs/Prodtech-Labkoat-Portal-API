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
import { isLocal, vocabTermOf } from '../terms.js';

import {
    canonical, diffRecords, fromRecords, fromSnapshot, termIdsIn, toRecords, toSnapshot,
} from './records.js';
import {
    BASE_FOLDER, ConflictError, ValidationError, modelStore,
} from './store.js';
import { vocabulariesIn } from './viewVocabularies.js';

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

// The slice's terms in the vocabulary's own shape; its local: terms are the Version's own.
const vocab = new Map(Object.entries(raw.terms).filter(([id]) => !isLocal(id)).map(([id, term]) => [id, vocabTermOf(id, term)]));

// ---- records and model.json ----

const records = toRecords(raw);
const { raw: back, missing } = fromRecords(records, vocab);
ok('every term the records name is found', !missing.length, missing.join(' '));
ok('model.json assembled from the records is the slice', ['version', 'terms', 'classes', 'properties', 'vocabularies', 'edges']
    .every((section) => canonical(back[section]) === canonical(raw[section])));
ok('and generates the same schema', !parity(genJsonSchema(openModel(raw)), genJsonSchema(openModel(back))).length);
ok('only local terms are records', records.filter((one) => one.kind === 'term').every((one) => one.key.startsWith('local:')));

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

// A view holding Geometry Type, as the vocabulary arranges it, and a vocabulary the slice has none of.
const VIEW = 'omc-cv';
const viewHolds = {
    'mlv:c-0003f0': [{ term: 'mlv:c-0009a1', broader: null }, { term: 'mlv:c-0009a2', broader: 'mlv:c-0009a1' }],
    'mlv:c-0009a0': [{ term: 'mlv:c-0009a3', broader: null }],
};
['mlv:c-0009a0', 'mlv:c-0009a1', 'mlv:c-0009a2', 'mlv:c-0009a3'].forEach((id, at) => vocab.set(id, vocabTermOf(id, { label: `View Term ${at}`, definition: '', status: 'published' })));

const collection = memoryCollection();
const baseCollection = memoryCollection();
const store = modelStore({
    records: () => collection,
    bases: () => baseCollection,
    vocabTerms: async (ids) => new Map(ids.filter((id) => vocab.has(id)).map((id) => [id, vocab.get(id)])),
    viewVocabularies: (async (viewId) => {
        if (viewId !== VIEW) throw new Error(`No such view: ${viewId}`);
        return structuredClone(viewHolds);
    }),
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
{
    const rowOnly = Object.values(raw.classes).flatMap((c) => c.properties).map((row) => row.property).find((id) => !raw.properties[id]);
    ok('a property a row uses is shown, though it has no record of its own', Boolean(rowOnly)
    && (await store.serialization(version, 'rdf', 'property', rowOnly)).facts[0].value.startsWith('omc:'));
}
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
    store.saveRecord(version, 'term', assetId, { label: 'x' }, 'a'), ValidationError, /local term/);
ok('a Version serves the Table a document cites', (await store.table(version, 'properties', assetId)).caption.startsWith('Attributes for'));
await refused('and refuses one its term is not the kind of record for, saying why',
    store.table(version, 'values', assetId), ValidationError, /is not a Controlled Vocabulary of this Version/);

const datatypeId = 'local:levelOfDetailRange';
const usingDatatype = Object.keys(raw.classes).find((id) => raw.classes[id].properties.some((row) => row.types.includes(`datatype:${datatypeId}`)));
const datatype = await store.getRecord(version, 'datatype', datatypeId);
const deleted = await store.deleteRecord(version, 'datatype', datatypeId, datatype.modified);
ok('deleting a datatype a row uses is written, and reports what it broke',
    deleted.introduced.some((f) => f.severity === 'error' && f.where.includes(usingDatatype)), JSON.stringify(deleted.introduced));
const restored = await store.saveRecord(version, 'datatype', datatypeId, datatype.body, 'a');
ok('putting it back resolves the same findings', restored.resolved.length === deleted.introduced.length);

// ---- Versions: fork, diff, freeze ----

const fork = await store.createVersion({ id: 'v3.1', label: 'OMC v3.1', forkedFrom: version }, 'a');
ok('a fork copies every record of its Version', fork.copied === records.length - 1 && fork.version.body.forkedFrom === version);
ok('a fresh fork differs from its Version in its version record only', (await store.diff(version, 'v3.1')).every((one) => one.kind === 'version'));
{
    const forkRecord = await store.getRecord('v3.1', 'version', 'v3.1');
    const listed = await store.saveRecord('v3.1', 'version', 'v3.1', { ...forkRecord.body, dictionaries: ['omc', 'omc-model'] }, 'a', forkRecord.modified);
    ok('a Version lists the Dictionaries its terms are looked for in', listed.record.body.dictionaries.join() === 'omc,omc-model');
    await refused('but not an empty list', store.saveRecord('v3.1', 'version', 'v3.1', { ...forkRecord.body, dictionaries: [] }, 'a', listed.record.modified), ValidationError, /shape/);
}
await refused('an empty Version with no settings is refused, since nothing could be saved to it', store.createVersion({ id: 'empty', label: 'Empty' }, 'a'), ValidationError, /shape/);
const {
    id: _id, label: _label, forkedFrom: _forked, frozen: _frozen, ...settings
} = raw.version;
const empty = await store.createVersion({ id: 'empty', label: 'Empty', settings }, 'a');
ok('an empty Version with its settings is made, and can be saved to', empty.copied === 0
&& Boolean((await store.saveRecord('empty', 'datatype', datatypeId, datatype.body, 'a')).record));
{
    const listed = await store.listVersions();
    ok('the Version a reader takes by default is the last not a fork, in id order', listed.filter((one) => one.default).map((one) => one.id).join() === version);
    const made = await store.createEdge('v3.1', { domain: assetId, range: 'mlv:c-000035', forward: { verb: 'local:for' } }, 'a');
    const again = await store.createEdge('v3.1', { domain: assetId, range: 'mlv:c-000035', forward: { verb: 'local:for' } }, 'a');
    ok('a new edge is keyed by the service, each the next local:e number', made.key === 'local:e1' && again.key === 'local:e2' && Boolean(made.record));
    await store.deleteRecord('v3.1', 'edge', 'local:e1', made.record.modified);
    await store.deleteRecord('v3.1', 'edge', 'local:e2', again.record.modified);
    await refused('a new edge naming its own id is refused, its key being its id',
        store.createEdge('v3.1', { id: 'local:mine', domain: assetId, range: 'mlv:c-000035', forward: { verb: 'local:for' } }, 'a'), ValidationError, /its key/);
}
const forkAsset = await store.getRecord('v3.1', 'class', assetId);
await store.saveRecord('v3.1', 'class', assetId, asset.body, 'a', forkAsset.modified);
const changes = (await store.diff(version, 'v3.1')).filter((one) => one.kind !== 'version');
ok('an edit in the fork is the one change between the Versions', changes.length === 1 && changes[0].key === assetId && changes[0].change === 'changed');
{
    // An Entity's row to an Entity and the edge recording it are kept in step.
    const structureId = 'mlv:c-000035';
    const structure = await store.getRecord('v3.1', 'class', structureId);
    const used = new Set(structure.body.properties.map((row) => row.property));
    const { raw: forkRaw } = await store.modelJson('v3.1');
    const propertyId = Object.keys(forkRaw.terms).find((id) => !used.has(id) && !forkRaw.classes[id] && !forkRaw.verbs[id] && !forkRaw.vocabularies[id]);
    const rows = [...structure.body.properties, { property: propertyId, types: [`class:${assetId}`], required: false }];
    const gained = await store.saveRecord('v3.1', 'class', structureId, { ...structure.body, properties: rows }, 'a', structure.modified);
    const edge = gained.also?.find((one) => one.kind === 'edge');
    ok('a row an Entity gains to an Entity brings the edge recording it, with no inverse yet', Boolean(edge?.record)
    && edge.entry.domain === structureId && edge.entry.range === assetId && edge.entry.forward.path.join() === propertyId && !edge.entry.reverse);
    await refused('the edge recording a row is not deleted on its own', store.deleteRecord('v3.1', 'edge', edge.key, edge.record.modified), ValidationError, /remove the row/);
    await store.saveRecord('v3.1', 'edge', edge.key, { ...edge.record.body, reverse: { verb: 'local:for', cardinality: { minItems: 1, maxItems: 1 } } }, 'a', edge.record.modified);
    const wider = rows.map((row) => (row.property === propertyId ? { ...row, types: [...row.types, `class:${structureId}`] } : row));
    const widened = await store.saveRecord('v3.1', 'class', structureId, { ...structure.body, properties: wider }, 'a', gained.record.modified);
    const second = widened.also?.find((one) => one.kind === 'edge' && one.record);
    ok('an Entity a row gains takes the verb the row\'s other edges have as their inverse, and not their cardinality, which is theirs',
        second?.entry.range === structureId && JSON.stringify(second.entry.reverse) === '{"verb":"local:for"}');
    const lost = await store.saveRecord('v3.1', 'class', structureId, structure.body, 'a', widened.record.modified);
    ok('removing the row removes the edges recording it', [edge.key, second.key].every((key) => lost.also?.some((one) => one.key === key && one.entry === null))
    && !(await store.getRecord('v3.1', 'edge', edge.key)));

    // The links an edge records, read from either side.
    const [p1, p2, p3] = Object.keys(forkRaw.terms).filter((id) => !used.has(id) && !forkRaw.classes[id] && !forkRaw.verbs[id] && !forkRaw.vocabularies[id]);
    const rowOf = ((property, target) => ({ property, types: [`class:${target}`], required: false }));
    const linked = structuredClone(forkRaw);
    linked.classes[assetId].properties.push(rowOf(p1, structureId), rowOf(p3, structureId));
    linked.classes[structureId].properties.push(rowOf(p2, assetId));
    const bothRows = { id: 'x:both', domain: assetId, range: structureId, forward: { path: [p1] }, reverse: { path: [p2] } };
    const fromReverse = { id: 'x:back', domain: structureId, range: assetId, forward: { verb: 'local:for' }, reverse: { path: [p3] } };
    const otherVerb = { id: 'x:other', domain: structureId, range: assetId, forward: { verb: 'local:has' }, reverse: { path: [p3] } };
    linked.edges.push(bothRows, fromReverse);
    const model = openModel(linked);
    ok('an edge whose two directions are rows records both, each with the other as its inverse',
        model.recordedLinks(bothRows).map((one) => `${one.holder === assetId ? 'asset' : 'structure'} ${one.side} ${one.inverse}`).join() === 'asset forward path,structure reverse path'
        && !model.unrecordedLinks().some((one) => [p1, p2].includes(one.property)));
    ok('a row on an edge\'s reverse side has the forward direction as its inverse', model.rowInverses(assetId, p3).join() === 'local:for');
    linked.edges.push(otherVerb);
    ok('a row whose edges disagree has each inverse, so a new edge for it takes none', openModel(linked).rowInverses(assetId, p3).join() === 'local:for,local:has');
}

// A release is frozen from a fork, so the Version the checks below write to stays writable.
const release = 'r3.0';
await store.createVersion({ id: release, label: 'OMC v3.0 release', forkedFrom: version }, 'a');
const releaseRecord = await store.getRecord(release, 'version', release);
const frozen = await store.saveRecord(release, 'version', release, { ...releaseRecord.body, frozen: true }, 'a', releaseRecord.modified);
const frozenTerms = (await store.modelJson(release)).raw.terms;
const heldTerms = new Set((await store.listRecords(release, 'term')).map((one) => one.key));
ok('freezing copies every term the Version names into its records', Object.keys(frozenTerms).every((id) => heldTerms.has(id)));
const [copiedId, otherId] = Object.keys(frozenTerms).filter((id) => !isLocal(id));
const wording = frozenTerms[copiedId].label;
const vocabBefore = vocab.get(copiedId);
const otherBefore = vocab.get(otherId);
vocab.set(copiedId, vocabTermOf(copiedId, { ...frozenTerms[copiedId], label: `${wording} corrected` }));
vocab.set(otherId, vocabTermOf(otherId, { ...frozenTerms[otherId], definition: 'A new definition.' }));
ok('a later vocabulary change does not reach a frozen Version', (await store.modelJson(release)).raw.terms[copiedId].label === wording);
await store.createVersion({ id: 'r3.0.1', forkedFrom: release }, 'a');
ok('a fork of a frozen Version keeps its copies', (await store.modelJson('r3.0.1')).raw.terms[copiedId].label === wording);
const drift = await store.termDrift('r3.0.1');
ok('a Patch lists the terms whose wording the vocabulary now gives otherwise, with both',
    drift.map((one) => one.id).sort().join() === [copiedId, otherId].sort().join()
    && drift.find((one) => one.id === copiedId).held.label === wording && drift.find((one) => one.id === copiedId).vocabulary.label === `${wording} corrected`);
const took = await store.takeTerms('r3.0.1', [copiedId], 'a');
ok('and takes the vocabulary\'s wording for the terms chosen, as copies still, the others left as they were',
    took.taken === 1 && (await store.modelJson('r3.0.1')).raw.terms[copiedId].label === `${wording} corrected`
    && (await store.modelJson('r3.0.1')).raw.terms[otherId].definition === frozenTerms[otherId].definition
    && Boolean(await store.getRecord('r3.0.1', 'term', copiedId)) && (await store.termDrift('r3.0.1')).map((one) => one.id).join() === otherId);
await refused('a frozen Version takes no term', store.takeTerms(release, [copiedId], 'a'), ValidationError, /frozen/);
await store.deleteRecord('r3.0.1', 'term', otherId, (await store.getRecord('r3.0.1', 'term', otherId)).modified);
ok('deleting a copy in the fork takes the vocabulary\'s wording for that term alone', (await store.modelJson('r3.0.1')).raw.terms[otherId].definition === 'A new definition.');
await refused('a vocabulary term\'s copy is not saved with new wording', store.saveRecord('r3.0.1', 'term', copiedId, { label: 'x', definition: '' }, 'a'), ValidationError, /vocabulary/);
vocab.set(copiedId, vocabBefore);
vocab.set(otherId, otherBefore);
await refused('a frozen Version refuses a record write', store.saveRecord(release, 'class', assetId, asset.body, 'a', (await store.getRecord(release, 'class', assetId)).modified), ValidationError, /frozen/);
await refused('and stays frozen: it is not unfrozen', store.saveRecord(release, 'version', release, { ...releaseRecord.body, frozen: false }, 'a', frozen.record.modified), ValidationError, /frozen/);
await refused('a Patch is not merged into the frozen Version it came from', store.mergePlan('r3.0.1'), ValidationError, /frozen/);

// ---- a local term becomes a vocabulary term ----

/** The class rows of a model.json. */
const rowsIn = ((m) => Object.values(m.classes).flatMap((c) => c.properties));
const draftId = Object.keys(raw.terms).find((id) => id.startsWith('local:') && rowsIn(raw).some((row) => row.property === id));
const madeId = 'mlv:c-0009ff';
vocab.set(madeId, { ...[...vocab.values()][0], _id: madeId, label: [{ value: raw.terms[draftId].label, language: 'en', labelType: 'pref' }] });
const beforeRename = (await store.modelJson(version)).raw;
const renamed = await store.reidentifyTerm(version, draftId, madeId, 'a');
const afterRename = (await store.modelJson(version)).raw;
ok('reidentifying a local term rewrites every record that names it', renamed.changed >= 1
&& !JSON.stringify(afterRename).includes(`"${draftId}"`) && rowsIn(afterRename).some((row) => row.property === madeId));
ok('and its local term record goes', !(await store.getRecord(version, 'term', draftId)));
ok('and the schema it generates is unchanged', !parity(genJsonSchema(openModel(beforeRename)), genJsonSchema(openModel(afterRename))).length);

const datatypeDraft = Object.keys(raw.datatypes).find(isLocal);
const datatypeMade = 'mlv:c-0009fe';
vocab.set(datatypeMade, { ...[...vocab.values()][0], _id: datatypeMade, label: [{ value: raw.terms[datatypeDraft].label, language: 'en', labelType: 'pref' }] });
await store.reidentifyTerm(version, datatypeDraft, datatypeMade, 'a');
const afterDatatype = (await store.modelJson(version)).raw;
ok('reidentifying a local datatype rewrites the row types naming it', Boolean(afterDatatype.datatypes[datatypeMade])
&& !JSON.stringify(afterDatatype).includes(datatypeDraft)
&& rowsIn(afterDatatype).some((row) => row.types.includes(`datatype:${datatypeMade}`)));

const wrongId = 'mlv:c-0009fd';
vocab.set(wrongId, { ...[...vocab.values()][0], _id: wrongId, label: [{ value: 'The Right Name', language: 'en', labelType: 'pref' }] });
await store.reidentifyTerm(version, madeId, wrongId, 'a');
const afterSwap = (await store.modelJson(version)).raw;
ok('a vocabulary term the Version names wrongly is replaced by the one it means, in every record',
    rowsIn(afterSwap).some((row) => row.property === wrongId) && !JSON.stringify(afterSwap).includes(`"${madeId}"`) && afterSwap.terms[wrongId].label === 'The Right Name');
await refused('a term the Version does not name is not replaced', store.reidentifyTerm(version, 'mlv:c-0009aa', wrongId, 'a'), ValidationError, /names no term/);
await refused('nor replaced by a local term it does not hold', store.reidentifyTerm(version, wrongId, 'local:nothingHere', 'a'), ValidationError, /not a local term/);
{
    // A subclass's row and a row it inherits, one for each term, would be one property held twice.
    const [childId, parentId] = Object.entries(afterSwap.classes).map(([id, one]) => [id, one.is_a])
        .find(([, parent]) => parent && afterSwap.classes[parent]?.properties.some((row) => row.property !== wrongId));
    const inherited = afterSwap.classes[parentId].properties.find((row) => row.property !== wrongId).property;
    const child = await store.getRecord(version, 'class', childId);
    const withRow = await store.saveRecord(version, 'class', childId, {
        ...child.body, properties: [...child.body.properties, { property: wrongId, types: ['string'], required: false }],
    }, 'a', child.modified);
    await refused('a term is not replaced by one a class has a row for too, its inherited rows counted',
        store.reidentifyTerm(version, inherited, wrongId, 'a'), ValidationError, /has a row for/);
    await store.saveRecord(version, 'class', childId, child.body, 'a', withRow.record.modified);
}
await refused('a new local term is refused where the Version holds it already',
    store.reidentifyTerm(version, wrongId, Object.keys(afterSwap.terms).find(isLocal), 'a', { label: 'Taken' }), ValidationError, /not a new local term/);
await store.reidentifyTerm(version, wrongId, 'local:theRightName', 'a', { label: 'The Right Name, Locally', definition: 'Said by this Version.' });
const afterLocal = (await store.modelJson(version)).raw;
ok('a vocabulary term is replaced by a new local term, made in the same write with its own name',
    rowsIn(afterLocal).some((row) => row.property === 'local:theRightName') && !JSON.stringify(afterLocal).includes(`"${wrongId}"`)
    && afterLocal.terms['local:theRightName'].label === 'The Right Name, Locally');

ok('a local edge is not taken for a term', !termIdsIn({ ...raw, edges: [{ ...raw.edges[0], id: 'local:eNew' }] }).has('local:eNew'));

// ---- Controlled Vocabularies imported from a view ----

const scheme = { id: 'mlv:c-0009b0', scheme: true, schemeId: 'S' };
const placed = ((termId, path) => ({ termId, path }));
const inView = vocabulariesIn({
    view: { _id: 'v' },
    terms: new Map(),
    placements: [
        placed('mlv:c-0009b1', [{ id: 'mlv:c-0009bf' }, scheme]),
        placed('mlv:c-0009b2', [{ id: 'mlv:c-0009bf' }, scheme, { id: 'mlv:c-0009b1' }]),
        placed('mlv:c-0009b1', [{ id: 'mlv:c-0009be' }, scheme]),
    ],
});
ok('a view\'s vocabulary takes the terms under it, each broader only by a term inside it, each once',
    JSON.stringify(inView) === '{"mlv:c-0009b0":[{"term":"mlv:c-0009b1","broader":null},{"term":"mlv:c-0009b2","broader":"mlv:c-0009b1"}]}');

await store.createVersion({ id: 'cv', label: 'Imports', forkedFrom: version }, 'a');
const viewNamed = (async (viewId) => {
    const current = await store.getRecord('cv', 'version', 'cv');
    return store.saveRecord('cv', 'version', 'cv', { ...current.body, vocabularyView: viewId }, 'a', current.modified);
});
const problemsNow = (async () => (await store.check('cv')).findings.filter((f) => f.severity === 'error' && f.layer === 'model').map((f) => `${f.where}: ${f.message}`));
await viewNamed(VIEW);
let imported = (await store.modelJson('cv')).raw.vocabularies;
ok('each vocabulary the Version\'s view holds is imported, its values the view\'s', imported['mlv:c-0003f0'].imported === true
&& imported['mlv:c-0003f0'].values.map((one) => one.term).join() === 'mlv:c-0009a1,mlv:c-0009a2' && imported['mlv:c-0003f0'].values[1].broader === 'mlv:c-0009a1'
&& imported['mlv:c-0009a0'].imported === true && imported['mlv:c-0009a0'].strictness === 'suggested');
ok('a vocabulary of the Version\'s own that the view holds too is listed, the view\'s values used', (await problemsNow()).some((one) => /^vocabulary mlv:c-0003f0: holds values of its own/.test(one)));
const ownGeometry = await store.getRecord('cv', 'vocabulary', 'mlv:c-0003f0');
await refused('a save giving an imported vocabulary values is refused', store.saveRecord('cv', 'vocabulary', 'mlv:c-0003f0', ownGeometry.body, 'a', ownGeometry.modified), ValidationError, /imported from the view omc-cv/);
await refused('imported is never stored', store.saveRecord('cv', 'vocabulary', 'mlv:c-0009a0', { strictness: 'closed', imported: true }, 'a'), ValidationError, /never stored/);
const settingsSaved = await store.saveRecord('cv', 'vocabulary', 'mlv:c-0003f0', { strictness: 'closed', valueSettings: { 'mlv:c-0009a2': { json: { name: 'tv' } } } }, 'a', ownGeometry.modified);
imported = (await store.modelJson('cv')).raw.vocabularies;
ok('an imported vocabulary\'s record holds its settings, and the clash goes', imported['mlv:c-0003f0'].strictness === 'closed' && imported['mlv:c-0003f0'].values.length === 2
&& !(await problemsNow()).length);
ok('a save answers with the record as stored, and its model entry as model.json shows it: the view\'s values with the record\'s value settings',
    canonical(settingsSaved.record.body.valueSettings) === canonical({ 'mlv:c-0009a2': { json: { name: 'tv' } } })
    && canonical(settingsSaved.entry) === canonical(imported['mlv:c-0003f0']) && settingsSaved.entry.values[1].json?.name === 'tv');
ok('and the model.json entries of the terms it names, and every term nothing holds', Object.keys(settingsSaved.terms).join() === 'mlv:c-0003f0,mlv:c-0009a1,mlv:c-0009a2'
&& canonical(settingsSaved.missing) === canonical((await store.modelJson('cv')).missing),
Object.keys(settingsSaved.terms).join());
{
    const staleCv = await refused('a stale save of an imported vocabulary is refused',
        store.saveRecord('cv', 'vocabulary', 'mlv:c-0003f0', { strictness: 'suggested' }, 'b', ownGeometry.modified), ConflictError, /changed by a/);
    ok('and carries the record as stored beside its model entry', 'valueSettings' in staleCv.current.body && canonical(staleCv.current.entry) === canonical(imported['mlv:c-0003f0']));
    const dropped = await store.deleteRecord('cv', 'vocabulary', 'mlv:c-0003f0', settingsSaved.record.modified);
    const shown = (await store.modelJson('cv')).raw.vocabularies['mlv:c-0003f0'];
    ok('deleting an imported vocabulary\'s record answers with what model.json still shows: the view\'s values, its settings the defaults',
        canonical(dropped.entry) === canonical(shown) && dropped.entry.strictness === 'suggested' && dropped.entry.values.length === 2);
    const spare = await store.saveRecord('cv', 'datatype', datatypeId, datatype.body, 'a');
    const datatypeGone = await store.deleteRecord('cv', 'datatype', datatypeId, spare.record.modified);
    ok('deleting a record model.json shows only as stored answers with no entry', spare.entry !== null && datatypeGone.entry === null && !Object.keys(datatypeGone.terms).length);
    const edge = await store.createEdge('cv', { domain: assetId, range: 'mlv:c-000035', forward: { verb: 'local:for' } }, 'a');
    ok('an edge\'s entry carries its id, as model.json lists it', edge.entry.id === edge.key && edge.entry.domain === assetId && !(edge.key in edge.terms));
    const versionNow = await store.getRecord('cv', 'version', 'cv');
    const versionSaved = await store.saveRecord('cv', 'version', 'cv', versionNow.body, 'a', versionNow.modified);
    ok('the Version\'s entry carries its id', versionSaved.entry.id === 'cv' && versionSaved.entry.vocabularyView === VIEW);
    await store.deleteRecord('cv', 'edge', edge.key, edge.record.modified);
    await store.saveRecord('cv', 'vocabulary', 'mlv:c-0003f0', { strictness: 'closed' }, 'a');
}
await store.saveRecord('cv', 'vocabulary', 'mlv:c-0009a4', { strictness: 'closed' }, 'a');
ok('a record of settings the view does not hold is listed, and given no values', (await problemsNow()).some((one) => /^vocabulary mlv:c-0009a4: holds settings and no values, and the view omc-cv does not hold it/.test(one))
&& (await store.modelJson('cv')).raw.vocabularies['mlv:c-0009a4'].values.length === 0);
await store.deleteRecord('cv', 'vocabulary', 'mlv:c-0009a4', (await store.getRecord('cv', 'vocabulary', 'mlv:c-0009a4')).modified);
await viewNamed('nowhere');
ok('a view that cannot be read is listed', (await problemsNow()).some((one) => /^version: its vocabulary view nowhere could not be read/.test(one)));
await viewNamed(VIEW);
const beforeFreezing = (await store.modelJson('cv')).raw.vocabularies;
const cvRecord = await store.getRecord('cv', 'version', 'cv');
await store.saveRecord('cv', 'version', 'cv', { ...cvRecord.body, frozen: true }, 'a', cvRecord.modified);
const frozenCv = await store.getRecord('cv', 'version', 'cv');
const afterFreezing = (await store.modelJson('cv')).raw.vocabularies;
ok('freezing a Version copies each imported vocabulary\'s values into its record and stops it naming the view',
    frozenCv.body.frozen && !('vocabularyView' in frozenCv.body)
    && (await store.getRecord('cv', 'vocabulary', 'mlv:c-0009a0')).body.values.length === 1
    && (await store.getRecord('cv', 'vocabulary', 'mlv:c-0003f0')).body.strictness === 'closed');
ok('so it holds the same values, none of them imported any more', Object.values(afterFreezing).every((one) => !one.imported)
&& canonical(Object.fromEntries(Object.entries(beforeFreezing).map(([id, { imported: _gone, ...one }]) => [id, one]))) === canonical(afterFreezing));

// ---- merging a fork into its parent ----

// A fork of its own, and three records: one changed in the fork, one in the parent, one in both.
await store.createVersion({ id: 'work', label: 'Work', forkedFrom: version }, 'a');
const [inFork, inParent, inBoth] = (await store.listRecords(version, 'class')).map((one) => one.key).filter((key) => key !== assetId).slice(0, 3);
const touch = (async (on, key, body) => {
    const was = await store.getRecord(on, 'class', key);
    return store.saveRecord(on, 'class', key, body(was.body), 'a', was.modified);
});
await touch('work', inFork, (body) => ({ ...body, deprecated: true }));
await touch(version, inParent, (body) => ({ ...body, deprecated: true }));
const plan = await store.mergePlan('work');
ok('a merge takes what changed in the fork only, and keeps what changed in the parent only',
    plan.into === version && plan.taken.map((one) => one.key).join() === inFork && plan.kept.map((one) => one.key).join() === inParent && !plan.conflicts.length);
await touch('work', inBoth, (body) => ({ ...body, rank: 99 }));
await touch(version, inBoth, (body) => ({ ...body, deprecated: true }));
const withConflict = await store.mergePlan('work');
ok('a record changed in both is a conflict, with the base and each side', withConflict.conflicts.length === 1 && withConflict.conflicts[0].key === inBoth
&& withConflict.conflicts[0].parent.deprecated === true && withConflict.conflicts[0].fork.rank === 99 && !withConflict.conflicts[0].base.deprecated);
await refused('a merge waits for every conflict to be settled', store.merge('work', {}, 'a'), ValidationError, /changed in both/);
const merged = await store.merge('work', { [`class|${inBoth}`]: 'fork' }, 'a');
const parentAfter = (await store.modelJson(version)).raw;
ok('merging writes the fork\'s changes and the side chosen into the parent, and keeps the parent\'s own, and reports',
    merged.into === version && merged.merged === 2 && parentAfter.classes[inFork].deprecated === true && parentAfter.classes[inParent].deprecated === true
    && parentAfter.classes[inBoth].rank === 99 && !parentAfter.classes[inBoth].deprecated && Array.isArray(merged.introduced));
const again = await store.mergePlan('work');
ok('and the fork carries on level with its parent, the parent\'s own change taken too, so nothing is left to merge',
    !again.taken.length && !again.kept.length && !again.conflicts.length && (await store.modelJson('work')).raw.classes[inParent].deprecated === true
    && (await store.getRecord('work', 'version', 'work')).body.label === 'Work');
const forkFiles = await store.snapshot('work');
ok('a fork\'s snapshot carries its base', Boolean(forkFiles[`${BASE_FOLDER}version.json`]) && JSON.parse(forkFiles[`${BASE_FOLDER}version.json`]).key === version);
baseCollection.docs.clear();
await refused('a fork with no base is not merged', store.mergePlan('work'), ValidationError, /no base/);
await store.loadSnapshot(forkFiles, { replace: true }, 'a');
ok('loading a fork\'s snapshot keeps its base again', !(await store.mergePlan('work')).conflicts.length);

console.log(`model store: ${checked} checks pass`);
