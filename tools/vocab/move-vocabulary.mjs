/**
 * Copy the vocabulary out of `config.APP_CONFIG_DB` into its own database, `config.VOCABULARY_DB`.
 *
 *     npm run move-vocabulary              # count what would be copied; writes nothing
 *     npm run move-vocabulary -- --write   # copy, refusing a target that holds any of it
 *     npm run move-vocabulary -- --write --replace   # copy over what the target holds
 *
 * The source is only read, so it stays as it was: the way back is to deploy the code from before
 * the move, which reads it. Edits made after the copy go only to whichever database the running
 * code uses, so copy while nobody is editing and deploy straight after; `--replace` copies again if
 * the deploy has to wait. See `docs/deployment.md` in the parent folder.
 */

import config from '../../src/config.js';

import { moveVocabulary } from './moveVocabulary.mjs';
import { withVocabDb } from './withVocabDb.mjs';

const args = process.argv.slice(2);
const write = args.includes('--write');
const replace = args.includes('--replace');

const outcome = await withVocabDb(async (databases) => moveVocabulary({
    from: databases.app, to: databases.vocabulary, write, replace,
}));

console.log(`${'collection'.padEnd(20)} ${config.APP_CONFIG_DB.padStart(12)} ${config.VOCABULARY_DB.padStart(12)}`);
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
