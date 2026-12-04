/**
 * Rehearse and apply every database's migrations (ADR-0003): the vocabulary's, the model's and the
 * app's, in that order (`src/migrationSets.js`).
 *
 *     npm run migrate -- status
 *     npm run migrate -- rehearse [--out <folder>]
 *     npm run migrate -- apply --write [--nobody-editing]
 *
 * - `status` lists, for each database, the migrations it has had and those it lacks. It writes
 *   nothing.
 * - `rehearse` copies what each set names (`copied`) out of the databases into an in-memory Mongo,
 *   applies every migration they lack there, and writes what each changed to
 *   `<folder>/migrate-rehearsal.md` (`.scratchpad/` by default). The databases are only read.
 * - `apply` applies them to the databases, in order, stopping at the first refused. Without
 *   `--write` it says what it would apply and stops. An incompatible migration also needs
 *   `--nobody-editing`, which says nobody is editing while it runs.
 *
 * The databases are the ones the configuration names (`env=local` or `env=aws` as for the server).
 * Rehearse before applying, and read the report.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { MongoClient } from 'mongodb';

import { useDatabases } from '../../src/database.js';
import { migrationActor } from '../../src/migrations.js';
import { MIGRATION_SETS } from '../../src/migrationSets.js';
import { VOCAB_HISTORY } from '../../src/vocabulary/store/collections.js';
import { withVocabDb } from '../vocab/withVocabDb.mjs';

import { startCheckServer } from './checkDatabase.mjs';

const args = process.argv.slice(2).filter((arg) => !arg.startsWith('env='));
const command = args[0];
const folder = args.includes('--out') ? args[args.indexOf('--out') + 1] : '.scratchpad';

const describe = ((migration) => `${migration.id}${migration.compatible ? '' : ' (incompatible)'}: ${migration.title}`);
const messageOf = ((err) => (err.errors ? err.errors.join('; ') : err.message));

/** Index definitions on a collection, less `_id`'s. */
const indexesOf = (async (collection) => (await collection.indexes().catch(() => [])).filter((index) => index.name !== '_id_'));

/** What each set copies, by store: each collection's documents and index definitions. */
async function copyOut(databases) {
    const copy = {};
    for (const set of MIGRATION_SETS) {
        copy[set.store] = {};
        for (const name of set.copied) {
            const collection = databases[set.store].collection(name);
            copy[set.store][name] = { docs: await collection.find({}).toArray(), indexes: await indexesOf(collection) };
        }
    }
    return copy;
}

/** The index names on each collection a set copies, as `collection.index`. */
async function indexNames(set, db) {
    const names = [];
    for (const name of set.copied) {
        (await indexesOf(db.collection(name))).forEach((index) => names.push(`${name}.${index.name}`));
    }
    return names;
}

/** The vocabulary's history entries for one migration, as a Markdown table. */
async function vocabularyChanges(db, migration) {
    const changes = await db.collection(VOCAB_HISTORY)
        .find({ actor: migrationActor(migration.id) })
        .sort({ kind: 1, recordId: 1 })
        .toArray();
    if (!changes.length) return ['No record changed.'];
    return [
        '| Record | Kind | Change | Fields |',
        '|---|---|---|---|',
        ...changes.map((change) => `| ${change.recordId} | ${change.kind} | ${change.op} | ${change.changed.join(', ')} |`),
    ];
}

/**
 * Apply the pending migrations to a copy, and report what each changed.
 *
 * @param {object} copy - From `copyOut`
 * @returns {Promise<string>} The report, as Markdown
 */
async function rehearseOn(copy) {
    const server = await startCheckServer();
    const client = new MongoClient(server.getUri());
    await client.connect();
    const memory = Object.fromEntries(MIGRATION_SETS.map((set) => [set.store, client.db(`rehearsal_${set.store}`)]));
    useDatabases(memory);
    const lines = [`# Migration rehearsal, ${new Date().toISOString()}`, ''];
    const say = ((...more) => lines.push(...more));
    try {
        for (const set of MIGRATION_SETS) {
            const db = memory[set.store];
            for (const [name, { docs, indexes }] of Object.entries(copy[set.store])) {
                if (docs.length) await db.collection(name).insertMany(docs);
                for (const { key, name: indexName, v: _v, ...options } of indexes) {
                    await db.collection(name).createIndex(key, { name: indexName, ...options });
                }
            }
        }

        let refused = false;
        for (const set of MIGRATION_SETS) {
            const db = memory[set.store];
            const { applied, pending } = await set.status();
            say(`## The ${set.store} database`, '');
            say(`Copied: ${set.copied.map((name) => `${name} ${copy[set.store][name].docs.length}`).join(', ')}.`, '');
            say(`Applied already: ${applied.map((entry) => entry._id).join(', ') || 'none'}.`, '');
            if (refused) {
                say('Not rehearsed: an earlier migration was refused.', '');
                continue;
            }
            if (!pending.length) say('Nothing to apply.', '');
            const indexesBefore = await indexNames(set, db);

            for (const migration of pending) {
                say(`### ${describe(migration)}`, '');
                try {
                    const entry = await set.applyMigration(migration, { nobodyEditing: true });
                    if ('written' in entry) {
                        say(`Applied. Records written ${entry.written}, removed ${entry.removed}; terms joining a Dictionary ${entry.joined}.`, '');
                    } else {
                        say('Applied.', '');
                    }
                    say(`Summary: \`${JSON.stringify(entry.summary)}\``, '');
                    if (set.store === 'vocabulary') say(...await vocabularyChanges(db, migration), '');
                } catch (err) {
                    say(`**Refused:** ${messageOf(err)}`, '', 'The migrations after it were not rehearsed.', '');
                    refused = true;
                    break;
                }
            }

            const created = (await indexNames(set, db)).filter((index) => !indexesBefore.includes(index));
            say(`Indexes created: ${created.join(', ') || 'none'}.`, '');
        }
    } finally {
        useDatabases({ vocabulary: null, model: null, app: null });
        await client.close();
        await server.stop();
    }
    return `${lines.join('\n')}\n`;
}

if (command === 'status') {
    await withVocabDb(async () => {
        for (const set of MIGRATION_SETS) {
            const { applied, pending, unknown } = await set.status();
            console.log(`The ${set.store} database:`);
            applied.forEach((entry) => console.log(`  applied  ${entry._id}  ${entry.appliedAt}`));
            pending.forEach((migration) => console.log(`  pending  ${describe(migration)}`));
            unknown.forEach((id) => console.log(`  unknown  ${id} (applied by newer code)`));
        }
    });
} else if (command === 'rehearse') {
    const copy = await withVocabDb(copyOut);
    const report = await rehearseOn(copy);
    mkdirSync(folder, { recursive: true });
    const path = join(folder, 'migrate-rehearsal.md');
    writeFileSync(path, report);
    console.log(`Rehearsal report: ${path}`);
} else if (command === 'apply') {
    const write = args.includes('--write');
    const nobodyEditing = args.includes('--nobody-editing');
    await withVocabDb(async () => {
        const statuses = [];
        for (const set of MIGRATION_SETS) statuses.push({ set, ...await set.status() });
        const ahead = statuses.filter(({ unknown }) => unknown.length);
        if (ahead.length) {
            ahead.forEach(({ set, unknown }) => console.error(`The ${set.store} database has migrations this code does not know: ${unknown.join(', ')}. Apply with newer code.`));
            process.exitCode = 1;
            return;
        }
        if (!statuses.some(({ pending }) => pending.length)) {
            console.log('Nothing to apply.');
            return;
        }
        if (!write) {
            statuses.forEach(({ set, pending }) => pending.forEach((migration) => console.log(`would apply  ${set.store}  ${describe(migration)}`)));
            console.log('Rehearse first, then add --write to apply.');
            return;
        }
        for (const { set, pending } of statuses) {
            for (const migration of pending) {
                try {
                    const entry = await set.applyMigration(migration, { nobodyEditing });
                    const counts = 'written' in entry ? `: written ${entry.written}, removed ${entry.removed}, joined ${entry.joined}` : '';
                    console.log(`applied  ${set.store}  ${migration.id}${counts}`);
                } catch (err) {
                    console.error(`refused  ${set.store}  ${migration.id}: ${messageOf(err)}`);
                    process.exitCode = 1;
                    return;
                }
            }
        }
    });
} else {
    console.error('Usage: npm run migrate -- status | rehearse [--out <folder>] | apply --write [--nobody-editing]');
    MIGRATION_SETS.forEach((set) => console.error(`  ${set.store}: ${set.migrations.map((one) => one.id).join(', ')}`));
    process.exitCode = 1;
}
