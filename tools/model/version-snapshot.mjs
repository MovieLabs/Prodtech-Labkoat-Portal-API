/**
 * A Version's snapshot files: made from a model.json or from the record store, or loaded into the store.
 *
 *     node tools/model/version-snapshot.mjs from-model <model.json> <snapshot folder>
 *     node tools/model/version-snapshot.mjs from-db <version> <snapshot folder>
 *     node tools/model/version-snapshot.mjs load <snapshot folder> [--replace] [--write]
 *
 * `from-model` writes the files only, and checks that the records give back the same model.json.
 * `from-db` writes the Version's records as the store holds them, into the model repo's
 * `snapshot/meta-model/<version>/`; it reads the database and writes nothing to it.
 * `load` reads the database and says what it would do; only with `--write` does it write the Version
 * into `model_records`. A Version that exists is overwritten only with `--replace`.
 */

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { checkModel } from '../../src/model/check.js';
import { openModel } from '../../src/model/openModel.js';
import { createModelIndexes, modelRecords, mongoModelStore } from '../../src/model/store/collections.js';
import {
    SNAPSHOT_FILES, assembleFrom, canonical, fromRecords, fromSnapshot, recordId, toRecords, toSnapshot,
} from '../../src/model/store/records.js';
import { vocabTermOf } from '../../src/model/terms.js';

const [command, ...rest] = process.argv.slice(2);
const flags = new Set(rest.filter((arg) => arg.startsWith('--')));
const [first, second] = rest.filter((arg) => !arg.startsWith('--'));

const tally = ((list) => Object.entries(list.reduce((counts, one) => ({ ...counts, [one.kind]: (counts[one.kind] ?? 0) + 1 }), {}))
    .map(([kind, count]) => `${count} ${kind}`).join(', '));

if (command === 'from-model' && first && second) {
    const raw = JSON.parse(readFileSync(first, 'utf8'));
    const records = toRecords(raw);
    // The model's own terms stand in for the vocabulary, to compare the round trip.
    const vocab = new Map(Object.entries(raw.terms).map(([id, term]) => [id, vocabTermOf(id, term)]));
    const { raw: back } = fromRecords(records, vocab);
    const same = ['version', 'terms', 'classes', 'properties', 'vocabularies'].every((section) => canonical(back[section]) === canonical(raw[section]))
        && canonical(back.edges) === canonical([...raw.edges].sort((a, b) => (a.id < b.id ? -1 : 1)));
    mkdirSync(second, { recursive: true });
    Object.entries(toSnapshot(records)).forEach(([name, text]) => writeFileSync(join(second, name), text));
    console.log(`wrote ${second}: ${tally(records)}; the records ${same ? 'give back the same model.json' : 'DO NOT give back the same model.json'}`);
    if (!same) process.exitCode = 1;
} else if (command === 'from-db' && first && second) {
    const { closeDatabase, connectLive } = await import('../../src/database.js');
    await connectLive();
    try {
        const records = await modelRecords().find({ version: first }).toArray();
        if (!records.some((one) => one.kind === 'version')) throw new Error(`No Version ${first} in model_records`);
        mkdirSync(second, { recursive: true });
        Object.entries(toSnapshot(records)).forEach(([name, text]) => writeFileSync(join(second, name), text));
        console.log(`wrote ${second}: ${tally(records)}`);
    } finally {
        await closeDatabase();
    }
} else if (command === 'load' && first) {
    const names = new Set(Object.values(SNAPSHOT_FILES));
    const files = Object.fromEntries(readdirSync(first).filter((name) => names.has(name)).map((name) => [name, readFileSync(join(first, name), 'utf8')]));
    const records = fromSnapshot(files);
    const version = records[0].version;

    const { closeDatabase, connectLive } = await import('../../src/database.js');
    const { getTerms } = await import('../../src/vocabulary/store/read.js');
    await connectLive();
    try {
        const exists = await modelRecords().findOne({ _id: recordId(version, 'version', version) });
        const [{ raw, missing }] = await assembleFrom([records], getTerms);
        const errors = checkModel(openModel(raw)).filter((f) => f.severity === 'error');
        console.log(`Version ${version}: ${tally(records)}`);
        console.log(`  ${missing.length} terms the vocabulary does not hold${missing.length ? `: ${missing.slice(0, 10).join(' ')}` : ''}`);
        console.log(`  ${errors.length} model-check errors`);
        console.log(`  the Version ${exists ? 'exists' : 'does not exist'} in model_records`);
        if (!flags.has('--write')) {
            console.log(exists && !flags.has('--replace') ? 'would refuse: add --replace to overwrite it' : 'dry run: add --write to write it');
        } else {
            await createModelIndexes();
            const loaded = await mongoModelStore().loadSnapshot(files, { replace: flags.has('--replace') }, 'version-snapshot');
            console.log(`wrote ${loaded.records} records${loaded.replaced ? ', replacing the Version' : ''}`);
        }
    } finally {
        await closeDatabase();
    }
} else {
    console.error('usage: node tools/model/version-snapshot.mjs from-model <model.json> <snapshot folder>\n'
        + '       node tools/model/version-snapshot.mjs from-db <version> <snapshot folder>\n'
        + '       node tools/model/version-snapshot.mjs load <snapshot folder> [--replace] [--write]');
    process.exit(1);
}
