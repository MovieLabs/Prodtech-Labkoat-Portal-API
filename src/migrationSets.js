/**
 * Every database's migrations, in the order they are applied: the vocabulary's, the model's, the
 * app's. Each set's `store` names its database in `src/database.js`'s `Databases`.
 *
 * @module migrationSets
 */

import { appMigrations } from './app/migrations.js';
import { modelMigrations } from './model/migrations/index.js';
import { vocabularyMigrations } from './vocabulary/migrations/index.js';

/** @type {import('./migrations.js').MigrationSet[]} */
export const MIGRATION_SETS = [vocabularyMigrations, modelMigrations, appMigrations];
