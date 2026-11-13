/**
 * The meta-model's record store: each Line's records, read and written one at a time, with
 * model.json assembled from them on request.
 *
 * - **A save is refused** when it was built on a copy someone has since changed (`ConflictError`,
 *   carrying the record as it now stands), when its Line is frozen, or when it breaks the shape of
 *   model.json (`ValidationError`). Updating or deleting a record must say which version it read.
 * - **A save is not refused for breaking a model rule.** An edit passes through states the model
 *   check would refuse, as a rearrangement of the vocabulary does; a Build refuses them instead. A
 *   save answers with the findings it introduced and the ones it resolved.
 *
 * The collection and the vocabulary are passed in, so the store can be run against an in-memory
 * collection.
 *
 * @module model/store/store
 */

import { ConflictError, ValidationError } from '../../vocabulary/store/concurrency.js';
import { checkModel, checkShape } from '../check.js';
import { openModel } from '../openModel.js';
import { serializationNamed } from '../serializations/index.js';
import { isProposed } from '../terms.js';

import {
    KINDS, SECTION, assembleFrom, diffRecords, fromSnapshot, record, recordId, reidentify, toSnapshot,
} from './records.js';

export { ConflictError, ValidationError };

const LINE_ID = /^[A-Za-z0-9][A-Za-z0-9.-]*$/;
const findingKey = ((f) => `${f.severity}|${f.where}|${f.message}`);

/**
 * @param {object} deps
 * @param {function(): object} deps.records - The records collection (Mongo's interface: find,
 *   findOne, insertOne, insertMany, replaceOne, deleteOne, deleteMany)
 * @param {function(string[]): Promise<Map<string, object>>} deps.vocabTerms - Vocabulary terms by id
 * @returns {object} The store
 */
export function modelStore({ records, vocabTerms }) {
    const stamp = ((one, actor) => ({ ...one, modified: new Date().toISOString(), modifiedBy: actor ?? 'unknown' }));

    /** Every record of a Line, in one read, or a refusal naming it. */
    const needRecords = (async (line) => {
        const list = await records().find({ line }).toArray();
        if (!list.some((one) => one.kind === 'line')) throw new ValidationError([`No Line ${line}`]);
        return list;
    });
    /** The Line's own record among its records. */
    const lineOf = ((list) => list.find((one) => one.kind === 'line'));

    /** model.json for each set of records, with the terms each names that nothing holds. */
    const assembled = ((...lists) => assembleFrom(lists, vocabTerms));

    const findingsOf = ((raw) => checkModel(openModel(raw)));

    /**
     * What a change to a Line's records does to its findings; refused if it breaks model.json's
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

    const describe = ((kind, key) => (kind === 'line' ? `Line ${key}` : `${kind} ${key}`));

    /** Refuse a key the kind cannot hold. */
    const checkKey = ((kind, key) => {
        if (!KINDS.includes(kind)) throw new ValidationError([`${kind} is not a kind of record (${KINDS.join(', ')})`]);
        if (kind === 'line' && !LINE_ID.test(key)) throw new ValidationError([`${key} is not a Line id`]);
        if (kind === 'term' && !isProposed(key)) throw new ValidationError(['Only a proposed term (draft:…) is held here; every other term is the vocabulary\'s']);
    });

    return {
        /** Every Line, as `{id, ...settings, modified, modifiedBy}`. */
        async listLines() {
            const lines = await records().find({ kind: 'line' }).toArray();
            return lines.map((one) => ({ id: one.key, ...one.body, modified: one.modified, modifiedBy: one.modifiedBy }))
                .sort((a, b) => (a.id < b.id ? -1 : 1));
        },

        /**
         * A Line's records, optionally of one kind.
         *
         * @param {string} line
         * @param {string} [kind]
         * @returns {Promise<Array<object>>}
         */
        async listRecords(line, kind) {
            const list = await needRecords(line);
            return kind ? list.filter((one) => one.kind === kind) : list;
        },

        /** One record, or null. */
        getRecord: ((line, kind, key) => records().findOne({ _id: recordId(line, kind, key) })),

        /**
         * Create a Line: a copy of another, or an empty one with the settings given. A Line whose
         * settings break model.json's shape is refused, since nothing could then be saved to it.
         *
         * @param {{id: string, label?: string, forkedFrom?: string, settings?: object}} input - `settings`
         *   is the Line record's body for an empty Line: its root Entity and each serialization's block
         * @param {string} actor
         * @returns {Promise<{line: object, copied: number}>}
         */
        async createLine(input, actor) {
            checkKey('line', input.id ?? '');
            if (await records().findOne({ _id: recordId(input.id, 'line', input.id) })) throw new ValidationError([`Line ${input.id} exists`]);
            const label = input.label ?? input.id;
            let list;
            if (input.forkedFrom) {
                list = (await needRecords(input.forkedFrom)).map((one) => (one.kind === 'line'
                    ? record(input.id, 'line', input.id, { ...one.body, label, forkedFrom: input.forkedFrom, frozen: false })
                    : record(input.id, one.kind, one.key, one.body)));
            } else {
                list = [record(input.id, 'line', input.id, { ...input.settings, label, forkedFrom: null, frozen: false })];
            }
            await judge(null, list);
            const stamped = list.map((one) => stamp(one, actor));
            await records().insertMany(stamped);
            return { line: stamped.find((one) => one.kind === 'line'), copied: stamped.length - 1 };
        },

        /**
         * Create or replace one record.
         *
         * @param {string} line
         * @param {string} kind
         * @param {string} key
         * @param {object} body
         * @param {string} actor
         * @param {string} [expected] - The `modified` of the copy the caller read; required to replace
         * @returns {Promise<{record: object, introduced: Array<object>, resolved: Array<object>}>}
         * @throws {ValidationError|ConflictError}
         */
        async saveRecord(line, kind, key, body, actor, expected) {
            checkKey(kind, key);
            if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ValidationError(['A record\'s body is an object']);
            if (kind === 'line' && key !== line) throw new ValidationError(['A Line\'s record is keyed by the Line']);
            const before = await needRecords(line);
            const lineRecord = lineOf(before);
            if (lineRecord.body.frozen && kind !== 'line') throw new ValidationError([`Line ${line} is frozen`]);
            if (kind === 'line' && body.frozen && lineRecord.body.frozen) throw new ValidationError([`Line ${line} is frozen`]);

            const id = recordId(line, kind, key);
            const was = before.find((one) => one._id === id);
            if (was && !expected) throw new ValidationError([`${describe(kind, key)} exists; send the version you read to replace it`]);
            if (was && was.modified !== expected) await refuseStale(id, describe(kind, key));
            if (!was && expected) throw new ValidationError([`No such ${describe(kind, key)}`]);

            const next = stamp(record(line, kind, key, body), actor);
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
         * Delete one record. A Line's own record is not deleted this way.
         *
         * @param {string} line
         * @param {string} kind
         * @param {string} key
         * @param {string} expected - The `modified` of the copy the caller read
         * @returns {Promise<{introduced: Array<object>, resolved: Array<object>}>}
         * @throws {ValidationError|ConflictError}
         */
        async deleteRecord(line, kind, key, expected) {
            checkKey(kind, key);
            if (kind === 'line') throw new ValidationError(['A Line is not deleted record by record']);
            if (!expected) throw new ValidationError(['Send the version you read to delete it']);
            const before = await needRecords(line);
            if (lineOf(before).body.frozen) throw new ValidationError([`Line ${line} is frozen`]);
            const id = recordId(line, kind, key);
            const verdict = await judge(before, before.filter((one) => one._id !== id));
            const gone = await records().deleteOne({ _id: id, modified: expected });
            if (!gone.deletedCount) await refuseStale(id, describe(kind, key));
            return verdict;
        },

        /**
         * Replace a proposed term with the vocabulary term made from it, in every record of a Line.
         *
         * @param {string} line
         * @param {string} from - A `draft:` id
         * @param {string} to - Its vocabulary term
         * @param {string} actor
         * @returns {Promise<{changed: number, introduced: Array<object>, resolved: Array<object>}>}
         */
        async reidentifyTerm(line, from, to, actor) {
            if (!isProposed(from)) throw new ValidationError([`${from} is not a proposed term`]);
            const before = await needRecords(line);
            if (lineOf(before).body.frozen) throw new ValidationError([`Line ${line} is frozen`]);
            if (!isProposed(to) && !(await vocabTerms([to])).has(to)) throw new ValidationError([`${to} is not in the vocabulary`]);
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
         * model.json for a Line, with the terms it names that neither the vocabulary nor a proposal holds.
         *
         * @param {string} line
         * @returns {Promise<{raw: object, missing: string[]}>}
         */
        async modelJson(line) {
            const [one] = await assembled(await needRecords(line));
            return one;
        },

        /**
         * One record as a serialization writes it, or, with no kind, every name it gives the Line's records.
         *
         * @param {string} line
         * @param {string} name - A serialization's name (`serializations/index.js`)
         * @param {string} [kind] - `line`, `class`, `property`, `vocabulary` or `datatype`
         * @param {string} [key]
         * @returns {Promise<object>}
         */
        async serialization(line, name, kind, key) {
            const serialization = serializationNamed(name);
            if (!serialization) throw new ValidationError([`${name} is not a serialization`]);
            const { raw } = await this.modelJson(line);
            const model = openModel(raw);
            if (!kind) return serialization.names(model);
            if (kind !== 'line' && !raw[SECTION[kind]]?.[key]) throw new ValidationError([`No ${kind} ${key} in Line ${line}`]);
            return serialization.view(model, kind, key);
        },

        /** A Line's model check. */
        async check(line) {
            const { raw, missing } = await this.modelJson(line);
            return { findings: findingsOf(raw), missing };
        },

        /** A Line as snapshot files. */
        async snapshot(line) {
            return toSnapshot(await needRecords(line));
        },

        /**
         * Load a Line from snapshot files. A Line that exists is replaced only when asked.
         *
         * @param {Object<string, string>} files
         * @param {{replace?: boolean}} options
         * @param {string} actor - Stamped on records the snapshot carries no stamp for
         * @returns {Promise<{line: string, records: number, replaced: boolean, findings: Array<object>}>}
         *   `findings` is the loaded Line's model check
         */
        async loadSnapshot(files, { replace = false } = {}, actor) {
            let list;
            try {
                list = fromSnapshot(files);
            } catch (err) {
                throw new ValidationError([err.message]);
            }
            const line = list[0].line;
            checkKey('line', line);
            list.forEach((one) => checkKey(one.kind, one.key));
            const exists = await records().findOne({ _id: recordId(line, 'line', line) });
            if (exists && !replace) throw new ValidationError([`Line ${line} exists; load with replace to overwrite it`]);
            const { introduced } = await judge(null, list);
            if (exists) await records().deleteMany({ line });
            await records().insertMany(list.map((one) => (one.modified ? one : stamp(one, actor))));
            return { line, records: list.length, replaced: Boolean(exists), findings: introduced };
        },

        /** What differs from one Line to another. */
        async diff(from, to) {
            const [was, now] = await Promise.all([needRecords(from), needRecords(to)]);
            return diffRecords(was, now);
        },
    };
}
