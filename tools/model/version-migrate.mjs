/**
 * Run one of the model's migrations (`src/model/store/migrations.js`) on a Version's records: in a
 * snapshot folder, or in the store.
 *
 *     node tools/model/version-migrate.mjs <migration>[,<migration>…] snapshot <snapshot folder> [--seed <model.json>]
 *     node tools/model/version-migrate.mjs <migration>[,<migration>…] db <version> [--seed <model.json>] [--write]
 *
 * Several migrations, comma-separated, run in that order on the records each leaves, and are written
 * once: a Version several format changes behind passes the shape check only when all are made.
 *
 * - `fill-from-seed` gives records the fields a fresh seed has that they do not hold yet (the
 *   Version's subsets; each class's subsets, colour and merge key), changing nothing they hold. It
 *   needs `--seed`.
 * - `drop-mixins` takes the Mixin fields off every class, refusing a Version that has a Mixin.
 * - `drop-closed` takes the `closed` flag off every class: every class is closed.
 * - `rows-hold-types` copies each property record's types and vocabulary onto every class row using
 *   it, taking them off the record (ADR-0010).
 * - `type-always-required` takes `required` off each Type field, now every Type is required.
 * - `bags-to-root` puts each key a fresh seed has on a Type root, written in its properties object,
 *   on the Version's root once, where it still sits the same on every first-level Subclass. It needs
 *   `--seed`.
 * - `draft-to-local` writes every term and edge the Version holds itself as `local:` where it is
 *   written `draft:`, and takes the `status` off a local term's record.
 * - `edges-to-model` makes the edges over into the format in which they are the Version's own
 *   records, with its verbs (OMC-Development ADR-0008).
 * - `verbs-camel-case` writes each verb's name in camelCase (`Features In` → `featuresIn`).
 * - `entity-map-rows` makes each entity map held as a Property class into a list row over Entities,
 *   its property marked `json.entityMap`, with one edge per Entity it holds in place of the edges
 *   along the map.
 *
 * `snapshot` rewrites the folder's files. `db` reads the Version from `model_records`, says what it
 * would change, and checks what it would load as a write does; only with `--write` does it write the
 * Version back, as a snapshot load replacing it, so nobody should be saving to that Version while it runs.
 */

import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { MIGRATIONS } from '../../src/model/store/migrations.js';
import { SNAPSHOT_FILES, fromSnapshot, toSnapshot } from '../../src/model/store/records.js';

const ACTOR = 'version-migrate';
const args = process.argv.slice(2);
const seedFile = args.includes('--seed') ? args[args.indexOf('--seed') + 1] : undefined;
const [named, mode, target] = args.filter((arg, at) => !arg.startsWith('--') && args[at - 1] !== '--seed');
const write = args.includes('--write');
const names = String(named ?? '').split(',').filter(Boolean);
const needsSeed = names.some((one) => MIGRATIONS[one]?.seed);

if (!names.length || !names.every((one) => MIGRATIONS[one]) || !target || !['snapshot', 'db'].includes(mode) || (needsSeed && !seedFile)) {
    console.error(`usage: node tools/model/version-migrate.mjs <${Object.keys(MIGRATIONS).join('|')}>[,…] snapshot <folder> [--seed <model.json>]\n`
        + '       node tools/model/version-migrate.mjs <migration>[,…] db <version> [--seed <model.json>] [--write]');
    process.exit(1);
}
const options = {
    restamp: ((one) => ({ ...one, modified: new Date().toISOString(), modifiedBy: ACTOR })),
    ...(needsSeed ? { seeded: JSON.parse(readFileSync(seedFile, 'utf8')) } : {}),
};
const tell = ((done) => {
    const byField = done.changed.flatMap((one) => one.fields).reduce((counts, field) => ({ ...counts, [field]: (counts[field] ?? 0) + 1 }), {});
    console.log(`  ${done.changed.length} records changed: ${Object.entries(byField).map(([field, count]) => `${field} on ${count}`).join(', ') || 'none'}`);
    if (done.unmatched?.length) console.log(`  ${done.unmatched.length} left as they are: ${done.unmatched.join(' ')}`);
});

/** Run each migration named on the records the one before left, saying what each changed; `changed` is every record any changed. */
const runAll = ((records, where) => {
    const changed = new Map();
    let now = records;
    names.forEach((one) => {
        const done = MIGRATIONS[one].run(now, options);
        console.log(`${one}, ${where}:`);
        tell(done);
        done.changed.forEach((record) => changed.set(`${record.kind}|${record.key}`, record));
        now = done.records;
    });
    return { records: now, changed: [...changed.values()] };
});

/** A refusal from the store's check, each kind of message once, with how many records it names. */
const refusal = ((err) => {
    const counts = (err.errors ?? [err.message]).reduce((byMessage, line) => {
        const message = line.replace(/^\S+\s*/, '');
        return byMessage.set(message, [...(byMessage.get(message) ?? []), line.split(' ')[0]]);
    }, new Map());
    return [...counts.entries()].map(([message, where]) => `  ${where.length} × ${message} (${where.slice(0, 3).join(', ')}${where.length > 3 ? ', …' : ''})`).join('\n');
});

if (mode === 'snapshot') {
    const fileNames = new Set(Object.values(SNAPSHOT_FILES));
    const files = Object.fromEntries(readdirSync(target).filter((one) => fileNames.has(one)).map((one) => [one, readFileSync(join(target, one), 'utf8')]));
    const done = runAll(fromSnapshot(files), `snapshot ${target}`);
    Object.entries(toSnapshot(done.records)).forEach(([file, text]) => writeFileSync(join(target, file), text));
} else {
    const { closeDatabase, connectLive } = await import('../../src/database.js');
    const { mongoModelStore } = await import('../../src/model/store/collections.js');
    await connectLive();
    try {
        const store = mongoModelStore();
        const done = runAll(fromSnapshot(await store.snapshot(target)), `Version ${target}`);
        if (!done.changed.length) console.log('nothing to write');
        else {
            try {
                await store.checkSnapshot(toSnapshot(done.records));
                if (!write) console.log('the result passes the store\'s check; dry run: add --write to write it');
                else {
                    const loaded = await store.loadSnapshot(toSnapshot(done.records), { replace: true }, ACTOR);
                    console.log(`wrote ${loaded.records} records`);
                }
            } catch (err) {
                console.error(`the store refuses the result, so nothing is written:\n${refusal(err)}`);
                process.exitCode = 1;
            }
        }
    } finally {
        await closeDatabase();
    }
}
