/**
 * Give a Line the fields a fresh seed has that its records do not hold yet (`src/model/seed/fill.js`):
 * the Line's subsets, and each class's subsets, colour and merge key. Nothing a record already holds
 * is changed.
 *
 *     node tools/model/line-fill.mjs <seeded model.json> snapshot <snapshot folder>
 *     node tools/model/line-fill.mjs <seeded model.json> db <line> [--write]
 *
 * `snapshot` rewrites the folder's files. `db` reads the Line from `model_records` and says what it
 * would add; only with `--write` does it write the Line back with them, as a snapshot load replacing
 * it, so nobody should be saving to that Line while it runs.
 */

import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { fillFromSeed } from '../../src/model/seed/fill.js';
import {
    SNAPSHOT_FILES, fromSnapshot, toSnapshot,
} from '../../src/model/store/records.js';

const ACTOR = 'line-fill';
const [modelFile, mode, target, ...rest] = process.argv.slice(2);
const write = rest.includes('--write');

const restamp = ((one) => ({ ...one, modified: new Date().toISOString(), modifiedBy: ACTOR }));
const tell = ((filled) => {
    const byField = filled.changed.flatMap((one) => one.fields).reduce((counts, field) => ({ ...counts, [field]: (counts[field] ?? 0) + 1 }), {});
    console.log(`  ${filled.changed.length} records gain fields: ${Object.entries(byField).map(([field, count]) => `${field} on ${count}`).join(', ') || 'none'}`);
    if (filled.unmatched.length) console.log(`  ${filled.unmatched.length} classes the seed does not have, left as they are: ${filled.unmatched.join(' ')}`);
});

if (!modelFile || !target || !['snapshot', 'db'].includes(mode)) {
    console.error('usage: node tools/model/line-fill.mjs <seeded model.json> snapshot <snapshot folder>\n'
        + '       node tools/model/line-fill.mjs <seeded model.json> db <line> [--write]');
    process.exit(1);
}
const seeded = JSON.parse(readFileSync(modelFile, 'utf8'));

if (mode === 'snapshot') {
    const names = new Set(Object.values(SNAPSHOT_FILES));
    const files = Object.fromEntries(readdirSync(target).filter((name) => names.has(name)).map((name) => [name, readFileSync(join(target, name), 'utf8')]));
    const filled = fillFromSeed(fromSnapshot(files), seeded, restamp);
    console.log(`snapshot ${target}:`);
    tell(filled);
    Object.entries(toSnapshot(filled.records)).forEach(([name, text]) => writeFileSync(join(target, name), text));
} else {
    const { awsSecrets } = await import('mlHelpers');
    const { default: config } = await import('../../src/config.js');
    const { closeVocabMongo, initializeVocabMongo } = await import('../../src/vocabulary/store/mongoConnection.js');
    const { mongoModelStore } = await import('../../src/model/store/collections.js');
    const secrets = await awsSecrets({ region: config.AWS_REGION, arn: config.SECRET_ARN });
    await initializeVocabMongo({ username: secrets.FMAM.FMAM_MONGO_USER, password: secrets.FMAM.FMAM_MONGO_PASSWORD, mongoUrl: config.VOCAB_MONGO_URL });
    try {
        const store = mongoModelStore();
        const filled = fillFromSeed(fromSnapshot(await store.snapshot(target)), seeded, restamp);
        console.log(`Line ${target}:`);
        tell(filled);
        if (!filled.changed.length) console.log('nothing to write');
        else if (!write) console.log('dry run: add --write to write them');
        else {
            const loaded = await store.loadSnapshot(toSnapshot(filled.records), { replace: true }, ACTOR);
            console.log(`wrote ${loaded.records} records`);
        }
    } finally {
        await closeVocabMongo();
    }
}
