/**
 * Copy a store out of `config.APP_CONFIG_DB` into its own database: the vocabulary into
 * `config.VOCABULARY_DB`, the model's records into `config.MODEL_DB`.
 *
 *     npm run move-store -- <vocabulary|model>                     # count what would be copied
 *     npm run move-store -- <vocabulary|model> --write             # copy, refusing a target that holds any
 *     npm run move-store -- <vocabulary|model> --write --replace   # copy over what the target holds
 *
 * The source is only read, so it stays as it was: the way back is to deploy the code from before
 * the move, which reads it. Edits made after the copy go only to whichever database the running
 * code uses, so copy while nobody is editing and deploy straight after; `--replace` copies again if
 * the deploy has to wait. See `docs/deployment.md` in the parent folder.
 */

import config from '../../src/config.js';
import { withVocabDb } from '../vocab/withVocabDb.mjs';

import { STORES, moveStore } from './moveStore.mjs';

const args = process.argv.slice(2);
const [store] = args.filter((arg) => !arg.startsWith('--'));
const write = args.includes('--write');
const replace = args.includes('--replace');

if (!STORES[store]) {
    console.error(`Name the store to copy: ${Object.keys(STORES).join(' or ')}`);
    process.exit(1);
}

const targetName = { vocabulary: config.VOCABULARY_DB, model: config.MODEL_DB }[store];
const outcome = await withVocabDb(async (databases) => moveStore({
    store, from: databases.app, to: databases[store], write, replace,
}));

console.log(`${'collection'.padEnd(20)} ${config.APP_CONFIG_DB.padStart(12)} ${targetName.padStart(12)}`);
Object.keys(outcome.source).forEach((name) => console.log(
    `${name.padEnd(20)} ${String(outcome.source[name]).padStart(12)} ${String(outcome.target[name]).padStart(12)}`,
));
if (outcome.refused) {
    console.error(outcome.refused);
    process.exitCode = 1;
} else if (outcome.copied) {
    console.log(`Copied, and the counts match. ${config.APP_CONFIG_DB} is untouched.`);
} else {
    console.log('Nothing written. Add --write to copy.');
}
