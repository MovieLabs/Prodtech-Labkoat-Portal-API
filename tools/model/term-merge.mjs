/**
 * Merge property terms of a Version into one (`src/model/store/mergeTerms.js`): rows and edge paths
 * naming them name the term kept, and their own records go.
 *
 *     node tools/model/term-merge.mjs <version> <term kept> <term>[,<term>…] [--label <text>] [--definition <text>] [--write]
 *
 * It reads the Version from `model_records`, says what it would change, and checks what it would
 * load as a write does; only with `--write` does it write the Version back, as a snapshot load
 * replacing it, so nobody should be saving to that Version while it runs.
 */

import { closeDatabase, connectLive } from '../../src/database.js';
import { mongoModelStore } from '../../src/model/store/collections.js';
import { mergeTerms } from '../../src/model/store/mergeTerms.js';
import { fromSnapshot, toSnapshot } from '../../src/model/store/records.js';

const ACTOR = 'term-merge';
const args = process.argv.slice(2);
const valued = ['--label', '--definition'];
const valueOf = ((flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined));
const [version, into, named] = args.filter((arg, at) => !arg.startsWith('--') && !valued.includes(args[at - 1]));
const from = String(named ?? '').split(',').filter(Boolean);
const write = args.includes('--write');
const wording = Object.fromEntries([['label', valueOf('--label')], ['definition', valueOf('--definition')]].filter(([, text]) => text !== undefined));

if (!version || !into || !from.length) {
    console.error('usage: node tools/model/term-merge.mjs <version> <term kept> <term>[,<term>…] [--label <text>] [--definition <text>] [--write]');
    process.exit(1);
}

await connectLive();
try {
    const store = mongoModelStore();
    const done = mergeTerms(fromSnapshot(await store.snapshot(version)), into, from, ((one) => ({ ...one, modified: new Date().toISOString(), modifiedBy: ACTOR })), wording);
    console.log(`merge ${from.join(', ')} into ${into}, Version ${version}:`);
    done.changed.forEach((one) => console.log(`  ${one.kind} ${one.key}: ${one.fields.join(', ')}`));
    await store.checkSnapshot(toSnapshot(done.records));
    if (!write) console.log('the result passes the store\'s check; dry run: add --write to write it');
    else console.log(`wrote ${(await store.loadSnapshot(toSnapshot(done.records), { replace: true }, ACTOR)).records} records`);
} catch (err) {
    console.error(err.errors ? `the store refuses the result, so nothing is written:\n  ${err.errors.join('\n  ')}` : err.message);
    process.exitCode = 1;
} finally {
    await closeDatabase();
}
