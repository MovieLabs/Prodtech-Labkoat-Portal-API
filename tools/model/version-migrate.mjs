/**
 * Run one of the model's migrations (`src/model/store/migrations.js`) on a Version's records: in a
 * snapshot folder, or in the store.
 *
 *     node tools/model/version-migrate.mjs <migration> snapshot <snapshot folder> [--seed <model.json>]
 *     node tools/model/version-migrate.mjs <migration> db <version> [--seed <model.json>] [--write]
 *
 * - `fill-from-seed` gives records the fields a fresh seed has that they do not hold yet (the
 *   Version's subsets; each class's subsets, colour and merge key), changing nothing they hold. It
 *   needs `--seed`.
 * - `drop-mixins` takes the Mixin fields off every class, refusing a Version that has a Mixin.
 * - `bags-to-root` puts each key a fresh seed has on a Type root, written in its properties object,
 *   on the Version's root once, where it still sits the same on every first-level Subclass. It needs
 *   `--seed`.
 * - `draft-to-local` writes every term and edge the Version holds itself as `local:` where it is
 *   written `draft:`, and takes the `status` off a local term's record.
 *
 * `snapshot` rewrites the folder's files. `db` reads the Version from `model_records` and says what it
 * would change; only with `--write` does it write the Version back, as a snapshot load replacing it,
 * so nobody should be saving to that Version while it runs.
 */

import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { MIGRATIONS } from '../../src/model/store/migrations.js';
import { SNAPSHOT_FILES, fromSnapshot, toSnapshot } from '../../src/model/store/records.js';

const ACTOR = 'version-migrate';
const args = process.argv.slice(2);
const seedFile = args.includes('--seed') ? args[args.indexOf('--seed') + 1] : undefined;
const [name, mode, target] = args.filter((arg, at) => !arg.startsWith('--') && args[at - 1] !== '--seed');
const write = args.includes('--write');
const migration = MIGRATIONS[name];

if (!migration || !target || !['snapshot', 'db'].includes(mode) || (migration.seed && !seedFile)) {
    console.error(`usage: node tools/model/version-migrate.mjs <${Object.keys(MIGRATIONS).join('|')}> snapshot <folder> [--seed <model.json>]\n`
        + '       node tools/model/version-migrate.mjs <migration> db <version> [--seed <model.json>] [--write]');
    process.exit(1);
}
const options = {
    restamp: ((one) => ({ ...one, modified: new Date().toISOString(), modifiedBy: ACTOR })),
    ...(migration.seed ? { seeded: JSON.parse(readFileSync(seedFile, 'utf8')) } : {}),
};
const tell = ((done) => {
    const byField = done.changed.flatMap((one) => one.fields).reduce((counts, field) => ({ ...counts, [field]: (counts[field] ?? 0) + 1 }), {});
    console.log(`  ${done.changed.length} records changed: ${Object.entries(byField).map(([field, count]) => `${field} on ${count}`).join(', ') || 'none'}`);
    if (done.unmatched?.length) console.log(`  ${done.unmatched.length} left as they are: ${done.unmatched.join(' ')}`);
});

if (mode === 'snapshot') {
    const names = new Set(Object.values(SNAPSHOT_FILES));
    const files = Object.fromEntries(readdirSync(target).filter((one) => names.has(one)).map((one) => [one, readFileSync(join(target, one), 'utf8')]));
    const done = migration.run(fromSnapshot(files), options);
    console.log(`${name}, snapshot ${target}:`);
    tell(done);
    Object.entries(toSnapshot(done.records)).forEach(([file, text]) => writeFileSync(join(target, file), text));
} else {
    const { awsSecrets } = await import('mlHelpers');
    const { default: config } = await import('../../src/config.js');
    const { closeVocabMongo, initializeVocabMongo } = await import('../../src/vocabulary/store/mongoConnection.js');
    const { mongoModelStore } = await import('../../src/model/store/collections.js');
    const secrets = await awsSecrets({ region: config.AWS_REGION, arn: config.SECRET_ARN });
    await initializeVocabMongo({ username: secrets.FMAM.FMAM_MONGO_USER, password: secrets.FMAM.FMAM_MONGO_PASSWORD, mongoUrl: config.VOCAB_MONGO_URL });
    try {
        const store = mongoModelStore();
        const done = migration.run(fromSnapshot(await store.snapshot(target)), options);
        console.log(`${name}, Version ${target}:`);
        tell(done);
        if (!done.changed.length) console.log('nothing to write');
        else if (!write) console.log('dry run: add --write to write them');
        else {
            const loaded = await store.loadSnapshot(toSnapshot(done.records), { replace: true }, ACTOR);
            console.log(`wrote ${loaded.records} records`);
        }
    } finally {
        await closeVocabMongo();
    }
}
