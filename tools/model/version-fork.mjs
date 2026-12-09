/**
 * Fork a Version in the model store: a copy of every record of one Version, under another id, which
 * remembers the Version it came from.
 *
 *     node tools/model/version-fork.mjs <from> <to> [--label <label>] [--replace] [--write]
 *
 * Reads the database and says what it would do; only with `--write` does it write. A Version that
 * exists under the new id is replaced only with `--replace`, its records and base deleted first. The
 * fork keeps its base, the records it was copied from, to merge back against. Run from the
 * Labkoat-API root.
 */

import { closeDatabase, connectLive } from '../../src/database.js';
import { createModelIndexes, modelRecords, mongoModelStore } from '../../src/model/store/collections.js';
import { recordId } from '../../src/model/store/records.js';

const args = process.argv.slice(2);
const flags = new Set(args.filter((arg) => arg.startsWith('--') && arg !== '--label'));
const labelAt = args.indexOf('--label');
const label = labelAt >= 0 ? args[labelAt + 1] : undefined;
const [from, to] = args.filter((arg, at) => !arg.startsWith('--') && (labelAt < 0 || at !== labelAt + 1));
if (!from || !to) {
    console.error('usage: node tools/model/version-fork.mjs <from> <to> [--label <label>] [--replace] [--write]');
    process.exit(1);
}

await connectLive();
try {
    const source = await modelRecords().countDocuments({ version: from });
    const exists = await modelRecords().findOne({ _id: recordId(to, 'version', to) });
    console.log(`Version ${from}: ${source} records; ${to} ${exists ? 'exists' : 'does not exist'}`);
    if (!source) throw new Error(`No Version ${from}`);
    if (exists && !flags.has('--replace')) {
        console.log('would refuse: add --replace to overwrite it');
    } else if (!flags.has('--write')) {
        console.log(`dry run: add --write to ${exists ? 'replace' : 'make'} ${to} as a fork of ${from}`);
    } else {
        await createModelIndexes();
        if (exists) await mongoModelStore().deleteVersion(to);
        const made = await mongoModelStore().createVersion({ id: to, label: label ?? `${to} (fork of ${from})`, forkedFrom: from }, 'version-fork');
        console.log(`wrote ${to}: ${made.copied} records copied from ${from}${exists ? ', replacing the Version' : ''}`);
    }
} finally {
    await closeDatabase();
}
