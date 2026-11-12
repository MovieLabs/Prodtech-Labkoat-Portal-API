/**
 * A Line's snapshot files: made from a model.json, or loaded into the record store.
 *
 *     node tools/model/line-snapshot.mjs from-model <model.json> <snapshot folder>
 *     node tools/model/line-snapshot.mjs load <snapshot folder> [--replace] [--write]
 *
 * `from-model` writes the files only, and checks that the records give back the same model.json.
 * `load` reads the database and says what it would do; only with `--write` does it write the Line
 * into `model_records`. A Line that exists is overwritten only with `--replace`.
 */

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { checkModel } from '../../src/model/check.js';
import { openModel } from '../../src/model/openModel.js';
import { createModelIndexes, modelRecords, mongoModelStore } from '../../src/model/store/collections.js';
import {
    SNAPSHOT_FILES, canonical, fromRecords, fromSnapshot, recordId, termIdsIn, toRecords, toSnapshot,
} from '../../src/model/store/records.js';

const [command, ...rest] = process.argv.slice(2);
const flags = new Set(rest.filter((arg) => arg.startsWith('--')));
const [first, second] = rest.filter((arg) => !arg.startsWith('--'));

const tally = ((list) => Object.entries(list.reduce((counts, one) => ({ ...counts, [one.kind]: (counts[one.kind] ?? 0) + 1 }), {}))
    .map(([kind, count]) => `${count} ${kind}`).join(', '));

if (command === 'from-model' && first && second) {
    const raw = JSON.parse(readFileSync(first, 'utf8'));
    const records = toRecords(raw);
    // Every non-proposed term the model holds stands in for the vocabulary, to compare the round trip.
    const vocab = new Map(Object.entries(raw.terms).map(([id, term]) => [id, {
        _id: id,
        label: [{ value: term.label, language: 'en', labelType: 'pref' }, { value: term.omcToken, language: 'en', labelType: 'omcToken' }],
        definition: { en: term.definition },
        status: term.status,
    }]));
    const { raw: back } = fromRecords(records, vocab);
    const same = ['line', 'terms', 'classes', 'properties', 'vocabularies'].every((section) => canonical(back[section]) === canonical(raw[section]))
        && canonical(back.edges) === canonical([...raw.edges].sort((a, b) => (a.id < b.id ? -1 : 1)));
    mkdirSync(second, { recursive: true });
    Object.entries(toSnapshot(records)).forEach(([name, text]) => writeFileSync(join(second, name), text));
    console.log(`wrote ${second}: ${tally(records)}; the records ${same ? 'give back the same model.json' : 'DO NOT give back the same model.json'}`);
    if (!same) process.exitCode = 1;
} else if (command === 'load' && first) {
    const names = new Set(Object.values(SNAPSHOT_FILES));
    const files = Object.fromEntries(readdirSync(first).filter((name) => names.has(name)).map((name) => [name, readFileSync(join(first, name), 'utf8')]));
    const records = fromSnapshot(files);
    const line = records[0].line;

    const { awsSecrets } = await import('mlHelpers');
    const { default: config } = await import('../../src/config.js');
    const { closeVocabMongo, initializeVocabMongo } = await import('../../src/vocabulary/store/mongoConnection.js');
    const { getTerms } = await import('../../src/vocabulary/store/read.js');
    const secrets = await awsSecrets({ region: config.AWS_REGION, arn: config.SECRET_ARN });
    await initializeVocabMongo({ username: secrets.FMAM.FMAM_MONGO_USER, password: secrets.FMAM.FMAM_MONGO_PASSWORD, mongoUrl: config.VOCAB_MONGO_URL });
    try {
        const exists = await modelRecords().findOne({ _id: recordId(line, 'line', line) });
        const { raw: draft } = fromRecords(records, new Map());
        const { raw, missing } = fromRecords(records, await getTerms([...termIdsIn(draft)].filter((id) => !id.startsWith('draft:'))));
        const errors = checkModel(openModel(raw)).filter((f) => f.severity === 'error');
        console.log(`Line ${line}: ${tally(records)}`);
        console.log(`  ${missing.length} terms the vocabulary does not hold${missing.length ? `: ${missing.slice(0, 10).join(' ')}` : ''}`);
        console.log(`  ${errors.length} model-check errors`);
        console.log(`  the Line ${exists ? 'exists' : 'does not exist'} in model_records`);
        if (!flags.has('--write')) {
            console.log(exists && !flags.has('--replace') ? 'would refuse: add --replace to overwrite it' : 'dry run: add --write to write it');
        } else {
            await createModelIndexes();
            const loaded = await mongoModelStore().loadSnapshot(files, { replace: flags.has('--replace') }, 'line-snapshot');
            console.log(`wrote ${loaded.records} records${loaded.replaced ? ', replacing the Line' : ''}`);
        }
    } finally {
        await closeVocabMongo();
    }
} else {
    console.error('usage: node tools/model/line-snapshot.mjs from-model <model.json> <snapshot folder>\n'
        + '       node tools/model/line-snapshot.mjs load <snapshot folder> [--replace] [--write]');
    process.exit(1);
}
