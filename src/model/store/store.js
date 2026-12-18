/**
 * The meta-model's record store: each Version's records, read and written one at a time, with
 * model.json assembled from them on request.
 *
 * - **A save is refused** when it was built on a copy someone has since changed (`ConflictError`,
 *   carrying the record as it now stands), when its Version is frozen, or when it breaks the shape of
 *   model.json (`ValidationError`). Updating or deleting a record must send the modified time it read.
 * - **A save is not refused for breaking a model rule.** An edit passes through states the model
 *   check would refuse, as a rearrangement of the vocabulary does; a Build refuses them instead. A
 *   save answers with the findings it introduced and the ones it resolved.
 * - **A write to one record answers with its model entry** as model.json now shows it, the entries of
 *   the terms it names and every term nothing holds, so a caller never assembles one itself: a save,
 *   a new edge, a delete, and a refusal as stale. A write to many records is read back whole.
 *
 * - **A Version imports Controlled Vocabularies** from the view it names (`vocabularyView`), read
 *   each time model.json is assembled while it is edited. An imported vocabulary's record holds only
 *   its settings, so a save giving it values is refused.
 * - **A Version's documents may cite its Dictionaries' terms** (`dictionaries`), which a Build's docs
 *   tables carry beside the terms the model names, read from the vocabulary at each Build.
 * - **Freezing a Version copies what it reads into its records**: each term it names, each member of
 *   its Dictionaries, and the view's vocabulary values, and it stops naming the view. Nothing it
 *   builds then changes when the vocabulary does, and nothing in it can be written again: freezing is
 *   final (ADR-0006). Its forks
 *   keep the copies; a Patch takes the vocabulary's later wording of a term only when asked
 *   (`takeTerms`), and deleting a copy makes a fork read that term live.
 * - **A fork keeps its base**, its parent's records as they were when it was made, in a collection of
 *   its own and in its snapshot's `base/` folder. A fork merges into its parent record by record
 *   against that base (ADR-0007), and its base is then the merged parent.
 *
 * The collection, the vocabulary and the views are passed in, so the store can be run against an
 * in-memory collection.
 *
 * @module model/store/store
 */

import { ConflictError, ValidationError } from '../../concurrency.js';
import {
    BUILD_KINDS, makeBuild, plannedOutputs, publicationRefusals,
} from '../build/build.js';
import { checkModel, checkShape } from '../check.js';
import { formatSchema, withRowListsInStep } from '../format.js';
import { doubledBy, openModel } from '../openModel.js';
import { openDocs } from '../serializations/docs/openDocs.js';
import { serializationNamed } from '../serializations/index.js';
import { isLocal, termEntry } from '../terms.js';

import {
    KINDS, SECTION, assembleFrom, canonical, diffRecords, entryOf, fromRecords, fromSnapshot, record, recordId, reidentify, termIdsIn, toSnapshot,
} from './records.js';

const VERSION_ID = new RegExp(formatSchema().$defs.versionId.pattern);
/** The kinds of record whose term the editor replaces. */
const RENAMED_KINDS = ['class', 'property', 'vocabulary', 'datatype'];
/** How many keys a create tries before it gives up on a race. */
const CREATE_ATTEMPTS = 5;
/** An edge's key, its number captured. */
const EDGE_KEY = new RegExp(formatSchema().$defs.edgeId.pattern);
/** The key of the edge numbered `n`. */
const edgeKey = ((n) => `edge:${n}`);
/** The highest number an edge among `records` has, 0 for none. */
const highestEdge = ((records) => Math.max(0, ...records.filter((one) => one.kind === 'edge').map((one) => Number(EDGE_KEY.exec(one.key)?.[1] ?? 0))));
/** Compares Version ids as people read them: `v3.10` after `v3.9`. */
const byVersionId = new Intl.Collator(undefined, { numeric: true }).compare;
/** Where a fork's base is kept among its snapshot files. */
export const BASE_FOLDER = 'base/';
const findingKey = ((f) => `${f.severity}|${f.where}|${f.message}`);

/**
 * @param {object} deps
 * @param {function(): object} deps.records - The records collection (Mongo's interface: find,
 *   findOne, insertOne, insertMany, replaceOne, deleteOne, deleteMany)
 * @param {function(string[]): Promise<Map<string, object>>} deps.vocabTerms - Vocabulary terms by id
 * @param {function(string[]): Promise<Map<string, object>>} [deps.dictionaryTerms] - The vocabulary
 *   terms in any of some Dictionaries, by id; without it a Version naming Dictionaries cannot be built
 *   or frozen
 * @param {function(string): Promise<Object<string, Array<object>>>} [deps.viewVocabularies] - The Controlled
 *   Vocabularies a view holds, by id (`viewVocabularies.js`); without it a view cannot be read
 * @returns {object} The store
 */
export function modelStore({
    records, vocabTerms, bases,
    dictionaryTerms = (async () => { throw new Error('Dictionaries are not read here'); }),
    viewVocabularies = (async () => { throw new Error('views are not read here'); }),
}) {
    const stamp = ((one, actor) => ({ ...one, modified: new Date().toISOString(), modifiedBy: actor ?? 'unknown' }));

    /** Every record of a Version, in one read, or a refusal naming it. */
    const needRecords = (async (version) => {
        const list = await records().find({ version }).toArray();
        if (!list.some((one) => one.kind === 'version')) throw new ValidationError([`No Version ${version}`]);
        return list;
    });
    /** The Version's own record among its records. */
    const versionOf = ((list) => list.find((one) => one.kind === 'version'));

    /** A fork's base, as records of its parent, or null where it keeps none. */
    const baseOf = (async (fork) => {
        const list = await bases().find({ fork }).toArray();
        return list.length ? list.map(({ fork: _fork, ...one }) => one) : null;
    });
    /** Keep a fork's base: its parent's records as given. */
    const keepBase = (async (fork, list) => {
        await bases().deleteMany({ fork });
        if (list.length) await bases().insertMany(list.map((one) => ({ ...one, _id: `${fork}|${one.kind}|${one.key}`, fork })));
    });

    /** model.json for each set of records, with the terms each names that nothing holds and what could not be assembled. */
    const assembled = ((...lists) => assembleFrom(lists, vocabTerms, viewVocabularies));

    const findingsOf = ((raw) => checkModel(openModel(raw)));

    /**
     * The terms a Version's documents may cite that its model does not name: the members of the
     * Dictionaries it names, read from the vocabulary now unless it is frozen, each copy it holds
     * standing in for the vocabulary's.
     *
     * @param {Array<object>} held - Every record of the Version
     * @param {object} raw - Its model.json
     * @returns {Promise<Object<string, {label: string, definition: string, status?: string}>>} By id, in id order
     */
    const docTermsOf = (async (held, raw) => {
        const { frozen, dictionaries } = versionOf(held).body;
        const live = frozen || !dictionaries ? new Map() : await dictionaryTerms(dictionaries);
        const found = new Map([...live].map(([id, term]) => [id, termEntry(term)]));
        held.filter((one) => one.kind === 'term').forEach((one) => found.set(one.key, one.body));
        return Object.fromEntries([...found].filter(([id]) => !raw.terms[id]).sort(([a], [b]) => (a < b ? -1 : 1)));
    });

    /**
     * What a change to a Version's records does to its findings; refused if it breaks model.json's
     * shape. With no `before`, every finding is introduced. Given the `{kind, key}` written, the answer
     * also carries its model entry and terms as now assembled (`entryOf`), and so does each record in
     * `also`, under `also`.
     */
    const judge = (async (before, after, written, also = []) => {
        const [now, was] = await assembled(after, ...(before ? [before] : []));
        const shape = checkShape(now.raw);
        if (shape.length) throw new ValidationError(shape.map((f) => `${f.where} ${f.message}`));
        const wasFindings = was ? findingsOf(was.raw) : [];
        const nowFindings = findingsOf(now.raw);
        const wasKeys = new Set(wasFindings.map(findingKey));
        const nowKeys = new Set(nowFindings.map(findingKey));
        return {
            introduced: nowFindings.filter((f) => !wasKeys.has(findingKey(f))),
            resolved: wasFindings.filter((f) => !nowKeys.has(findingKey(f))),
            ...(written ? entryOf(now, written.kind, written.key) : {}),
            ...(also.length ? { also: also.map(({ kind, key }) => ({ kind, key, ...entryOf(now, kind, key) })) } : {}),
        };
    });

    /**
     * The edge records a class's save brings with it: a new edge for each link through its rows that
     * no edge records, taking the inverse the row's other edges agree on, and the edges recording a
     * link through its rows that goes. An edge whose other end is a row too stays, since that row
     * still holds it.
     *
     * @returns {Promise<{added: object[], gone: object[]}>} Edge records to insert, and to delete
     */
    const edgesFollowing = (async (before, next, actor) => {
        const [now, was] = (await assembled([...before.filter((one) => one._id !== next._id), next], before)).map(({ raw }) => openModel(raw));
        const has = new Set(now.everyLink().map(now.linkKey));
        let last = highestEdge(before);
        /** The verb a new edge for a row takes: the one every edge recording the row has as its inverse. */
        const inverseOf = ((link) => {
            const inverses = now.rowInverses(link.owner, link.property);
            return inverses.length === 1 && !['', 'path'].includes(inverses[0]) ? inverses[0] : null;
        });
        const making = new Map(now.unrecordedLinks().filter((link) => link.owners.includes(next.key)).map((link) => [now.linkKey(link), link]));
        const added = [...making.values()].map((link) => {
            last += 1;
            const inverse = inverseOf(link);
            return stamp(record(next.version, 'edge', edgeKey(last), {
                domain: link.holder, range: link.target, forward: { path: link.path }, ...(inverse ? { reverse: { verb: inverse } } : {}),
            }), actor);
        });
        const goneKeys = new Set(was.intrinsicLinks(next.key).filter((link) => !has.has(was.linkKey(link)))
            .flatMap((link) => was.linkEdges(link).filter((edge) => was.recordedLinks(edge)
                .some((one) => was.linkKey(one) === was.linkKey(link) && one.inverse !== 'path')))
            .map((edge) => edge.id));
        return { added, gone: before.filter((one) => one.kind === 'edge' && goneKeys.has(one.key)) };
    });

    /** Refuse a write that matched nothing: gone, or changed by someone else, whose record comes back with its model entry. */
    const refuseStale = (async (id, what) => {
        const current = await records().findOne({ _id: id });
        if (!current) throw new ValidationError([`No such ${what}`]);
        const [now] = await assembled(await needRecords(current.version));
        throw new ConflictError(`This ${what} was changed by ${current.modifiedBy ?? 'someone else'} while you were editing it.`, {
            ...current, ...entryOf(now, current.kind, current.key),
        });
    });

    const describe = ((kind, key) => ({ version: `Version ${key}`, edge: key }[kind] ?? `${kind} ${key}`));

    /** Write records as a change produced them, each only as it was read; one changed since is refused as stale. */
    const writeChanged = (async (changed) => {
        for (const { was, now } of changed) {
            if (was) {
                const written = await records().replaceOne({ _id: was._id, modified: was.modified }, now);
                if (!written.matchedCount) await refuseStale(was._id, describe(was.kind, was.key));
            } else {
                await records().insertOne(now);
            }
        }
    });

    /**
     * Freeze a Version: each term it names, and each member of the Dictionaries it names, that it does
     * not hold yet, as the vocabulary now gives it, becomes a `term` record; each imported vocabulary's
     * values, as the view now gives them, go into its record beside its settings; and the Version stops
     * naming the view.
     */
    const freeze = (async (before, raw, body, actor, expected) => {
        const versionRecord = versionOf(before);
        if (versionRecord.modified !== expected) await refuseStale(versionRecord._id, describe('version', versionRecord.key));
        const { vocabularyView: _view, ...frozen } = body;
        const version = versionRecord.key;
        const copies = Object.entries(raw.vocabularies).filter(([, one]) => one.imported).map(([id, { imported: _imported, ...one }]) => ({
            was: before.find((rec) => rec._id === recordId(version, 'vocabulary', id)) ?? null,
            now: stamp(record(version, 'vocabulary', id, one), actor),
        }));
        const held = new Set(before.filter((one) => one.kind === 'term').map((one) => one.key));
        const terms = Object.entries({ ...raw.terms, ...(await docTermsOf(before, raw)) }).filter(([id]) => !held.has(id))
            .map(([id, entry]) => ({ was: null, now: stamp(record(version, 'term', id, entry), actor) }));
        const next = stamp(record(version, 'version', version, frozen), actor);
        const changed = [{ was: versionRecord, now: next }, ...copies, ...terms];
        const replaced = new Set(changed.map(({ now }) => now._id));
        const verdict = await judge(before, [...before.filter((one) => !replaced.has(one._id)), ...changed.map(({ now }) => now)], next);
        await writeChanged(changed);
        return { record: next, ...verdict };
    });

    /** What a Version's own record says of itself, apart from what a merge may change. */
    const versionOwn = (({ label, forkedFrom, frozen }) => ({ label, forkedFrom, frozen }));
    /** A record as a merge compares it: its body, a Version's own record without what is its own alone. */
    const comparable = ((one) => {
        if (!one) return null;
        if (one.kind !== 'version') return canonical(one.body);
        const { label: _label, forkedFrom: _forkedFrom, frozen: _frozen, ...rest } = one.body;
        return canonical(rest);
    });
    /** Records by `kind|key`, a Version's own record under `version|`. */
    const byRecordKey = ((list) => new Map(list.map((one) => [one.kind === 'version' ? 'version|' : `${one.kind}|${one.key}`, one])));

    /**
     * @typedef {object} MergePlan
     * @property {string} fork
     * @property {string} into - The parent
     * @property {Array<{kind: string, key: string, change: string}>} taken - Changed in the fork only
     * @property {Array<{kind: string, key: string, change: string}>} kept - Changed in the parent only
     * @property {Array<{kind: string, key: string, base: object|null, fork: object|null, parent: object|null}>} conflicts
     */

    /** A fork, its parent and its base, compared record by record; refused where they cannot be merged. */
    const mergeSides = (async (fork) => {
        const forkRecords = await needRecords(fork);
        const into = versionOf(forkRecords).body.forkedFrom;
        if (!into) throw new ValidationError([`Version ${fork} is no fork`]);
        const parentRecords = await needRecords(into);
        if (versionOf(parentRecords).body.frozen) throw new ValidationError([`Version ${into} is frozen; a Patch of it becomes a release of its own when frozen`]);
        const base = await baseOf(fork);
        if (!base) throw new ValidationError([`Version ${fork} keeps no base to merge against: fork ${into} again to merge`]);
        const sides = { base: byRecordKey(base), fork: byRecordKey(forkRecords), parent: byRecordKey(parentRecords) };
        const keys = [...new Set([...sides.base.keys(), ...sides.fork.keys(), ...sides.parent.keys()])].sort();
        const change = ((from, to) => (!from && 'added') || (!to && 'removed') || 'changed');
        const plan = {
            fork, into, taken: [], kept: [], conflicts: [],
        };
        keys.forEach((at) => {
            const [kind, key] = [at.slice(0, at.indexOf('|')), at.slice(at.indexOf('|') + 1) || into];
            const [b, f, p] = [sides.base, sides.fork, sides.parent].map((side) => side.get(at) ?? null);
            const [cb, cf, cp] = [b, f, p].map(comparable);
            if (cf === cp) return;
            if (cf === cb) plan.kept.push({ kind, key, change: change(b, p) });
            else if (cp === cb) plan.taken.push({ kind, key, change: change(b, f) });
            else {
                plan.conflicts.push({
                    kind, key, base: b?.body ?? null, fork: f?.body ?? null, parent: p?.body ?? null,
                });
            }
        });
        return { plan, sides };
    });

    /** Refuse a key the kind cannot hold. */
    const checkKey = ((kind, key) => {
        if (!KINDS.includes(kind)) throw new ValidationError([`${kind} is not a kind of record (${KINDS.join(', ')})`]);
        if (kind === 'version' && !VERSION_ID.test(key)) throw new ValidationError([`${key} is not a Version id`]);
    });

    return {
        /**
         * Every Version, as `{id, ...settings, modified, modifiedBy}`, in id order; the one a reader
         * takes when it names none, the last that is not a fork, carries `default: true`.
         */
        async listVersions() {
            const versions = (await records().find({ kind: 'version' }).toArray())
                .map((one) => ({ id: one.key, ...one.body, modified: one.modified, modifiedBy: one.modifiedBy }))
                .sort((a, b) => byVersionId(a.id, b.id));
            const chosen = versions.filter((one) => !one.forkedFrom).at(-1);
            return versions.map((one) => (one === chosen ? { ...one, default: true } : one));
        },

        /**
         * Create an edge under one past the highest edge number. A create that loses a race for
         * that key tries the next, a few times; a body naming its own id is refused, the key being its id.
         *
         * @param {string} version
         * @param {object} body - The edge's body
         * @param {string} actor
         * @returns {Promise<object>} As `saveRecord`, with the `key` given
         */
        async createEdge(version, body, actor) {
            if (body && typeof body === 'object' && 'id' in body) throw new ValidationError(['An edge\'s id is its key, which the service gives; send the body without one']);
            for (let attempt = 1; ; attempt += 1) {
                const key = edgeKey(highestEdge(await needRecords(version)) + 1);
                try {
                    return { key, ...(await this.saveRecord(version, 'edge', key, body, actor)) };
                } catch (err) {
                    if (!(err instanceof ConflictError) || attempt >= CREATE_ATTEMPTS) throw err;
                }
            }
        },

        /**
         * A Version's records, optionally of one kind.
         *
         * @param {string} version
         * @param {string} [kind]
         * @returns {Promise<Array<object>>}
         */
        async listRecords(version, kind) {
            const list = await needRecords(version);
            return kind ? list.filter((one) => one.kind === kind) : list;
        },

        /** One record, or null. */
        getRecord: ((version, kind, key) => records().findOne({ _id: recordId(version, kind, key) })),

        /**
         * Create a Version: a copy of another, or an empty one with the settings given. A Version whose
         * settings break model.json's shape is refused, since nothing could then be saved to it.
         *
         * @param {{id: string, label?: string, forkedFrom?: string, settings?: object}} input - `settings`
         *   is the Version record's body for an empty Version: its root Entity and each serialization's block
         * @param {string} actor
         * @returns {Promise<{version: object, copied: number}>}
         */
        async createVersion(input, actor) {
            checkKey('version', input.id ?? '');
            if (await records().findOne({ _id: recordId(input.id, 'version', input.id) })) throw new ValidationError([`Version ${input.id} exists`]);
            const label = input.label ?? input.id;
            let list;
            if (input.forkedFrom) {
                list = (await needRecords(input.forkedFrom)).map((one) => (one.kind === 'version'
                    ? record(input.id, 'version', input.id, { ...one.body, label, forkedFrom: input.forkedFrom, frozen: false })
                    : record(input.id, one.kind, one.key, one.body)));
            } else {
                list = [record(input.id, 'version', input.id, { ...input.settings, label, forkedFrom: null, frozen: false })];
            }
            await judge(null, list);
            const stamped = list.map((one) => stamp(one, actor));
            await records().insertMany(stamped);
            if (input.forkedFrom) await keepBase(input.id, await needRecords(input.forkedFrom));
            return { version: stamped.find((one) => one.kind === 'version'), copied: stamped.length - 1 };
        },

        /**
         * Create or replace one record.
         *
         * @param {string} version
         * @param {string} kind
         * @param {string} key
         * @param {object} body
         * @param {string} actor
         * @param {string} [expected] - The `modified` of the copy the caller read; required to replace
         * @returns {Promise<{record: object, introduced: Array<object>, resolved: Array<object>,
         *   entry: object|null, terms: Object<string, object>, missing: string[]}>} The record saved, the
         *   findings it changed, and its model entry with the terms it names, as `entryOf` gives them
         * @throws {ValidationError|ConflictError}
         */
        async saveRecord(version, kind, key, body, actor, expected) {
            checkKey(kind, key);
            if (kind === 'term') throw new ValidationError(['A term is the vocabulary\'s: its wording is edited in the vocabulary, never saved here']);
            if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ValidationError(['A record\'s body is an object']);
            if (kind === 'version' && key !== version) throw new ValidationError(['A Version\'s record is keyed by the Version']);
            const before = await needRecords(version);
            const versionRecord = versionOf(before);
            if (versionRecord.body.frozen) throw new ValidationError([`Version ${version} is frozen, and stays so: it is changed by a Patch, a fork of it`]);

            const id = recordId(version, kind, key);
            const was = before.find((one) => one._id === id);
            if (was && !expected) throw new ValidationError([`${describe(kind, key)} exists; send the modified time you read to replace it`]);
            if (was && was.modified !== expected) await refuseStale(id, describe(kind, key));
            if (!was && expected) throw new ValidationError([`No such ${describe(kind, key)}`]);

            if (kind === 'vocabulary' && 'imported' in body) throw new ValidationError(['imported is set when model.json is assembled, never stored']);
            const freezing = kind === 'version' && body.frozen && !versionRecord.body.frozen;
            const [current] = (kind === 'vocabulary' && body.values) || freezing ? await assembled(before) : [];
            if (kind === 'vocabulary' && body.values && current.raw.vocabularies[key]?.imported) {
                throw new ValidationError([`${describe(kind, key)} is imported from the view ${versionRecord.body.vocabularyView}: its values are edited in the Vocabulary Editor`]);
            }
            if (freezing) return freeze(before, current.raw, body, actor, expected);

            const next = stamp(record(version, kind, key, kind === 'class' ? withRowListsInStep(body) : body), actor);
            const { added, gone } = kind === 'class' ? await edgesFollowing(before, next, actor) : { added: [], gone: [] };
            const goneIds = new Set(gone.map((one) => one._id));
            const verdict = await judge(before, [...before.filter((one) => one._id !== id && !goneIds.has(one._id)), next, ...added], next, [...added, ...gone]);
            if (was) {
                const written = await records().replaceOne({ _id: id, modified: expected }, next);
                if (!written.matchedCount) await refuseStale(id, describe(kind, key));
            } else {
                try {
                    await records().insertOne(next);
                } catch (err) {
                    if (err.code === 11000) await refuseStale(id, describe(kind, key));
                    throw err;
                }
            }
            for (const edge of added) await records().insertOne(edge);
            for (const edge of gone) await records().deleteOne({ _id: edge._id, modified: edge.modified });
            const written = new Map(added.map((one) => [one.key, one]));
            return { record: next, ...verdict, ...(verdict.also ? { also: verdict.also.map((one) => ({ ...one, record: written.get(one.key) ?? null })) } : {}) };
        },

        /**
         * Delete one record. A Version's own record is not deleted this way.
         *
         * @param {string} version
         * @param {string} kind
         * @param {string} key
         * @param {string} expected - The `modified` of the copy the caller read
         * @returns {Promise<{introduced: Array<object>, resolved: Array<object>, entry: object|null,
         *   terms: Object<string, object>, missing: string[]}>} As `saveRecord`, without the record: the entry
         *   is what model.json still shows, as an imported vocabulary's settings fall back to its defaults
         * @throws {ValidationError|ConflictError}
         */
        async deleteRecord(version, kind, key, expected) {
            checkKey(kind, key);
            if (kind === 'version') throw new ValidationError(['A Version is not deleted record by record']);
            if (!expected) throw new ValidationError(['Send the modified time you read to delete it']);
            const before = await needRecords(version);
            if (versionOf(before).body.frozen) throw new ValidationError([`Version ${version} is frozen`]);
            const id = recordId(version, kind, key);
            const after = before.filter((one) => one._id !== id);
            if (kind === 'edge') {
                // An edge recording an Entity's row goes with the row, not on its own.
                const [now, was] = (await assembled(after, before)).map(({ raw }) => openModel(raw));
                const unrecorded = new Set(was.unrecordedLinks().map(was.linkKey));
                const lost = now.unrecordedLinks().filter((link) => !unrecorded.has(now.linkKey(link)));
                if (lost.length) {
                    throw new ValidationError(lost.map((link) => `${now.label(link.owner)}'s ${now.label(link.property)} row holds ${now.label(link.target)}, and this edge records it from ${now.label(link.holder)}: remove the row to remove the edge`));
                }
            }
            const verdict = await judge(before, after, { kind, key });
            const gone = await records().deleteOne({ _id: id, modified: expected });
            if (!gone.deletedCount) await refuseStale(id, describe(kind, key));
            return verdict;
        },

        /**
         * Put a vocabulary term in place of one record's term, the record of `kind`: a term the Version
         * names wrongly with the one it means, or a local term with the vocabulary term it becomes. The
         * record and every record naming it take the new term; another kind of record sharing the old
         * term keeps it, and the old term's local record goes once nothing names it. Refused where the
         * new term is already a class, vocabulary, datatype or verb (those the model refers to by term),
         * or a class has a row for each, its inherited rows counted.
         *
         * @param {string} version
         * @param {string} from - A term the Version names
         * @param {string} to - A vocabulary term
         * @param {string} kind - The kind of record whose term it is: class, property, vocabulary or datatype
         * @param {string} actor
         * @returns {Promise<{changed: number, introduced: Array<object>, resolved: Array<object>}>}
         */
        async reidentifyTerm(version, from, to, kind, actor) {
            if (from === to) throw new ValidationError([`${from} is already the term`]);
            if (!RENAMED_KINDS.includes(kind)) throw new ValidationError([`a term is replaced on a ${RENAMED_KINDS.join(', ')}, not on ${kind || 'nothing'}`]);
            const before = await needRecords(version);
            if (!termIdsIn(fromRecords(before, new Map()).raw).has(from)) throw new ValidationError([`Version ${version} names no term ${from}`]);
            if (versionOf(before).body.frozen) throw new ValidationError([`Version ${version} is frozen`]);
            if (!(await vocabTerms([to])).has(to)) throw new ValidationError([`${to} is not in the vocabulary`]);
            const [{ raw }] = await assembled(before);
            const model = openModel(raw);
            const named = ((id) => `${model.label(id)} (${id})`);
            const held = { class: raw.classes, vocabulary: raw.vocabularies, datatype: raw.datatypes }[kind];
            if (held ? !held[from] : !model.propertyIds().includes(from)) throw new ValidationError([`${named(from)} is not a ${kind} of Version ${version}`]);
            const clash = kind === 'property' ? [] : model.referencedAs(to).filter((one) => one !== kind);
            if (clash.length) {
                throw new ValidationError(clash.map((one) => `${named(to)} is already a ${one} of this Version, and the model refers to both by their term: a ${kind} needs a term of its own`));
            }
            const after = reidentify(before, from, to, kind);
            const rewritten = openModel(fromRecords(after.records, new Map()).raw);
            const doubled = doubledBy(model, rewritten, to);
            if (doubled.length) throw new ValidationError(doubled.map((id) => `${model.label(id)} has a row for ${named(from)} and for ${named(to)}: remove one first`));
            const taken = after.changed.filter(({ was, now }) => was._id !== now._id && before.some((one) => one._id === now._id));
            if (taken.length) throw new ValidationError(taken.map(({ now }) => `${named(from)} and ${named(to)} are both a ${now.kind} of this Version: delete one first`));
            const changed = after.changed.map(({ was, now }) => ({ was, now: stamp(now, actor) }));
            const verdict = await judge(before, after.records);
            // Each record is changed only as it was read; one changed since is refused as stale.
            const removeAsRead = (async (one) => {
                const gone = await records().deleteOne({ _id: one._id, modified: one.modified });
                if (!gone.deletedCount) await refuseStale(one._id, describe(one.kind, one.key));
            });
            for (const { was, now } of changed) {
                if (!was) {
                    await records().insertOne(now);
                } else if (was._id === now._id) {
                    const written = await records().replaceOne({ _id: was._id, modified: was.modified }, now);
                    if (!written.matchedCount) await refuseStale(was._id, describe(was.kind, was.key));
                } else {
                    await removeAsRead(was);
                    await records().insertOne(now);
                }
            }
            for (const one of after.removed) await removeAsRead(one);
            return { changed: changed.length, ...verdict };
        },

        /**
         * model.json for a Version, with the terms it names that neither the vocabulary nor a local term holds.
         *
         * @param {string} version
         * @returns {Promise<{raw: object, missing: string[], problems: Array<{where: string, about: Array<object>, message: string}>}>}
         */
        async modelJson(version) {
            const [one] = await assembled(await needRecords(version));
            return one;
        },

        /**
         * One record as a serialization writes it, or, with no kind, every name it gives the Version's records.
         *
         * @param {string} version
         * @param {string} name - A serialization's name (`serializations/index.js`)
         * @param {string} [kind] - `version`, `class`, `property`, `vocabulary` or `datatype`
         * @param {string} [key]
         * @returns {Promise<object>}
         */
        async serialization(version, name, kind, key) {
            const serialization = serializationNamed(name);
            if (!serialization) throw new ValidationError([`${name} is not a serialization`]);
            const { raw } = await this.modelJson(version);
            const model = openModel(raw);
            if (!kind) return serialization.names(model);
            // A property a row uses is the Version's whether or not it has a record of its own.
            const exists = (kind === 'edge' && raw.edges.some((one) => one.id === key))
                || (kind === 'property' && model.holders(key).length > 0) || raw[SECTION[kind]]?.[key];
            if (kind !== 'version' && !exists) throw new ValidationError([`No ${describe(kind, key)} in Version ${version}`]);
            return serialization.view(model, kind, key);
        },

        /**
         * The Table a document's `{{view=key}}` draws from a Version, refused where the Version has none.
         *
         * @param {string} version
         * @param {string} view
         * @param {string} key
         * @returns {Promise<{caption: string, markdown: string}>}
         * @throws {ValidationError} Saying why there is no such table
         */
        async table(version, view, key) {
            const { raw } = await this.modelJson(version);
            const { refused, ...made } = openDocs(openModel(raw)).tableFor(view, key);
            if (refused) throw new ValidationError([refused]);
            return made;
        },

        /**
         * The terms a Version's documents may cite, as its Build's docs tables carry them: those its
         * model names and its Dictionaries' members.
         *
         * @param {string} version
         * @returns {Promise<string[]>} Term ids, in id order
         */
        async docTerms(version) {
            const held = await needRecords(version);
            const { raw } = await this.modelJson(version);
            return [...Object.keys(raw.terms), ...Object.keys(await docTermsOf(held, raw))].sort();
        },

        /** A Version's model check. */
        async check(version) {
            const { raw, missing, problems } = await this.modelJson(version);
            return { findings: [...problems.map((one) => ({ severity: 'error', layer: 'model', ...one })), ...findingsOf(raw)], missing };
        },

        /**
         * What a Build of a Version would write and where, and why it could not be built for publication.
         *
         * @param {string} version
         * @param {'test'|'publication'} kind
         * @returns {Promise<{outputs: Array<object>, refusals: string[]}>}
         */
        async buildPlan(version, kind) {
            if (!BUILD_KINDS.includes(kind)) throw new ValidationError([`${kind} is not a kind of Build`]);
            const versionRecord = versionOf(await needRecords(version));
            const { findings } = await this.check(version);
            const body = { ...versionRecord.body, id: version };
            return { outputs: plannedOutputs(body, kind), refusals: publicationRefusals(body, findings) };
        },

        /**
         * A Build of a Version: its files, each at its path in the model repository.
         *
         * @param {string} version
         * @param {{kind: 'test'|'publication', only?: string[]}} options
         * @returns {Promise<{files: Array<{name: string, body: string}>, refusals: string[]}>}
         */
        async build(version, { kind, only = null }) {
            if (!BUILD_KINDS.includes(kind)) throw new ValidationError([`${kind} is not a kind of Build`]);
            const held = await needRecords(version);
            const { raw } = await this.modelJson(version);
            const { findings } = await this.check(version);
            return makeBuild({
                version: { ...versionOf(held).body, id: version }, records: held, raw, docTerms: await docTermsOf(held, raw), findings, kind, only,
            });
        },

        /** A Version as snapshot files, and a fork's base in `base/`. */
        async snapshot(version) {
            const base = await baseOf(version);
            return {
                ...toSnapshot(await needRecords(version)),
                ...(base ? Object.fromEntries(Object.entries(toSnapshot(base)).map(([name, text]) => [`${BASE_FOLDER}${name}`, text])) : {}),
            };
        },

        /**
         * Delete a Version, its base with it.
         *
         * @param {string} version
         * @returns {Promise<number>} The records deleted
         */
        async deleteVersion(version) {
            await bases().deleteMany({ fork: version });
            return (await records().deleteMany({ version })).deletedCount;
        },

        /**
         * What loading snapshot files would load, refused as `loadSnapshot` refuses them, with nothing
         * written: its keys, and the shape of the model.json they make.
         *
         * @param {Object<string, string>} files
         * @returns {Promise<{version: string, list: Array<object>, findings: Array<object>}>} `findings`
         *   is the Version's model check
         */
        async checkSnapshot(files) {
            let list;
            try {
                list = fromSnapshot(files);
            } catch (err) {
                throw new ValidationError([err.message]);
            }
            const version = list[0].version;
            checkKey('version', version);
            list.forEach((one) => checkKey(one.kind, one.key));
            const { introduced } = await judge(null, list);
            return { version, list, findings: introduced };
        },

        /**
         * Load a Version from snapshot files. A Version that exists is replaced only when asked.
         *
         * @param {Object<string, string>} files
         * @param {{replace?: boolean}} options
         * @param {string} actor - Stamped on records the snapshot carries no stamp for
         * @returns {Promise<{version: string, records: number, replaced: boolean, findings: Array<object>}>}
         *   `findings` is the loaded Version's model check
         */
        async loadSnapshot(files, { replace = false } = {}, actor) {
            const { version, list, findings: introduced } = await this.checkSnapshot(files);
            const exists = await records().findOne({ _id: recordId(version, 'version', version) });
            if (exists && !replace) throw new ValidationError([`Version ${version} exists; load with replace to overwrite it`]);
            if (exists) await records().deleteMany({ version });
            await records().insertMany(list.map((one) => (one.modified ? one : stamp(one, actor))));
            const baseFiles = Object.fromEntries(Object.entries(files).filter(([name]) => name.startsWith(BASE_FOLDER)).map(([name, text]) => [name.slice(BASE_FOLDER.length), text]));
            if (Object.keys(baseFiles).length) await keepBase(version, fromSnapshot(baseFiles));
            else if (exists) await bases().deleteMany({ fork: version });
            return { version, records: list.length, replaced: Boolean(exists), findings: introduced };
        },

        /**
         * The terms a Version holds copies of whose wording or status the vocabulary now gives
         * differently: what a Patch may take, term by term.
         *
         * @param {string} version
         * @returns {Promise<Array<{id: string, held: object, vocabulary: object|null}>>} `vocabulary`
         *   null where the vocabulary holds the term no more
         */
        async termDrift(version) {
            const copies = (await needRecords(version)).filter((one) => one.kind === 'term' && !isLocal(one.key));
            const live = await vocabTerms(copies.map((one) => one.key));
            return copies.map((one) => ({ id: one.key, held: one.body, vocabulary: live.has(one.key) ? termEntry(live.get(one.key)) : null }))
                .filter((one) => !one.vocabulary || canonical(one.vocabulary) !== canonical(one.held));
        },

        /**
         * Take the vocabulary's wording of some terms into a Version's copies of them.
         *
         * @param {string} version
         * @param {string[]} ids
         * @param {string} actor
         * @returns {Promise<{taken: number, introduced: Array<object>, resolved: Array<object>}>}
         */
        async takeTerms(version, ids, actor) {
            const before = await needRecords(version);
            if (versionOf(before).body.frozen) throw new ValidationError([`Version ${version} is frozen`]);
            const live = await vocabTerms(ids);
            const changed = ids.map((id) => {
                const was = before.find((one) => one.kind === 'term' && one.key === id);
                if (!was || isLocal(id)) throw new ValidationError([`Version ${version} holds no copy of ${id}`]);
                if (!live.has(id)) throw new ValidationError([`The vocabulary holds no ${id}`]);
                return { was, now: stamp(record(version, 'term', id, termEntry(live.get(id))), actor) };
            });
            const replaced = new Set(changed.map(({ now }) => now._id));
            const verdict = await judge(before, [...before.filter((one) => !replaced.has(one._id)), ...changed.map(({ now }) => now)]);
            await writeChanged(changed);
            return { taken: changed.length, ...verdict };
        },

        /**
         * What merging a fork into its parent would do, against the fork's base: the records changed
         * in the fork only (taken), in the parent only (kept), and in both differently (conflicts).
         *
         * @param {string} fork
         * @returns {Promise<MergePlan>}
         */
        async mergePlan(fork) {
            return (await mergeSides(fork)).plan;
        },

        /**
         * Merge a fork into its parent: each record changed in the fork only is taken, and each
         * conflict as chosen; everything is written at once. The fork then carries on level with its
         * parent: its records are the merged parent's, its own label and lineage kept, and so is its
         * base, so a later merge compares only what changes after this one.
         *
         * @param {string} fork
         * @param {Object<string, 'fork'|'parent'>} choices - By `kind|key`, one for each conflict
         * @param {string} actor
         * @returns {Promise<{into: string, merged: number, introduced: Array<object>, resolved: Array<object>}>}
         */
        async merge(fork, choices, actor) {
            const { plan, sides } = await mergeSides(fork);
            const unsettled = plan.conflicts.filter((one) => !['fork', 'parent'].includes(choices?.[`${one.kind}|${one.key}`]));
            if (unsettled.length) throw new ValidationError(unsettled.map((one) => `${describe(one.kind, one.key)} changed in both: choose the fork's or the parent's`));
            const parent = plan.into;
            const taking = [...plan.taken, ...plan.conflicts.filter((one) => choices[`${one.kind}|${one.key}`] === 'fork')];
            const changes = taking.map((one) => {
                const was = sides.parent.get(`${one.kind}|${one.key}`) ?? null;
                const theirs = sides.fork.get(`${one.kind}|${one.key}`);
                if (!theirs) return { was, now: null };
                const body = one.kind === 'version' ? { ...theirs.body, ...versionOwn(was.body) } : theirs.body;
                return { was, now: stamp(record(parent, one.kind, one.kind === 'version' ? parent : one.key, body), actor) };
            });
            const before = [...sides.parent.values()];
            const gone = new Set(changes.map(({ was }) => was?._id).filter(Boolean));
            const after = [...before.filter((one) => !gone.has(one._id)), ...changes.map(({ now }) => now).filter(Boolean)];
            const verdict = await judge(before, after);
            await writeChanged(changes.filter(({ now }) => now));
            for (const { was } of changes.filter(({ now }) => !now)) {
                const removed = await records().deleteOne({ _id: was._id, modified: was.modified });
                if (!removed.deletedCount) await refuseStale(was._id, describe(was.kind, was.key));
            }
            const mergedParent = await needRecords(parent);
            const forkVersion = sides.fork.get('version|');
            await records().deleteMany({ version: fork });
            await records().insertMany(mergedParent.map((one) => (one.kind === 'version'
                ? stamp(record(fork, 'version', fork, { ...one.body, ...versionOwn(forkVersion.body) }), actor)
                : { ...record(fork, one.kind, one.key, one.body), modified: one.modified, modifiedBy: one.modifiedBy })));
            await keepBase(fork, mergedParent);
            return { into: parent, merged: changes.length, ...verdict };
        },

        /** What differs from one Version to another. */
        async diff(from, to) {
            const [was, now] = await Promise.all([needRecords(from), needRecords(to)]);
            return diffRecords(was, now);
        },
    };
}
