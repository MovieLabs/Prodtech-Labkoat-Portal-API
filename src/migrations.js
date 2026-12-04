/**
 * Recorded migrations for one database, and the ledger that records which it has had (ADR-0003).
 *
 * Each database the service keeps has one set: the vocabulary's, the model's and the app's
 * (`migrationSets.js`). A database's structure comes only from its set, in order: a new database is
 * built by applying every one, and an existing one is moved forward by applying those its ledger
 * lacks. The service applies none of them; `tools/db/migrate.mjs` does, after a rehearsal.
 *
 * ## A migration
 *
 * A module listed in its set, whose default export is `{ id, title, compatible, up }`:
 *
 * - `id` - `NNNN-name`, unique in its set, and never changed once applied anywhere.
 * - `compatible` - whether the code already deployed works with the data both before and after it.
 *   An incompatible one is applied only when nobody is editing.
 * - `up(context)` - makes its changes and returns a summary for the ledger. What `context` holds is
 *   the set's: the vocabulary's is a unit of work, applied in one transaction with the ledger entry;
 *   the others' is empty, and their `up` must be safe to run again, since a failure after it and
 *   before the ledger entry leaves its changes in place.
 *
 * A migration is history once applied: change what it does by adding another.
 *
 * @module migrations
 */

import { ValidationError } from './concurrency.js';

/** The actor a migration's changes are recorded under. */
export const migrationActor = ((id) => `migration:${id}`);

/**
 * Apply a migration that is not a unit of work: run `up`, then record it.
 *
 * @type {function(object, function(object, object=): Promise<object>): Promise<object>}
 */
export const applyDirectly = (async (migration, record) => record((await migration.up({})) ?? {}));

/**
 * @typedef {object} MigrationSet
 * @property {string} store - Which database: `vocabulary`, `model` or `app`
 * @property {Array<object>} migrations - In the order they apply
 * @property {string[]} copied - The collections a rehearsal copies from the live database
 * @property {function(): Promise<{applied: object[], pending: object[], unknown: string[]}>} status
 * @property {function(object, {nobodyEditing?: boolean}=): Promise<object>} applyMigration
 * @property {function({nobodyEditing?: boolean}=): Promise<object[]>} applyPending
 */

/**
 * A database's migrations over its ledger.
 *
 * @param {object} params
 * @param {string} params.store - Which database
 * @param {function(): import('mongodb').Collection} params.ledger - The ledger collection
 * @param {Array<object>} params.migrations - In order
 * @param {string[]} params.copied - What a rehearsal copies, the ledger included
 * @param {function(object, function(object, object=): Promise<object>): Promise<object>} [params.apply]
 *   - Runs a migration and calls `record(summary, session?)` to write its ledger entry, returning
 *   what to add to the entry it reports. `applyDirectly` unless given
 * @returns {MigrationSet}
 */
export function migrationSet({
    store, ledger, migrations, copied, apply = applyDirectly,
}) {
    const status = async () => {
        const applied = await ledger().find({}).sort({ _id: 1 }).toArray();
        const done = new Set(applied.map((entry) => entry._id));
        const known = new Set(migrations.map((migration) => migration.id));
        return {
            applied,
            pending: migrations.filter((migration) => !done.has(migration.id)),
            unknown: applied.map((entry) => entry._id).filter((id) => !known.has(id)),
        };
    };

    /**
     * @throws {ValidationError} For an incompatible migration without `nobodyEditing`, or one `up`
     *   refuses; a `ConflictError` when a record changed while it ran; a duplicate-key error when
     *   the ledger has it already
     */
    const applyMigration = async (migration, { nobodyEditing = false } = {}) => {
        if (!migration.compatible && !nobodyEditing) {
            throw new ValidationError([`${migration.id} is not compatible with the code running now: apply it when nobody is editing.`]);
        }
        let entry;
        const record = async (summary, session) => {
            entry = {
                _id: migration.id,
                title: migration.title,
                compatible: migration.compatible,
                appliedAt: new Date().toISOString(),
                actor: migrationActor(migration.id),
                summary,
            };
            await ledger().insertOne(entry, session ? { session } : {});
            return {};
        };
        const extra = await apply(migration, record);
        return { ...entry, ...extra };
    };

    /** @throws {ValidationError} When the ledger names a migration this code does not know */
    const applyPending = async ({ nobodyEditing = false } = {}) => {
        const { pending, unknown } = await status();
        if (unknown.length) {
            throw new ValidationError([`The ${store} database has migrations this code does not know (${unknown.join(', ')}): it is ahead of the code.`]);
        }
        const done = [];
        for (const migration of pending) done.push(await applyMigration(migration, { nobodyEditing }));
        return done;
    };

    return {
        store, migrations, copied, status, applyMigration, applyPending,
    };
}
