/**
 * A Version's records given the fields a fresh seed has that they do not hold yet: for fields the model
 * has gained since the Version was loaded. A field a record already holds is kept as it is, so nothing a
 * person has edited changes; a class the seed does not have is left as it is, and listed.
 *
 * Pure: `tools/model/version-migrate.mjs` runs it as the `fill-from-seed` migration, reading and
 * writing the records.
 *
 * @module model/seed/fill
 */

/** The fields filled, by kind of record: each a path into the record's body. */
export const FILLED = {
    version: [['subsets']],
    class: [['inSubset'], ['presentation'], ['json', 'mergeKey']],
};

const valueAt = ((body, path) => path.reduce((node, key) => node?.[key], body));
const withValueAt = ((body, [key, ...rest], value) => ({
    ...body, [key]: rest.length ? withValueAt(body?.[key] ?? {}, rest, value) : value,
}));

/**
 * @param {Array<object>} records - Every record of one Version
 * @param {object} seeded - A model.json the seed made
 * @param {function(object): object} restamp - Gives a record its new stamp once a field is added to it
 * @returns {{records: Array<object>, changed: Array<{kind: string, key: string, fields: string[]}>, unmatched: string[]}}
 */
export function fillFromSeed(records, seeded, restamp) {
    const changed = [];
    const unmatched = [];
    const after = records.map((one) => {
        const paths = FILLED[one.kind];
        if (!paths) return one;
        const from = one.kind === 'version' ? seeded.version : seeded.classes[one.key];
        if (!from) {
            unmatched.push(one.key);
            return one;
        }
        const fields = paths.filter((path) => valueAt(from, path) !== undefined && valueAt(one.body, path) === undefined);
        if (!fields.length) return one;
        changed.push({ kind: one.kind, key: one.key, fields: fields.map((path) => path.join('.')) });
        const body = fields.reduce((at, path) => withValueAt(at, path, structuredClone(valueAt(from, path))), one.body);
        return restamp({ ...one, body });
    });
    return { records: after, changed, unmatched };
}
