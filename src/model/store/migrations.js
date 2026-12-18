/**
 * Changes to a Version's records that a change to the model's format needs, each by name, for
 * `tools/model/version-migrate.mjs` to run on snapshot files or the store. A migration changes only
 * what its format change needs, and refuses records it cannot change without losing something.
 *
 * Pure: each takes a Version's records and gives them back changed, with what changed.
 *
 * @module model/store/migrations
 */

/**
 * @typedef {object} Migrated
 * @property {Array<object>} records - Every record, changed or not
 * @property {Array<{kind: string, key: string, fields: string[]}>} changed
 * @property {string[]} [unmatched] - Records the migration left as they are, and why it says so
 */

/**
 * Each migration, by name, and how it runs.
 *
 * @type {Object<string, {run: function(Array<object>, {restamp: function(object): object}): Migrated}>}
 */
export const MIGRATIONS = {};
