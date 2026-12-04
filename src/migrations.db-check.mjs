/**
 * Check every database's migrations against Mongo: each new database built by its own set, and a
 * migration applied directly (not as a unit of work) recorded only when it succeeds. The vocabulary's
 * own rules are checked in `vocabulary/migrations/migrations.db-check.mjs`.
 *
 * `npm run check:db`. Throws on failure; prints a summary on success.
 */

import { checkDatabase } from '../tools/db/checkDatabase.mjs';

import { APP_MIGRATIONS } from './app/migrations.js';
import { migrationsStatus } from './database.js';
import { MIGRATION_SETS } from './migrationSets.js';
import { MODEL_MIGRATIONS, MODEL_RECORDS } from './model/store/collections.js';
import { USER_SETTINGS } from './user/settings.js';
import { EDGES } from './vocabulary/edges/collections.js';

let checked = 0;
const is = ((what, got, wanted) => {
    if (JSON.stringify(got) !== JSON.stringify(wanted)) {
        throw new Error(`${what}\n  got:    ${JSON.stringify(got)}\n  wanted: ${JSON.stringify(wanted)}`);
    }
    checked += 1;
});

/** What `fn` threw, or null. */
const thrown = (async (fn) => {
    try {
        await fn();
        return null;
    } catch (err) {
        return err;
    }
});

const indexKeys = (async (db, name) => (await db.collection(name).indexes()).map((index) => Object.keys(index.key).join('+')));

const { model, app, close } = await checkDatabase();

try {
    is('every database has had every migration in its set', await migrationsStatus(), MIGRATION_SETS.map((set) => ({ store: set.store, pending: [], unknown: [] })));
    is('the model\'s ledger is in its own database', (await model.collection(MODEL_MIGRATIONS).find({}).toArray()).map((entry) => entry._id), ['0000-indexes']);
    is('and its index made', (await indexKeys(model, MODEL_RECORDS)).includes('version+kind'), true);
    is('the app\'s ledger is named for this service', (await app.collection(APP_MIGRATIONS).find({}).toArray()).map((entry) => [entry._id, entry.actor]), [['0000-indexes', 'migration:0000-indexes']]);
    is('and the edges\' and settings\' indexes made', [(await indexKeys(app, EDGES)).includes('pair'), (await indexKeys(app, USER_SETTINGS)).includes('user+project+key')], [true, true]);

    const modelSet = MIGRATION_SETS.find((set) => set.store === 'model');
    const failing = {
        id: '9999-fails', title: 'Fails', compatible: true, up: async () => { throw new Error('no'); },
    };
    is('a direct migration that fails is not recorded', [(await thrown(() => modelSet.applyMigration(failing)))?.message, await model.collection(MODEL_MIGRATIONS).countDocuments({ _id: failing.id })], ['no', 0]);
    const marked = {
        id: '9998-marks', title: 'Marks', compatible: true, up: async () => ({ marked: true }),
    };
    is('one that succeeds is, with its summary', (await modelSet.applyMigration(marked)).summary, { marked: true });
    is('and is not applied twice', !!(await thrown(() => modelSet.applyMigration(marked))), true);
    is('the boot report names what a database has that this code does not', (await migrationsStatus()).find((one) => one.store === 'model').unknown, ['9998-marks']);
} finally {
    await close();
}

console.log(`migrations.db-check: ${checked} checks passed`);
