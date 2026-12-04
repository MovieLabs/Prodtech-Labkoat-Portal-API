/**
 * The vocabulary's migrations, and the ledger that records which a database has had (ADR-0003).
 *
 * A database's structure comes only from these, in order: a new database is built by applying every
 * one, and an existing one is moved forward by applying those its ledger lacks. The service applies
 * none of them; `tools/vocab/migrate.mjs` does, after a rehearsal.
 *
 * ## A migration
 *
 * A module under this folder, listed in `MIGRATIONS`, whose default export is
 * `{ id, title, compatible, up }`:
 *
 * - `id` - `NNNN-name`, and never changed once applied anywhere.
 * - `compatible` - whether the code already deployed works with the data both before and after it.
 *   An incompatible one is applied only when nobody is editing.
 * - `up({ work })` - makes its changes through the unit of work it is given (`vocabularyWrite`, actor
 *   `migration:<id>`), and returns a summary for the ledger. It does not commit.
 *
 * Applying one commits its unit of work and its ledger entry in one transaction, so it lands whole
 * or not at all, with history for every record it changes. A record somebody changes while it runs
 * refuses it; apply it again. Membership is settled in the same commit.
 *
 * A migration is history once applied: change what it does by adding another.
 *
 * @module vocabulary/migrations
 */

import { ValidationError } from '../../concurrency.js';
import { VOCAB_MIGRATIONS, vocabCollection } from '../store/collections.js';
import { vocabularyWrite } from '../store/vocabularyWrite.js';

import indexes from './0000-indexes.js';
import facetSeeds from './0001-facet-seeds.js';
import dictionaries from './0002-dictionaries.js';

/** Every migration, in the order they apply. */
export const MIGRATIONS = [indexes, facetSeeds, dictionaries];

/** The actor a migration's changes are recorded under. */
export const migrationActor = ((id) => `migration:${id}`);

/**
 * Which migrations this database has had, which it lacks, and which it has that this code does not
 * know (applied by newer code).
 *
 * @returns {Promise<{applied: Array<object>, pending: Array<object>, unknown: string[]}>} `applied`
 *   is the ledger's entries, `pending` the migrations themselves
 */
export async function migrationStatus() {
    const applied = await vocabCollection(VOCAB_MIGRATIONS).find({}).sort({ _id: 1 }).toArray();
    const done = new Set(applied.map((entry) => entry._id));
    const known = new Set(MIGRATIONS.map((migration) => migration.id));
    return {
        applied,
        pending: MIGRATIONS.filter((migration) => !done.has(migration.id)),
        unknown: applied.map((entry) => entry._id).filter((id) => !known.has(id)),
    };
}

/**
 * Apply one migration and record it, in one transaction.
 *
 * @param {object} migration
 * @param {object} [options]
 * @param {boolean} [options.nobodyEditing=false] - Required for an incompatible migration
 * @returns {Promise<object>} The ledger entry written
 * @throws {ValidationError} For an incompatible migration without `nobodyEditing`, or one `up`
 *   refuses; a `ConflictError` when a record changed while it ran
 */
export async function applyMigration(migration, { nobodyEditing = false } = {}) {
    if (!migration.compatible && !nobodyEditing) {
        throw new ValidationError([`${migration.id} is not compatible with the code running now: apply it when nobody is editing.`]);
    }
    const actor = migrationActor(migration.id);
    const work = vocabularyWrite(actor, { settle: true });
    const summary = (await migration.up({ work })) ?? {};
    let entry;
    const outcome = await work.commit({
        alongside: async (session) => {
            entry = {
                _id: migration.id,
                title: migration.title,
                compatible: migration.compatible,
                appliedAt: new Date().toISOString(),
                actor,
                summary,
            };
            // A second apply of the same migration fails here, on the ledger's `_id`, and takes its
            // changes with it.
            await vocabCollection(VOCAB_MIGRATIONS).insertOne(entry, { session });
        },
    });
    return {
        ...entry, written: outcome.written.length, removed: outcome.removed.length, joined: outcome.joined.length,
    };
}

/**
 * Apply every migration the database lacks, in order, stopping at the first that is refused.
 *
 * @param {object} [options]
 * @param {boolean} [options.nobodyEditing=false] - Allows incompatible migrations
 * @returns {Promise<Array<object>>} What each applied migration recorded
 * @throws {ValidationError} When the ledger names a migration this code does not know
 */
export async function applyPending({ nobodyEditing = false } = {}) {
    const { pending, unknown } = await migrationStatus();
    if (unknown.length) {
        throw new ValidationError([`This database has migrations this code does not know (${unknown.join(', ')}): it is ahead of the code.`]);
    }
    const done = [];
    for (const migration of pending) done.push(await applyMigration(migration, { nobodyEditing }));
    return done;
}
