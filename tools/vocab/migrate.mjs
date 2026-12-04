/**
 * Rehearse and apply the vocabulary's migrations (ADR-0003).
 *
 *     npm run migrate -- status
 *     npm run migrate -- rehearse [--out <folder>]
 *     npm run migrate -- apply --write [--nobody-editing]
 *
 * - `status` lists the migrations the database has had and those it lacks. It writes nothing.
 * - `rehearse` copies the vocabulary out of the database into an in-memory Mongo, applies every
 *   migration it lacks there, and writes what each changed to `<folder>/migrate-rehearsal.md`
 *   (`.scratchpad/` by default). The database is only read.
 * - `apply` applies them to the database, in order, each in one transaction with its ledger entry.
 *   Without `--write` it says what it would apply and stops. An incompatible migration also needs
 *   `--nobody-editing`, which says nobody is editing the vocabulary while it runs.
 *
 * The database is the one the configuration names (`env=local` or `env=aws` as for the server).
 * Rehearse before applying, and read the report.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { MongoClient } from 'mongodb';

import { useDatabases } from '../../src/database.js';
import {
    MIGRATIONS, applyMigration, migrationActor, migrationStatus,
} from '../../src/vocabulary/migrations/index.js';
import {
    VOCAB_COUNTERS, VOCAB_FACETS, VOCAB_HISTORY, VOCAB_MIGRATIONS, VOCAB_TERMS, VOCAB_VIEWS, vocabCollection,
} from '../../src/vocabulary/store/collections.js';
import { startCheckServer } from '../db/checkDatabase.mjs';

import { withVocabDb } from './withVocabDb.mjs';

const args = process.argv.slice(2).filter((arg) => !arg.startsWith('env='));
const command = args[0];
const folder = args.includes('--out') ? args[args.indexOf('--out') + 1] : '.scratchpad';

/** What a rehearsal copies: the records, the id counters, and the ledger. History is left behind. */
const COPIED = [VOCAB_TERMS, VOCAB_VIEWS, VOCAB_FACETS, VOCAB_COUNTERS, VOCAB_MIGRATIONS];

const describe = ((migration) => `${migration.id}${migration.compatible ? '' : ' (incompatible)'}: ${migration.title}`);
const messageOf = ((err) => (err.errors ? err.errors.join('; ') : err.message));

/** Every collection's documents and index definitions, as stored. */
async function copyOut() {
    const copy = {};
    for (const name of COPIED) {
        const collection = vocabCollection(name);
        copy[name] = {
            docs: await collection.find({}).toArray(),
            indexes: (await collection.indexes().catch(() => [])).filter((index) => index.name !== '_id_'),
        };
    }
    return copy;
}

/** The index names on each copied collection. */
async function indexNames() {
    const names = {};
    for (const name of COPIED) {
        names[name] = (await vocabCollection(name).indexes().catch(() => [])).map((index) => index.name).filter((one) => one !== '_id_').sort();
    }
    return names;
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
    const db = client.db('rehearsal');
    useDatabases({ vocabulary: db, model: null, app: null });
    const lines = [];
    const say = ((line = '') => lines.push(line));
    try {
        for (const [name, { docs, indexes }] of Object.entries(copy)) {
            if (docs.length) await db.collection(name).insertMany(docs);
            for (const { key, name: indexName, v: _v, ...options } of indexes) {
                await db.collection(name).createIndex(key, { name: indexName, ...options });
            }
        }
        const indexesBefore = await indexNames();

        const { applied, pending } = await migrationStatus();
        say(`# Vocabulary migration rehearsal, ${new Date().toISOString()}`);
        say();
        say(`Copied: ${COPIED.map((name) => `${name} ${copy[name].docs.length}`).join(', ')}.`);
        say();
        say(`Applied already: ${applied.map((entry) => entry._id).join(', ') || 'none'}.`);
        say();
        if (!pending.length) say('Nothing to apply.');

        for (const migration of pending) {
            say(`## ${describe(migration)}`);
            say();
            try {
                const entry = await applyMigration(migration, { nobodyEditing: true });
                say(`Applied. Records written ${entry.written}, removed ${entry.removed}; terms joining a Dictionary ${entry.joined}.`);
                say();
                say(`Summary: \`${JSON.stringify(entry.summary)}\``);
                say();
                const changes = await vocabCollection(VOCAB_HISTORY)
                    .find({ actor: migrationActor(migration.id) })
                    .sort({ kind: 1, recordId: 1 })
                    .toArray();
                if (changes.length) {
                    say('| Record | Kind | Change | Fields |');
                    say('|---|---|---|---|');
                    changes.forEach((change) => say(`| ${change.recordId} | ${change.kind} | ${change.op} | ${change.changed.join(', ')} |`));
                } else {
                    say('No record changed.');
                }
            } catch (err) {
                say(`**Refused:** ${messageOf(err)}`);
                say();
                say('The migrations after it were not rehearsed.');
                break;
            } finally {
                say();
            }
        }

        const indexesAfter = await indexNames();
        const created = COPIED.flatMap((name) => indexesAfter[name]
            .filter((index) => !indexesBefore[name].includes(index)).map((index) => `${name}.${index}`));
        say(`Indexes created: ${created.join(', ') || 'none'}.`);
    } finally {
        useDatabases({ vocabulary: null, model: null, app: null });
        await client.close();
        await server.stop();
    }
    return `${lines.join('\n')}\n`;
}

if (command === 'status') {
    await withVocabDb(async () => {
        const { applied, pending, unknown } = await migrationStatus();
        applied.forEach((entry) => console.log(`applied  ${entry._id}  ${entry.appliedAt}`));
        pending.forEach((migration) => console.log(`pending  ${describe(migration)}`));
        unknown.forEach((id) => console.log(`unknown  ${id} (applied by newer code)`));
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
        const { pending, unknown } = await migrationStatus();
        if (unknown.length) {
            console.error(`The database has migrations this code does not know: ${unknown.join(', ')}. Apply with newer code.`);
            process.exitCode = 1;
            return;
        }
        if (!pending.length) {
            console.log('Nothing to apply.');
            return;
        }
        if (!write) {
            pending.forEach((migration) => console.log(`would apply  ${describe(migration)}`));
            console.log('Rehearse first, then add --write to apply.');
            return;
        }
        for (const migration of pending) {
            try {
                const entry = await applyMigration(migration, { nobodyEditing });
                console.log(`applied  ${migration.id}: written ${entry.written}, removed ${entry.removed}, joined ${entry.joined}`);
            } catch (err) {
                console.error(`refused  ${migration.id}: ${messageOf(err)}`);
                process.exitCode = 1;
                return;
            }
        }
    });
} else {
    console.error(`Usage: npm run migrate -- status | rehearse [--out <folder>] | apply --write [--nobody-editing]\nMigrations: ${MIGRATIONS.map((one) => one.id).join(', ')}`);
    process.exitCode = 1;
}
