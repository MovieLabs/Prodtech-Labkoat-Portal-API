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
 *
 * - **A Version imports Controlled Vocabularies** from the view it names (`vocabularyView`), read
 *   each time model.json is assembled while it is edited. An imported vocabulary's record holds only
 *   its settings, so a save giving it values is refused.
 * - **Freezing a Version copies what it reads into its records**: each term it names, and the view's
 *   vocabulary values, and it stops naming the view. Nothing it builds then changes when the
 *   vocabulary does. Its forks keep the copies; deleting one makes a fork read that term from the
 *   vocabulary again.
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
import { withRowListsInStep } from '../format.js';
import { openModel } from '../openModel.js';
import { serializationNamed } from '../serializations/index.js';
import { isLocal } from '../terms.js';

import {
    KINDS, SECTION, assembleFrom, diffRecords, fromRecords, fromSnapshot, record, recordId, reidentify, termIdsIn, toSnapshot,
} from './records.js';

export { ConflictError, ValidationError };

const VERSION_ID = /^[A-Za-z0-9][A-Za-z0-9.-]*$/;
const findingKey = ((f) => `${f.severity}|${f.where}|${f.message}`);

/**
 * @param {object} deps
 * @param {function(): object} deps.records - The records collection (Mongo's interface: find,
 *   findOne, insertOne, insertMany, replaceOne, deleteOne, deleteMany)
 * @param {function(string[]): Promise<Map<string, object>>} deps.vocabTerms - Vocabulary terms by id
 * @param {function(string): Promise<Object<string, Array<object>>>} [deps.viewVocabularies] - The Controlled
 *   Vocabularies a view holds, by id (`viewVocabularies.js`); without it a view cannot be read
 * @returns {object} The store
 */
export function modelStore({
    records, vocabTerms, viewVocabularies = (async () => { throw new Error('views are not read here'); }),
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

    /** model.json for each set of records, with the terms each names that nothing holds and what could not be assembled. */
    const assembled = ((...lists) => assembleFrom(lists, vocabTerms, viewVocabularies));

    const findingsOf = ((raw) => checkModel(openModel(raw)));

    /**
     * What a change to a Version's records does to its findings; refused if it breaks model.json's
     * shape. With no `before`, every finding is introduced.
     */
    const judge = (async (before, after) => {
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
        };
    });

    /** Refuse a write that matched nothing: gone, or changed by someone else. */
    const refuseStale = (async (id, what) => {
        const current = await records().findOne({ _id: id });
        if (!current) throw new ValidationError([`No such ${what}`]);
        throw new ConflictError(`This ${what} was changed by ${current.modifiedBy ?? 'someone else'} while you were editing it.`, current);
    });

    const describe = ((kind, key) => (kind === 'version' ? `Version ${key}` : `${kind} ${key}`));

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
     * Freeze a Version: each term it names that it does not hold yet, as the vocabulary now gives it,
     * becomes a `term` record; each imported vocabulary's values, as the view now gives them, go into
     * its record beside its settings; and the Version stops naming the view.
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
        const terms = Object.entries(raw.terms).filter(([id]) => !held.has(id))
            .map(([id, entry]) => ({ was: null, now: stamp(record(version, 'term', id, entry), actor) }));
        const next = stamp(record(version, 'version', version, frozen), actor);
        const changed = [{ was: versionRecord, now: next }, ...copies, ...terms];
        const replaced = new Set(changed.map(({ now }) => now._id));
        const verdict = await judge(before, [...before.filter((one) => !replaced.has(one._id)), ...changed.map(({ now }) => now)]);
        await writeChanged(changed);
        return { record: next, ...verdict };
    });

    /** Refuse a key the kind cannot hold. */
    const checkKey = ((kind, key) => {
        if (!KINDS.includes(kind)) throw new ValidationError([`${kind} is not a kind of record (${KINDS.join(', ')})`]);
        if (kind === 'version' && !VERSION_ID.test(key)) throw new ValidationError([`${key} is not a Version id`]);
    });

    return {
        /** Every Version, as `{id, ...settings, modified, modifiedBy}`. */
        async listVersions() {
            const versions = await records().find({ kind: 'version' }).toArray();
            return versions.map((one) => ({ id: one.key, ...one.body, modified: one.modified, modifiedBy: one.modifiedBy }))
                .sort((a, b) => (a.id < b.id ? -1 : 1));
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
         * @returns {Promise<{record: object, introduced: Array<object>, resolved: Array<object>}>}
         * @throws {ValidationError|ConflictError}
         */
        async saveRecord(version, kind, key, body, actor, expected) {
            checkKey(kind, key);
            if (kind === 'term' && !isLocal(key)) throw new ValidationError(['Only a local term (local:…) is saved here; a vocabulary term\'s wording is edited in the vocabulary']);
            if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ValidationError(['A record\'s body is an object']);
            if (kind === 'version' && key !== version) throw new ValidationError(['A Version\'s record is keyed by the Version']);
            const before = await needRecords(version);
            const versionRecord = versionOf(before);
            if (versionRecord.body.frozen && kind !== 'version') throw new ValidationError([`Version ${version} is frozen`]);
            if (kind === 'version' && body.frozen && versionRecord.body.frozen) throw new ValidationError([`Version ${version} is frozen`]);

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
            const verdict = await judge(before, [...before.filter((one) => one._id !== id), next]);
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
            return { record: next, ...verdict };
        },

        /**
         * Delete one record. A Version's own record is not deleted this way.
         *
         * @param {string} version
         * @param {string} kind
         * @param {string} key
         * @param {string} expected - The `modified` of the copy the caller read
         * @returns {Promise<{introduced: Array<object>, resolved: Array<object>}>}
         * @throws {ValidationError|ConflictError}
         */
        async deleteRecord(version, kind, key, expected) {
            checkKey(kind, key);
            if (kind === 'version') throw new ValidationError(['A Version is not deleted record by record']);
            if (!expected) throw new ValidationError(['Send the modified time you read to delete it']);
            const before = await needRecords(version);
            if (versionOf(before).body.frozen) throw new ValidationError([`Version ${version} is frozen`]);
            const id = recordId(version, kind, key);
            const verdict = await judge(before, before.filter((one) => one._id !== id));
            const gone = await records().deleteOne({ _id: id, modified: expected });
            if (!gone.deletedCount) await refuseStale(id, describe(kind, key));
            return verdict;
        },

        /**
         * Replace a term with another in every record of a Version: a local term with the vocabulary
         * term it becomes, or a term the Version names wrongly with the one it means. A local term's
         * own record goes once a vocabulary term takes its place.
         *
         * @param {string} version
         * @param {string} from - A term the Version names
         * @param {string} to - A vocabulary term, or a local term of the Version
         * @param {string} actor
         * @returns {Promise<{changed: number, introduced: Array<object>, resolved: Array<object>}>}
         */
        async reidentifyTerm(version, from, to, actor) {
            if (from === to) throw new ValidationError([`${from} is already the term`]);
            const before = await needRecords(version);
            if (!termIdsIn(fromRecords(before, new Map()).raw).has(from)) throw new ValidationError([`Version ${version} names no term ${from}`]);
            if (isLocal(to) && !before.some((one) => one.kind === 'term' && one.key === to)) throw new ValidationError([`${to} is not a local term of Version ${version}`]);
            if (versionOf(before).body.frozen) throw new ValidationError([`Version ${version} is frozen`]);
            if (!isLocal(to) && !(await vocabTerms([to])).has(to)) throw new ValidationError([`${to} is not in the vocabulary`]);
            const after = reidentify(before, from, to);
            const taken = after.changed.filter(({ was, now }) => was._id !== now._id && before.some((one) => one._id === now._id));
            if (taken.length) throw new ValidationError(taken.map(({ now }) => `${describe(now.kind, now.key)} exists already`));
            const changed = after.changed.map(({ was, now }) => ({ was, now: stamp(now, actor) }));
            const verdict = await judge(before, after.records);
            // Each record is changed only as it was read; one changed since is refused as stale.
            const removeAsRead = (async (one) => {
                const gone = await records().deleteOne({ _id: one._id, modified: one.modified });
                if (!gone.deletedCount) await refuseStale(one._id, describe(one.kind, one.key));
            });
            for (const { was, now } of changed) {
                if (was._id === now._id) {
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
         * @returns {Promise<{raw: object, missing: string[], problems: Array<{where: string, message: string}>}>}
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
            const exists = kind === 'edge' ? raw.edges.some((one) => one.id === key) : raw[SECTION[kind]]?.[key];
            if (kind !== 'version' && !exists) throw new ValidationError([`No ${kind} ${key} in Version ${version}`]);
            return serialization.view(model, kind, key);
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
                version: { ...versionOf(held).body, id: version }, records: held, raw, findings, kind, only,
            });
        },

        /** A Version as snapshot files. */
        async snapshot(version) {
            return toSnapshot(await needRecords(version));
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
            return { version, records: list.length, replaced: Boolean(exists), findings: introduced };
        },

        /** What differs from one Version to another. */
        async diff(from, to) {
            const [was, now] = await Promise.all([needRecords(from), needRecords(to)]);
            return diffRecords(was, now);
        },
    };
}
