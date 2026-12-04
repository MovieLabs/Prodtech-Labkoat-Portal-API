/**
 * The model database's migrations (ADR-0003), on the runner every database shares
 * (`src/migrations.js`), with their ledger `model_migrations`.
 *
 * These shape the database: its indexes, and any change to records every Version holds. A change
 * to the model's format that a Version's records need is a Version migration
 * (`store/migrations.js`), run per Version by `tools/model/version-migrate.mjs`.
 *
 * @module model/migrations
 */

import { migrationSet } from '../../migrations.js';
import {
    MODEL_MIGRATIONS, MODEL_RECORDS, createModelIndexes, modelLedger,
} from '../store/collections.js';

const indexes = {
    id: '0000-indexes',
    title: 'Create the model records\' index',
    compatible: true,
    async up() {
        await createModelIndexes();
        return {};
    },
};

/** Every migration, in the order they apply. */
export const MIGRATIONS = [indexes];

export const modelMigrations = migrationSet({
    store: 'model',
    ledger: modelLedger,
    migrations: MIGRATIONS,
    copied: [MODEL_RECORDS, MODEL_MIGRATIONS],
});
