/**
 * The vocabulary's migrations (ADR-0003), on the runner every database shares (`src/migrations.js`).
 *
 * Here `up({ work })` makes its changes through the unit of work it is given (`vocabularyWrite`,
 * actor `migration:<id>`), and returns a summary for the ledger. It does not commit. Applying one
 * commits its unit of work and its ledger entry in one transaction, so it lands whole or not at all,
 * with history for every record it changes. A record somebody changes while it runs refuses it;
 * apply it again. Membership is settled in the same commit.
 *
 * @module vocabulary/migrations
 */

import { migrationActor, migrationSet } from '../../migrations.js';
import {
    VOCAB_COUNTERS, VOCAB_FACETS, VOCAB_MIGRATIONS, VOCAB_TERMS, VOCAB_VIEWS, vocabCollection,
} from '../store/collections.js';
import { vocabularyWrite } from '../store/vocabularyWrite.js';

import indexes from './0000-indexes.js';
import facetSeeds from './0001-facet-seeds.js';
import dictionaries from './0002-dictionaries.js';

/** Every migration, in the order they apply. */
export const MIGRATIONS = [indexes, facetSeeds, dictionaries];

export { migrationActor };

/** The vocabulary's set. A rehearsal copies its records, id counters and ledger, not its history. */
export const vocabularyMigrations = migrationSet({
    store: 'vocabulary',
    ledger: () => vocabCollection(VOCAB_MIGRATIONS),
    migrations: MIGRATIONS,
    copied: [VOCAB_TERMS, VOCAB_VIEWS, VOCAB_FACETS, VOCAB_COUNTERS, VOCAB_MIGRATIONS],
    async apply(migration, record) {
        const work = vocabularyWrite(migrationActor(migration.id), { settle: true });
        const summary = (await migration.up({ work })) ?? {};
        // A second apply of the same migration fails on the ledger's `_id`, and takes its changes
        // with it.
        const outcome = await work.commit({ alongside: (session) => record(summary, session) });
        return { written: outcome.written.length, removed: outcome.removed.length, joined: outcome.joined.length };
    },
});

export const migrationStatus = vocabularyMigrations.status;
export const { applyMigration, applyPending } = vocabularyMigrations;
