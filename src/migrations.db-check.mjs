/**
 * Every database's migrations against Mongo (ADR-0006, type 5): each new database built by its own
 * set and its ledger, a migration not applied twice, a ledger the code does not know refused, and a
 * failed migration left unrecorded. The vocabulary's own migrations are checked in
 * `vocabulary/migrations/migrations.db-check.mjs`.
 */

import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { checkDatabase } from '../tools/db/checkDatabase.mjs';

import { APP_MIGRATIONS } from './app/migrations.js';
import { migrationsStatus } from './database.js';
import { MIGRATION_SETS } from './migrationSets.js';
import { MODEL_MIGRATIONS, MODEL_RECORDS } from './model/store/collections.js';
import { USER_SETTINGS } from './user/settings.js';
import { VOCAB_MIGRATIONS, VOCAB_TERMS } from './vocabulary/store/collections.js';

const {
    vocabulary, model, app, close,
} = await checkDatabase();
after(close);

const LEDGERS = { vocabulary: vocabulary.collection(VOCAB_MIGRATIONS), model: model.collection(MODEL_MIGRATIONS), app: app.collection(APP_MIGRATIONS) };
const setOf = ((store) => MIGRATION_SETS.find((set) => set.store === store));
const migration = ((id, up, compatible = true) => ({
    id, title: id, compatible, up,
}));

for (const set of MIGRATION_SETS) {
    test(`${set.store}: a new database has had every migration, each recorded under its own actor`, async () => {
        const { applied, pending, unknown } = await set.status();
        assert.deepStrictEqual(
            [applied.map((entry) => [entry._id, entry.actor]), pending, unknown],
            [set.migrations.map((one) => [one.id, `migration:${one.id}`]), [], []],
        );
    });
    test(`${set.store}: a migration already in the ledger is refused a second entry`, () => assert.rejects(set.applyMigration(set.migrations[0]), { code: 11000 }));
    test(`${set.store}: a ledger naming a migration this code does not know is reported, and refuses to move on`, async () => {
        await LEDGERS[set.store].insertOne({ _id: '9990-ahead' });
        try {
            assert.deepStrictEqual((await migrationsStatus()).find((one) => one.store === set.store).unknown, ['9990-ahead']);
            await assert.rejects(set.applyPending(), { name: 'ValidationError', message: new RegExp(`The ${set.store} database has migrations this code does not know \\(9990-ahead\\)`) });
        } finally {
            await LEDGERS[set.store].deleteOne({ _id: '9990-ahead' });
        }
    });
}

const INDEXES = [
    ['the vocabulary\'s terms, by member', vocabulary, VOCAB_TERMS, 'member.term'],
    ['the model\'s records, by Version and kind', model, MODEL_RECORDS, 'version+kind'],
    ['the app\'s settings, by user, project and key', app, USER_SETTINGS, 'user+project+key'],
];
for (const [name, db, collection, key] of INDEXES) {
    test(`a new database has its indexes: ${name}`, async () => {
        const keys = (await db.collection(collection).indexes()).map((index) => Object.keys(index.key).join('+'));
        assert.ok(keys.includes(key), `${collection} has ${keys.join(', ')}`);
    });
}

test('an incompatible migration is held back until nobody is editing', async () => {
    const set = setOf('model');
    const incompatible = migration('9998-incompatible', async () => ({}), false);
    await assert.rejects(set.applyMigration(incompatible), { name: 'ValidationError', message: /not compatible with the code running now/ });
    assert.equal((await set.applyMigration(incompatible, { nobodyEditing: true }))._id, incompatible.id);
    await LEDGERS.model.deleteOne({ _id: incompatible.id });
});

test('a migration applied directly is recorded with its summary only when it succeeds', async () => {
    const set = setOf('model');
    await assert.rejects(set.applyMigration(migration('9997-fails', () => Promise.reject(new Error('no')))), { message: 'no' });
    assert.equal(await LEDGERS.model.countDocuments({ _id: '9997-fails' }), 0, 'a failure is not recorded');
    assert.deepStrictEqual((await set.applyMigration(migration('9996-marks', async () => ({ marked: true })))).summary, { marked: true }, 'a success is');
    await LEDGERS.model.deleteOne({ _id: '9996-marks' });
});
