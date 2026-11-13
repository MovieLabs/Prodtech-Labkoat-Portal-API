/**
 * Changes to a Line's records that a change to the model's format needs, each by name, for
 * `tools/model/line-migrate.mjs` to run on snapshot files or the store. A migration changes only
 * what its format change needs, and refuses records it cannot change without losing something.
 *
 * Pure: each takes a Line's records and gives them back changed, with what changed.
 *
 * @module model/store/migrations
 */

import { fillFromSeed } from '../seed/fill.js';

/**
 * @typedef {object} Migrated
 * @property {Array<object>} records - Every record, changed or not
 * @property {Array<{kind: string, key: string, fields: string[]}>} changed
 * @property {string[]} [unmatched] - Records the migration left as they are, and why it says so
 */

/**
 * Take the Mixin fields off every class record, now the model has no Mixins. A class that is a
 * Mixin, or takes one in, would lose what it means, so it is refused rather than changed.
 *
 * @param {Array<object>} records
 * @param {function(object): object} restamp
 * @returns {Migrated}
 * @throws {Error} Naming each class that is a Mixin or takes one in
 */
export function dropMixins(records, restamp) {
    const kept = records.filter((one) => one.kind === 'class' && (one.body.mixin || one.body.mixins?.length));
    if (kept.length) throw new Error(`These classes are Mixins or take one in; change them by hand first: ${kept.map((one) => one.key).join(' ')}`);
    const changed = [];
    const after = records.map((one) => {
        if (one.kind !== 'class' || !('mixins' in one.body || 'mixin' in one.body)) return one;
        const { mixins: _list, mixin: _flag, ...body } = one.body;
        changed.push({ kind: one.kind, key: one.key, fields: ['mixins'] });
        return restamp({ ...one, body });
    });
    return { records: after, changed };
}

/**
 * Each migration, by name: whether it needs a seeded model.json, and how it runs.
 *
 * @type {Object<string, {seed: boolean, run: function(Array<object>, {seeded?: object, restamp: function(object): object}): Migrated}>}
 */
export const MIGRATIONS = {
    'fill-from-seed': { seed: true, run: ((records, { seeded, restamp }) => fillFromSeed(records, seeded, restamp)) },
    'drop-mixins': { seed: false, run: ((records, { restamp }) => dropMixins(records, restamp)) },
};
