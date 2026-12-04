/**
 * The app database's migrations (ADR-0003), on the runner every database shares
 * (`src/migrations.js`): what the edges and the users' settings need of `app_config`.
 *
 * `app_config` is fMam's database too, so the ledger is `labkoat_api_migrations`, named for this
 * service, and these migrations touch only this service's collections.
 *
 * @module app/migrations
 */

import { migrationSet } from '../migrations.js';
import { USER_SETTINGS, createUserSettingsIndexes } from '../user/settings.js';
import {
    EDGES, EDGE_COUNTERS, EDGE_PREDICATES, EDGE_SETTINGS, createEdgeIndexes,
} from '../vocabulary/edges/collections.js';

/** The app database's migration ledger. */
export const APP_MIGRATIONS = 'labkoat_api_migrations';

/** @type {import('mongodb').Db|null} */
let database = null;

/**
 * Hand the app's migrations the database their ledger is in.
 *
 * @param {import('mongodb').Db|null} db
 */
export function useAppMigrationsDatabase(db) {
    database = db;
}

/** @throws {Error} Before a database has been handed over */
const appLedger = (() => {
    if (!database) throw new Error('The app migrations have no database: useAppMigrationsDatabase must run first');
    return database.collection(APP_MIGRATIONS);
});

const indexes = {
    id: '0000-indexes',
    title: 'Create the edges\' and the users\' settings\' indexes',
    compatible: true,
    async up() {
        await createEdgeIndexes();
        await createUserSettingsIndexes();
        return {};
    },
};

/** Every migration, in the order they apply. */
export const MIGRATIONS = [indexes];

export const appMigrations = migrationSet({
    store: 'app',
    ledger: appLedger,
    migrations: MIGRATIONS,
    copied: [EDGES, EDGE_PREDICATES, EDGE_SETTINGS, EDGE_COUNTERS, USER_SETTINGS, APP_MIGRATIONS],
});
