/**
 * The one-time pass that ends a Version's local terms (`src/model/store/localTerms.js`): drop those
 * nothing names, merge those sharing a label, mint the rest in the vocabulary as proposed terms in
 * the `omc-model` Dictionary, and swap each local id for its minted one in every record.
 *
 *     node tools/model/local-terms.mjs <version> [--write]
 *
 * A fork is refused: run it on the Version the fork was made from, before forking.
 *
 * A dry run writes nothing: it says what it would do in `.scratchpad/local-terms/<version>.md` and
 * checks the dropped and merged records with the store. `--write` makes the same check, then mints,
 * then loads the Version back replacing it, so nobody should be saving to that Version while it runs; the Version as it was is
 * kept first in `.scratchpad/local-terms/<version>.before/`. Every id minted is printed, and kept in
 * `.scratchpad/local-terms/minted.json`, local id to vocabulary id, before the Version is written:
 * a second run, of this Version after a refusal or of a fork holding the same local terms, takes the
 * ids already minted rather than minting again.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { closeDatabase, connectLive } from '../../src/database.js';
import { mongoModelStore } from '../../src/model/store/collections.js';
import { planLocalTerms, swapMinted } from '../../src/model/store/localTerms.js';
import { fromSnapshot, toSnapshot } from '../../src/model/store/records.js';
import { BASE_FOLDER } from '../../src/model/store/store.js';
import { DICTIONARY_FACET_ID, dictionaryMap } from '../../src/vocabulary/dictionaries.js';
import { VOCAB_FACETS, VOCAB_TERMS, vocabCollection } from '../../src/vocabulary/store/collections.js';
import { createTerms } from '../../src/vocabulary/store/write.js';

const ACTOR = 'local-terms';
const DICTIONARY = 'omc-model';
const OUT = '.scratchpad/local-terms';
const MINTED = join(OUT, 'minted.json');

const [version] = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
const write = process.argv.includes('--write');
if (!version) {
    console.error('usage: node tools/model/local-terms.mjs <version> [--write]');
    process.exit(1);
}
const restamp = ((one) => ({ ...one, modified: new Date().toISOString(), modifiedBy: ACTOR }));
mkdirSync(OUT, { recursive: true });
const minted = new Map(Object.entries(existsSync(MINTED) ? JSON.parse(readFileSync(MINTED, 'utf8')) : {}));

/** The plan in words, for a person to check before `--write`. */
const report = ((plan) => [
    `# Local terms of ${version}`,
    '',
    `## Dropped: ${plan.dropped.length}, named by nothing`,
    ...plan.dropped.map((id) => `- ${id}`),
    '',
    `## Merged: ${plan.merged.length}`,
    ...plan.merged.map((one) => `- ${one.label}: ${one.from.join(', ')} → ${one.into}`),
    '',
    `## Not merged: ${plan.refused.length}, sharing a label`,
    ...plan.refused.map((one) => `- ${one.label}: ${one.ids.join(', ')} — ${one.reason}`),
    '',
    `## Minted: ${plan.toMint.length}, proposed, in the ${DICTIONARY} Dictionary (${plan.toMint.filter((one) => !one.definition).length} with no definition)`,
    '',
    '| Local id | Label | Definition | Vocabulary id |',
    '|---|---|---|---|',
    ...plan.toMint.map((one) => `| ${one.id} | ${one.label} | ${one.definition.replace(/\|/g, '\\|').replace(/\n/g, ' ')} | ${minted.get(one.id) ?? '(new)'} |`),
    '',
].join('\n'));

await connectLive();
try {
    const store = mongoModelStore();
    const files = await store.snapshot(version);
    if (Object.keys(files).some((name) => name.startsWith(BASE_FOLDER))) throw new Error(`${version} is a fork: run this on the Version it was made from`);
    const plan = planLocalTerms(fromSnapshot(files), restamp);
    writeFileSync(join(OUT, `${version}.md`), report(plan));
    console.log(`${plan.dropped.length} dropped, ${plan.merged.length} merges, ${plan.refused.length} not merged, ${plan.toMint.length} to mint `
        + `(${plan.toMint.filter((one) => minted.has(one.id)).length} minted already); the list is in ${OUT}/${version}.md`);

    const dictionaries = dictionaryMap(await vocabCollection(VOCAB_FACETS).find({ _id: DICTIONARY_FACET_ID }).toArray());
    if (!dictionaries.has(DICTIONARY)) throw new Error(`The vocabulary has no ${DICTIONARY} Dictionary`);

    // Checked before anything is minted, so a Version the store would refuse mints nothing.
    await store.checkSnapshot(toSnapshot(plan.records));
    // An id taken from minted.json must be the term minted for this one: the same name, and no record's key here.
    const reused = plan.toMint.filter((one) => minted.has(one.id));
    const theirs = new Map((await vocabCollection(VOCAB_TERMS).find({ _id: { $in: reused.map((one) => minted.get(one.id)) } }).toArray())
        .map((term) => [term._id, (term.label ?? []).find((label) => label.labelType === 'pref')?.value]));
    const mismatched = reused.filter((one) => theirs.get(minted.get(one.id)) !== one.label);
    if (mismatched.length) throw new Error(`${OUT}/minted.json gives terms named otherwise, or missing: ${mismatched.map((one) => `${one.id} → ${minted.get(one.id)}`).join(', ')}`);
    const keys = new Set(plan.records.map((one) => one.key));
    const taken = reused.filter((one) => keys.has(minted.get(one.id)));
    if (taken.length) throw new Error(`already keys in ${version}: ${taken.map((one) => minted.get(one.id)).join(', ')}`);
    if (!write) {
        console.log('the dropped and merged records pass the store\'s check; dry run: add --write to mint and write');
    } else {
        const fresh = plan.toMint.filter((one) => !minted.has(one.id));
        if (fresh.length) {
            const made = await createTerms(fresh.map((one) => ({
                label: [{ value: one.label, language: 'en', labelType: 'pref' }],
                definition: one.definition ? { en: one.definition } : {},
                status: 'proposed',
                dictionary: [DICTIONARY],
            })), ACTOR);
            // Ids are minted in the order the terms were given.
            const ids = made.terms.map((term) => term._id).sort();
            if (ids.length !== fresh.length) throw new Error(`minted ${ids.length} terms for ${fresh.length}: ${ids.join(' ')}`);
            ids.forEach((id, at) => minted.set(fresh[at].id, id));
            console.log(JSON.stringify(Object.fromEntries(fresh.map((one) => [one.id, minted.get(one.id)]))));
            writeFileSync(MINTED, `${JSON.stringify(Object.fromEntries(minted), null, 2)}\n`);
            console.log(`minted ${made.terms.length} terms${made.warnings.length ? `, ${made.warnings.length} sharing a label with another term` : ''}`);
        }
        const swaps = new Map(plan.toMint.map((one) => [one.id, minted.get(one.id)]));
        const after = toSnapshot(swapMinted(plan.records, swaps, restamp));
        await store.checkSnapshot(after);
        const before = join(OUT, `${version}.before`);
        if (!existsSync(before)) {
            mkdirSync(before);
            Object.entries(files).forEach(([name, text]) => writeFileSync(join(before, name), text));
        }
        const loaded = await store.loadSnapshot(after, { replace: true }, ACTOR);
        console.log(`wrote ${loaded.records} records`);
        writeFileSync(join(OUT, `${version}.md`), report(plan));
    }
} catch (err) {
    const reasons = err.errors ? `${err.errors.length} refusals, the first:\n  ${err.errors.slice(0, 10).join('\n  ')}` : err.message;
    console.error(`stopped: ${reasons}`);
    process.exitCode = 1;
} finally {
    await closeDatabase();
}
