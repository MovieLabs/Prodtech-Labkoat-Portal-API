/**
 * Build a Version from the store, as the Portal's Build… does (`src/model/build/build.js`), into a
 * folder or a zip. It only reads the store.
 *
 *     node tools/model/version-build.mjs <version> --to <folder> [--kind test|publication] [--only <id>,<id>]
 *     node tools/model/version-build.mjs <version> --zip <file> [--kind …] [--only …]
 *
 * `--to` writes each output at its path under the folder, so `--to` the model repository's root puts
 * the Build where the Portal's zip, unpacked there, would. The outputs written are listed, then why a
 * publication Build would be refused; a refused publication Build writes nothing and exits 1.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { mongoModelStore } from '../../src/model/store/collections.js';
import { toZip } from '../../src/vocabulary/generators/zip.js';

const args = process.argv.slice(2);
const option = ((name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null));
const [version] = args;
const to = option('--to');
const zipFile = option('--zip');
const kind = option('--kind') ?? 'test';
const only = option('--only')?.split(',') ?? null;

if (!version || version.startsWith('--') || (!to && !zipFile)) {
    console.error('Usage: node tools/model/version-build.mjs <version> (--to <folder> | --zip <file>) [--kind test|publication] [--only <id>,<id>]');
    process.exit(2);
}

const { closeDatabase, connectLive } = await import('../../src/database.js');
await connectLive();
try {
    const { files, refusals } = await mongoModelStore().build(version, { kind, only });
    if (kind === 'publication' && refusals.length) {
        console.log(`Refused for publication:\n${refusals.map((one) => `  ${one}`).join('\n')}`);
        process.exitCode = 1;
    } else {
        if (zipFile) {
            mkdirSync(dirname(zipFile), { recursive: true });
            writeFileSync(zipFile, await toZip(files));
        }
        if (to) {
            files.forEach((file) => {
                mkdirSync(dirname(join(to, file.name)), { recursive: true });
                writeFileSync(join(to, file.name), file.body);
            });
        }
        files.forEach((file) => console.log(`  ${file.name}  ${Buffer.byteLength(file.body)} bytes`));
        console.log(`${files.length} files, a ${kind} Build of ${version}, to ${[to, zipFile].filter(Boolean).join(' and ')}`);
        if (refusals.length) console.log(`It would not publish:\n${refusals.map((one) => `  ${one}`).join('\n')}`);
    }
} finally {
    await closeDatabase();
}
