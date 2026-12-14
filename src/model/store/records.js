/**
 * A Version as stored: one record per Version setting, class, property, Controlled Vocabulary, verb, edge
 * and term it holds, each keyed by Version and id. model.json is assembled from them.
 *
 * - `version`: the Version's own settings (label, forkedFrom, frozen, its root Entity, and each
 *   serialization's block), keyed by the Version id.
 * - `class`, `property`, `vocabulary`, `datatype`, `verb`: keyed by term id, the body as model.json holds it.
 * - `edge`: keyed by the edge id, the body without it.
 * - `term`: keyed by term id, `{label, definition, status?}`. A local term (`local:…`), which the
 *   vocabulary does not hold; or a copy of a vocabulary term, made when the Version is frozen and kept
 *   by its forks, which then stands in for the vocabulary's. Every other term is read from the
 *   vocabulary when model.json is assembled.
 *
 * Pure: nothing here reads or writes a database.
 *
 * @module model/store/records
 */

import { classIdOf, classType, datatypeIdOf, datatypeType } from '../openModel.js';
import { on } from '../serializations/findings.js';
import { TERM_ID, isLocal, termEntry } from '../terms.js';

export const KINDS = ['version', 'class', 'property', 'vocabulary', 'datatype', 'verb', 'edge', 'term'];

/** The model.json section each kind fills, for the kinds keyed into one. */
export const SECTION = {
    class: 'classes', property: 'properties', vocabulary: 'vocabularies', datatype: 'datatypes', verb: 'verbs', term: 'terms',
};

export const MODEL_FORMAT = 1;

/** A record's `_id`: unique across Versions. */
export const recordId = ((version, kind, key) => `${version}|${kind}|${key}`);

/** A record, with its `_id`. */
export const record = ((version, kind, key, body) => ({ _id: recordId(version, kind, key), version, kind, key, body }));

/**
 * Split a model.json into records.
 *
 * @param {object} raw - A model.json
 * @returns {Array<object>} Records, without stamps
 */
export function toRecords(raw) {
    const version = raw.version.id;
    const { id: _id, ...settings } = raw.version;
    return [
        record(version, 'version', version, settings),
        ...['class', 'property', 'vocabulary', 'datatype', 'verb'].flatMap((kind) => Object.entries(raw[SECTION[kind]] ?? {})
            .map(([key, body]) => record(version, kind, key, body))),
        ...raw.edges.map(({ id, ...body }) => record(version, 'edge', id, body)),
        ...Object.entries(raw.terms).filter(([key]) => raw.version.frozen || isLocal(key))
            .map(([key, body]) => record(version, 'term', key, body)),
    ];
}

/**
 * Every term id a model refers to, in its keys and its values, a property type's included. An
 * edge's own id is the Edge Editor's, not a term's.
 *
 * @param {object} raw - A model.json, its `terms` ignored
 * @returns {Set<string>}
 */
export function termIdsIn(raw) {
    const ids = new Set();
    const take = ((text) => {
        const id = classIdOf(text) ?? datatypeIdOf(text) ?? text;
        if (TERM_ID.test(id)) ids.add(id);
    });
    const walk = ((value) => {
        if (typeof value === 'string') take(value);
        else if (Array.isArray(value)) value.forEach(walk);
        else if (value && typeof value === 'object') {
            Object.entries(value).forEach(([key, inner]) => {
                take(key);
                walk(inner);
            });
        }
    });
    walk({ ...raw, terms: null, edges: raw.edges.map(({ id: _id, ...edge }) => edge) });
    return ids;
}

/**
 * A record's model entry in an assembled model.json (null when it shows none), the model.json
 * entries of the terms it names, and every term the model names that nothing holds.
 *
 * @param {{raw: object, missing: string[]}} assembledModel - As `fromRecords` gives it
 * @param {string} kind
 * @param {string} key
 * @returns {{entry: object|null, terms: Object<string, object>, missing: string[]}}
 */
export function entryOf({ raw, missing }, kind, key) {
    let entry;
    if (kind === 'version') entry = raw.version;
    else if (kind === 'edge') entry = raw.edges.find((one) => one.id === key) ?? null;
    else entry = raw[SECTION[kind]]?.[key] ?? null;
    const named = entry
        ? [...termIdsIn({ edges: kind === 'edge' ? [entry] : [], named: [SECTION[kind] ? key : null, kind === 'edge' ? null : entry] })]
        : [];
    return {
        entry,
        terms: Object.fromEntries(named.filter((id) => raw.terms[id]).map((id) => [id, raw.terms[id]])),
        missing,
    };
}

const byKey = ((a, b) => Number(a.key > b.key) - Number(a.key < b.key));

/**
 * Assemble a model.json from a Version's records and the vocabulary terms they name.
 *
 * Sections are in id order. A term's `term` record, when it has one, stands in for the vocabulary's.
 * A term neither holds is left out and listed, so the model check reports where it is used.
 *
 * A vocabulary the Version's view holds is imported: its values are the view's, beside whatever
 * settings its record holds, and it is marked `imported`. What cannot be assembled as the records
 * say is listed in `problems`: a view that could not be read, a vocabulary record holding values the
 * view's replace, and one holding only settings that the view does not hold (given no values).
 *
 * @param {Array<object>} records - Every record of one Version
 * @param {Map<string, object>} vocabTerms - Vocabulary terms by id; may hold more than are used
 * @param {{viewId?: string, vocabularies?: Object<string, Array<object>>, failed?: string}} [imported] - What the
 *   Version's view holds, by vocabulary id, or why it could not be read
 * @returns {{raw: object, missing: string[], problems: Array<{where: string, about: Array<object>, message: string}>}}
 */
export function fromRecords(records, vocabTerms, imported = {}) {
    const versionRecord = records.find((one) => one.kind === 'version');
    if (!versionRecord) throw new Error('These records hold no version record');
    const sorted = [...records].sort(byKey);
    const section = ((kind) => Object.fromEntries(sorted.filter((one) => one.kind === kind).map((one) => [one.key, one.body])));
    const raw = {
        $comment: `Assembled from the records of Version ${versionRecord.key}. Ids starting local: are local terms.`,
        modelFormat: MODEL_FORMAT,
        version: { id: versionRecord.key, ...versionRecord.body },
        terms: {},
        classes: section('class'),
        properties: section('property'),
        vocabularies: section('vocabulary'),
        datatypes: section('datatype'),
        verbs: section('verb'),
        edges: sorted.filter((one) => one.kind === 'edge').map((one) => ({ id: one.key, ...one.body })),
        rules: [],
    };
    const problems = [];
    const { viewId, vocabularies: fromView = {}, failed } = imported;
    if (failed) problems.push({ ...on('version'), message: `its vocabulary view ${viewId} could not be read: ${failed}` });
    Object.entries(fromView).forEach(([id, values]) => {
        const { values: own, valueSettings = {}, ...settings } = raw.vocabularies[id] ?? {};
        if (own) problems.push({ ...on('vocabulary', id), message: `holds values of its own, but the view ${viewId} holds it too, and the view's are used: take them out, or take it out of the view` });
        raw.vocabularies[id] = {
            strictness: 'suggested', ...settings, values: values.map((value) => ({ ...value, ...valueSettings[value.term] })), imported: true,
        };
    });
    Object.entries(raw.vocabularies).filter(([, one]) => !one.values).forEach(([id, one]) => {
        problems.push({ ...on('vocabulary', id), message: `holds settings and no values, and ${viewId ? `the view ${viewId} does not hold it` : 'the Version imports from no view'}` });
        raw.vocabularies[id] = { ...one, values: [] };
    });
    raw.vocabularies = Object.fromEntries(Object.entries(raw.vocabularies).sort(([a], [b]) => (a < b ? -1 : 1)));
    const local = section('term');
    const missing = [];
    [...termIdsIn(raw)].sort().forEach((id) => {
        if (local[id]) raw.terms[id] = local[id];
        else if (vocabTerms.has(id)) raw.terms[id] = termEntry(vocabTerms.get(id));
        else missing.push(id);
    });
    return { raw, missing, problems };
}

/**
 * model.json for each of several sets of records, the vocabulary terms they name read once, and the
 * Controlled Vocabularies each Version's view holds read for a Version that is not frozen. A frozen
 * Version reads nothing from the vocabulary, and a term a Version holds as a record is not read.
 *
 * @param {Array<Array<object>>} lists - Each every record of one Version
 * @param {function(string[]): Promise<Map<string, object>>} vocabTerms - Vocabulary terms by id
 * @param {function(string): Promise<Object<string, Array<object>>>} viewVocabularies - A view's vocabularies by id
 * @returns {Promise<Array<{raw: object, missing: string[], problems: Array<object>}>>} One for each list, in order
 */
export async function assembleFrom(lists, vocabTerms, viewVocabularies) {
    const imports = await Promise.all(lists.map(async (list) => {
        const { frozen, vocabularyView: viewId } = list.find((one) => one.kind === 'version')?.body ?? {};
        if (frozen || !viewId) return {};
        try {
            return { viewId, vocabularies: await viewVocabularies(viewId) };
        } catch (err) {
            return { viewId, failed: err.message };
        }
    }));
    const named = new Set(lists.flatMap((list, at) => {
        if (list.find((one) => one.kind === 'version')?.body.frozen) return [];
        const held = new Set(list.filter((one) => one.kind === 'term').map((one) => one.key));
        return [...termIdsIn(fromRecords(list, new Map(), imports[at]).raw)].filter((id) => !held.has(id) && !isLocal(id));
    }));
    const terms = await vocabTerms([...named]);
    return lists.map((list, at) => fromRecords(list, terms, imports[at]));
}

/** JSON with object keys sorted, so two equal bodies give one string whatever order they were written in. */
export const canonical = ((value) => JSON.stringify(value, (_, inner) => (inner && typeof inner === 'object' && !Array.isArray(inner)
    ? Object.fromEntries(Object.keys(inner).sort().map((key) => [key, inner[key]]))
    : inner)));

// ---------------------------------------------------------------------------
// Snapshot files
// ---------------------------------------------------------------------------

/** The snapshot file each kind is written to. */
export const SNAPSHOT_FILES = {
    version: 'version.json',
    class: 'classes.jsonl',
    property: 'properties.jsonl',
    vocabulary: 'vocabularies.jsonl',
    datatype: 'datatypes.jsonl',
    verb: 'verbs.jsonl',
    edge: 'edges.jsonl',
    term: 'terms.jsonl',
};

/** What a record keeps in a snapshot: everything but the parts its file and Version already say. */
const snapshotEntry = ((one) => ({
    key: one.key, body: one.body, ...(one.modified ? { modified: one.modified, modifiedBy: one.modifiedBy } : {}),
}));

/**
 * A Version's records as snapshot files: `version.json`, and one `.jsonl` per kind with one record per
 * line in id order, so a diff shows exactly which records changed.
 *
 * @param {Array<object>} records - Every record of one Version
 * @returns {Object<string, string>} File name → contents
 */
export function toSnapshot(records) {
    const sorted = [...records].sort(byKey);
    return Object.fromEntries(Object.entries(SNAPSHOT_FILES).map(([kind, name]) => {
        const entries = sorted.filter((one) => one.kind === kind).map(snapshotEntry);
        const text = kind === 'version'
            ? `${JSON.stringify(entries[0] ?? null, null, 2)}\n`
            : entries.map((entry) => `${JSON.stringify(entry)}\n`).join('');
        return [name, text];
    }));
}

/**
 * Records from snapshot files.
 *
 * @param {Object<string, string>} files - File name → contents, as `toSnapshot` writes them
 * @returns {Array<object>}
 * @throws {Error} When `version.json` is missing or a line of a file is not JSON
 */
export function fromSnapshot(files) {
    if (!files[SNAPSHOT_FILES.version]) throw new Error(`A snapshot needs ${SNAPSHOT_FILES.version}`);
    const versionEntry = JSON.parse(files[SNAPSHOT_FILES.version]);
    const version = versionEntry.key;
    const withStamps = ((kind, entry) => ({
        ...record(version, kind, entry.key, entry.body),
        ...(entry.modified ? { modified: entry.modified, modifiedBy: entry.modifiedBy } : {}),
    }));
    return [
        withStamps('version', versionEntry),
        ...Object.entries(SNAPSHOT_FILES).filter(([kind]) => kind !== 'version').flatMap(([kind, name]) => (files[name] ?? '')
            .split('\n').filter((text) => text.trim())
            .map((text, at) => {
                try {
                    return withStamps(kind, JSON.parse(text));
                } catch {
                    throw new Error(`${name} line ${at + 1} is not JSON`);
                }
            })),
    ];
}

// ---------------------------------------------------------------------------
// Between Versions, and renaming a term
// ---------------------------------------------------------------------------

/**
 * What changed from one Version's records to another's, matched by kind and key. The version records
 * themselves are compared too.
 *
 * @param {Array<object>} from
 * @param {Array<object>} to
 * @returns {Array<{kind: string, key: string, change: 'added'|'removed'|'changed', from?: object, to?: object}>}
 */
export function diffRecords(from, to) {
    const keyOf = ((one) => (one.kind === 'version' ? 'version' : `${one.kind}|${one.key}`));
    const before = new Map(from.map((one) => [keyOf(one), one]));
    const after = new Map(to.map((one) => [keyOf(one), one]));
    const changes = [];
    after.forEach((one, at) => {
        const was = before.get(at);
        if (!was) changes.push({ kind: one.kind, key: one.key, change: 'added', to: one.body });
        else if (canonical(was.body) !== canonical(one.body)) changes.push({ kind: one.kind, key: one.key, change: 'changed', from: was.body, to: one.body });
    });
    before.forEach((one, at) => {
        if (!after.has(at)) changes.push({ kind: one.kind, key: one.key, change: 'removed', from: one.body });
    });
    return changes.sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || byKey(a, b));
}

/**
 * Records with one term id replaced by another everywhere it appears, as a key or a value: for a
 * local term once the vocabulary holds it, or a term the Version makes its own local term. The
 * replaced term's own `term` record goes; a local term replacing it is held already.
 *
 * @param {Array<object>} records - Every record of one Version
 * @param {string} from - e.g. `local:assetGroup`
 * @param {string} to - e.g. `mlv:c-0005b0`
 * @returns {{records: Array<object>, changed: Array<object>, removed: Array<object>}} All records after
 *   the change, the ones whose body or key changed, and the ones that went
 */
export function reidentify(records, from, to) {
    const swaps = new Map([[from, to], [classType(from), classType(to)], [datatypeType(from), datatypeType(to)]]);
    const swap = ((text) => swaps.get(text) ?? text);
    const rewrite = ((value) => {
        if (typeof value === 'string') return swap(value);
        if (Array.isArray(value)) return value.map(rewrite);
        if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, inner]) => [swap(key), rewrite(inner)]));
        return value;
    });
    const removed = [];
    const changed = [];
    const after = records.flatMap((one) => {
        if (one.kind === 'term' && one.key === from) {
            removed.push(one);
            return [];
        }
        const key = one.kind === 'edge' || one.kind === 'version' ? one.key : swap(one.key);
        const body = rewrite(one.body);
        if (key === one.key && canonical(body) === canonical(one.body)) return [one];
        const next = { ...one, ...record(one.version, one.kind, key, body) };
        changed.push({ was: one, now: next });
        return [next];
    });
    return { records: after, changed, removed };
}
