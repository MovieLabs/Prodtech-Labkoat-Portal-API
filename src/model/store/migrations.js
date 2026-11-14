/**
 * Changes to a Version's records that a change to the model's format needs, each by name, for
 * `tools/model/version-migrate.mjs` to run on snapshot files or the store. A migration changes only
 * what its format change needs, and refuses records it cannot change without losing something.
 *
 * Pure: each takes a Version's records and gives them back changed, with what changed.
 *
 * @module model/store/migrations
 */

import { fillFromSeed } from '../seed/fill.js';
import { localId } from '../terms.js';

import { canonical, record } from './records.js';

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

/** A term or edge id as a Version wrote one it held itself before they were local, alone or as a type naming it (`class:draft:x`). */
const DRAFT_ID = /^((?:class|datatype):)?draft:([A-Za-z][A-Za-z0-9]*)$/;

/**
 * Write every term and edge the Version holds itself as `local:` where it is written `draft:`: a
 * record's key, a value naming one, a type naming one and a key in a body. Only a whole id is
 * changed, never text that starts like one. A local term's record also loses the `status` it
 * may carry, since a local term has none.
 *
 * @param {Array<object>} records
 * @param {function(object): object} restamp
 * @returns {Migrated}
 */
export function draftToLocal(records, restamp) {
    const swap = ((text) => (typeof text === 'string' ? text.replace(DRAFT_ID, (whole, type = '', token) => `${type}${localId(token)}`) : text));
    const rewrite = ((value) => {
        if (typeof value === 'string') return swap(value);
        if (Array.isArray(value)) return value.map(rewrite);
        if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, inner]) => [swap(key), rewrite(inner)]));
        return value;
    });
    const changed = [];
    const after = records.map((one) => {
        const key = one.kind === 'version' ? one.key : swap(one.key);
        const { status: _none, ...unstated } = one.kind === 'term' ? one.body : {};
        const body = rewrite(one.kind === 'term' ? unstated : one.body);
        const fields = [...(key === one.key ? [] : ['key']), ...(canonical(body) === canonical(one.body) ? [] : ['body'])];
        if (!fields.length) return one;
        changed.push({ kind: one.kind, key, fields });
        return restamp({ ...one, ...record(one.version, one.kind, key, body) });
    });
    return { records: after, changed };
}

/** A row as a class holds it, without the property it is of: what two copies of one row share. */
const rowFacts = ((row) => {
    const { property: _property, ...facts } = row;
    return canonical(facts);
});

/**
 * Put each key a fresh seed has on a Type root, written in its properties object, on the Version's root
 * once, taking it off the first-level Subclasses an earlier seed copied it onto. A key moves only
 * where it still sits, the same, on every first-level Subclass and not on the root; any other is left
 * as it is and listed, since someone has placed or changed it.
 *
 * @param {Array<object>} records
 * @param {object} seeded - A model.json the seed made, whose roots list the keys in `json.inPropertiesObject`
 * @param {function(object): object} restamp
 * @returns {Migrated}
 */
export function bagsToRoot(records, seeded, restamp) {
    const bodies = new Map(records.filter((one) => one.kind === 'class').map((one) => [one.key, one.body]));
    const fields = new Map();
    const note = ((key, field) => fields.set(key, new Set([...(fields.get(key) ?? []), field])));
    const unmatched = [];
    Object.entries(seeded.classes).filter(([, c]) => c.json?.inPropertiesObject?.length).forEach(([rootId, c]) => {
        if (!bodies.has(rootId)) {
            unmatched.push(`${rootId} is not a class of this Version`);
            return;
        }
        const firstLevel = [...bodies].filter(([, body]) => body.is_a === rootId).map(([key]) => key);
        c.json.inPropertiesObject.forEach((propertyId) => {
            const root = bodies.get(rootId);
            const copies = firstLevel.map((id) => bodies.get(id).properties.find((row) => row.property === propertyId));
            if (root.properties.some((row) => row.property === propertyId)) {
                unmatched.push(`${propertyId} is on ${rootId} already`);
                return;
            }
            if (!copies.length || copies.some((row) => !row || rowFacts(row) !== rowFacts(copies[0]))) {
                unmatched.push(`${propertyId} is not the same on every first-level Subclass of ${rootId}`);
                return;
            }
            firstLevel.forEach((id) => {
                const body = bodies.get(id);
                bodies.set(id, { ...body, properties: body.properties.filter((row) => row.property !== propertyId) });
                note(id, 'properties');
            });
            bodies.set(rootId, {
                ...root,
                properties: [...root.properties, { ...copies[0] }],
                json: { ...(root.json ?? {}), inPropertiesObject: [...(root.json?.inPropertiesObject ?? []), propertyId] },
            });
            note(rootId, 'properties');
            note(rootId, 'json.inPropertiesObject');
        });
    });
    const after = records.map((one) => (one.kind === 'class' && fields.has(one.key) ? restamp({ ...one, body: bodies.get(one.key) }) : one));
    return { records: after, changed: [...fields].map(([key, set]) => ({ kind: 'class', key, fields: [...set] })), unmatched };
}

/**
 * Each migration, by name: whether it needs a seeded model.json, and how it runs.
 *
 * @type {Object<string, {seed: boolean, run: function(Array<object>, {seeded?: object, restamp: function(object): object}): Migrated}>}
 */
export const MIGRATIONS = {
    'fill-from-seed': { seed: true, run: ((records, { seeded, restamp }) => fillFromSeed(records, seeded, restamp)) },
    'drop-mixins': { seed: false, run: ((records, { restamp }) => dropMixins(records, restamp)) },
    'bags-to-root': { seed: true, run: ((records, { seeded, restamp }) => bagsToRoot(records, seeded, restamp)) },
    'draft-to-local': { seed: false, run: ((records, { restamp }) => draftToLocal(records, restamp)) },
};
