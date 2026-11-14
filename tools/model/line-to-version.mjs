/**
 * Give records stored under the meta-model's old name for a Version, the Line, the Version's names:
 * in a snapshot folder, or in `model_records`. Reads only, and says what it would change, unless
 * `--write` is given; once a folder or the store is converted, a rerun finds nothing to do.
 *
 *     node tools/model/line-to-version.mjs snapshot <snapshot folder> [--write]
 *     node tools/model/line-to-version.mjs db [--write]
 *
 * - `snapshot` renames `line.json` to `version.json`, and gives any record in the folder that has a
 *   `line` field, kind `line`, or an `_id` naming kind `line` the `version` ones instead. It refuses a
 *   folder holding both files.
 * - `db` renames every record's `line` field to `version`, inserts each record of kind `line` again
 *   as kind `version` under its new `_id` and deletes the old one, and drops the `line_1_kind_1`
 *   index; the API creates `version_1_kind_1` when it starts. Stamps are kept. Nobody should be
 *   saving to the store while it runs, and the API must run the Version code once it has.
 */

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
    KINDS, SNAPSHOT_FILES, canonical, fromSnapshot, recordId,
} from '../../src/model/store/records.js';

const OLD_FILE = 'line.json';
const OLD_INDEX = 'line_1_kind_1';

const args = process.argv.slice(2);
const [mode, target] = args.filter((arg) => !arg.startsWith('--'));
const write = args.includes('--write');

/** An object with one key renamed, keeping its place among the others. */
const renameKey = ((object, from, to) => Object.fromEntries(Object.entries(object).map(([key, value]) => [key === from ? to : key, value])));

/**
 * A record or snapshot entry with the Version's names for its Line field, kind and `_id`.
 *
 * @param {object} one
 * @returns {{record: object, fields: string[]}} The record as it would be, and which of `line`,
 *   `kind` and `_id` changed
 * @throws {Error} When it has both a `line` and a `version` field
 */
function converted(one) {
    const fields = [];
    let next = one;
    if ('line' in next) {
        if ('version' in next) throw new Error(`${one._id ?? one.key} has both a line and a version field`);
        next = renameKey(next, 'line', 'version');
        fields.push('line');
    }
    if (next.kind === 'line') {
        next = { ...next, kind: 'version' };
        fields.push('kind');
    }
    if (typeof next._id === 'string' && next.version !== undefined && next._id === recordId(next.version, 'line', next.key)) {
        next = { ...next, _id: recordId(next.version, next.kind, next.key) };
        fields.push('_id');
    }
    return { record: next, fields };
}

/** How many records of each kind, as `n kind, …`. */
const tally = ((records) => KINDS.map((kind) => [kind, records.filter((one) => one.kind === kind).length])
    .filter(([, count]) => count).map(([kind, count]) => `${count} ${kind}`).join(', '));

/**
 * A snapshot folder's files as they would be once converted, and what would change.
 *
 * @param {string} folder
 * @returns {{renames: boolean, files: Object<string, string>, rewritten: Set<string>, changes: string[]}}
 *   `files` holds every snapshot file present, by its new name
 */
function convertSnapshot(folder) {
    const oldPath = join(folder, OLD_FILE);
    const renames = existsSync(oldPath);
    if (renames && existsSync(join(folder, SNAPSHOT_FILES.version))) {
        throw new Error(`${folder} holds both ${OLD_FILE} and ${SNAPSHOT_FILES.version}; keep one by hand first`);
    }
    const changes = renames ? [`rename ${OLD_FILE} to ${SNAPSHOT_FILES.version}`] : [];
    const files = {};
    const rewritten = new Set();
    Object.values(SNAPSHOT_FILES).forEach((name) => {
        const from = name === SNAPSHOT_FILES.version && renames ? oldPath : join(folder, name);
        if (!existsSync(from)) return;
        const text = readFileSync(from, 'utf8');
        const seen = new Set();
        let count = 0;
        const take = ((entry) => {
            const { record, fields } = converted(entry);
            if (fields.length) {
                count += 1;
                fields.forEach((field) => seen.add(field));
            }
            return record;
        });
        if (name === SNAPSHOT_FILES.version) {
            const record = take(JSON.parse(text));
            files[name] = count ? `${JSON.stringify(record, null, 2)}\n` : text;
        } else {
            files[name] = text.split('\n').map((row) => {
                if (!row.trim()) return row;
                const entry = JSON.parse(row);
                const record = take(entry);
                return record === entry ? row : JSON.stringify(record);
            }).join('\n');
        }
        if (count) {
            rewritten.add(name);
            changes.push(`${name}: ${count} records change their ${[...seen].join(', ')}`);
        }
    });
    return {
        renames, files, rewritten, changes,
    };
}

if (mode === 'snapshot' && target) {
    let plan;
    let records;
    try {
        plan = convertSnapshot(target);
        records = fromSnapshot(plan.files);
    } catch (err) {
        console.error(err.message);
        process.exit(1);
    }
    console.log(`snapshot ${target}:`);
    if (!plan.changes.length) {
        console.log(`  nothing to do: Version ${records[0].version}, ${tally(records)}`);
    } else {
        plan.changes.forEach((change) => console.log(`  ${change}`));
        console.log(`  then reads as Version ${records[0].version}: ${tally(records)}`);
        if (!write) {
            console.log('dry run: add --write to make these changes');
        } else {
            if (plan.renames) renameSync(join(target, OLD_FILE), join(target, SNAPSHOT_FILES.version));
            plan.rewritten.forEach((name) => writeFileSync(join(target, name), plan.files[name]));
            console.log('written');
        }
    }
} else if (mode === 'db') {
    const { awsSecrets } = await import('mlHelpers');
    const { default: config } = await import('../../src/config.js');
    const { closeVocabMongo, initializeVocabMongo } = await import('../../src/vocabulary/store/mongoConnection.js');
    const { modelRecords } = await import('../../src/model/store/collections.js');
    const secrets = await awsSecrets({ region: config.AWS_REGION, arn: config.SECRET_ARN });
    await initializeVocabMongo({ username: secrets.FMAM.FMAM_MONGO_USER, password: secrets.FMAM.FMAM_MONGO_PASSWORD, mongoUrl: config.VOCAB_MONGO_URL });
    try {
        const collection = modelRecords();
        const byVersion = (async (field) => collection.aggregate([
            { $match: { [field]: { $exists: true } } },
            { $group: { _id: `$${field}`, records: { $sum: 1 } } },
            { $sort: { _id: 1 } },
        ]).toArray());
        const withLine = await byVersion('line');
        const withVersion = await byVersion('version');
        const both = await collection.countDocuments({ line: { $exists: true }, version: { $exists: true } });
        const lineRecords = await collection.find({ kind: 'line' }).sort({ _id: 1 }).toArray();
        const hasOldIndex = (await collection.indexes()).some((index) => index.name === OLD_INDEX);

        console.log('model_records:');
        const versions = [...new Set([...withLine.map((one) => one._id), ...lineRecords.map((one) => one.line ?? one.version)])].sort();
        versions.forEach((version) => {
            const fields = withLine.find((one) => one._id === version)?.records ?? 0;
            const own = lineRecords.find((one) => (one.line ?? one.version) === version);
            console.log(`  Version ${version}: ${fields} records whose line field becomes version`
                + `${own ? `; its own record ${own._id} becomes ${recordId(version, 'version', own.key)}` : ''}`);
        });
        console.log(`  index ${OLD_INDEX}: ${hasOldIndex ? 'present, to be dropped' : 'absent'}`);
        if (withVersion.length) {
            console.log(`  already holding a version field: ${withVersion.map(({ _id: version, records }) => `Version ${version}, ${records} records`).join('; ')}`);
        }
        if (both) {
            console.error(`${both} records have both a line and a version field; settle them by hand first`);
            process.exitCode = 1;
        } else if (!withLine.length && !lineRecords.length && !hasOldIndex) {
            console.log('nothing to do');
        } else if (!write) {
            console.log('dry run: add --write to make these changes');
        } else {
            const renamed = await collection.updateMany({ line: { $exists: true } }, { $rename: { line: 'version' } });
            console.log(`renamed line to version on ${renamed.modifiedCount} records`);
            for (const one of await collection.find({ kind: 'line' }).toArray()) {
                const { record: next } = converted(one);
                const there = await collection.findOne({ _id: next._id });
                if (there && canonical(there.body) !== canonical(one.body)) {
                    console.error(`${next._id} exists with a different body; ${one._id} left as it is`);
                    process.exitCode = 1;
                    continue;
                }
                if (!there) await collection.insertOne(next);
                await collection.deleteOne({ _id: one._id });
                console.log(`moved ${one._id} to ${next._id}`);
            }
            if (hasOldIndex) {
                await collection.dropIndex(OLD_INDEX);
                console.log(`dropped ${OLD_INDEX}`);
            }
        }
    } finally {
        await closeVocabMongo();
    }
} else {
    console.error('usage: node tools/model/line-to-version.mjs snapshot <snapshot folder> [--write]\n'
        + '       node tools/model/line-to-version.mjs db [--write]');
    process.exit(1);
}
