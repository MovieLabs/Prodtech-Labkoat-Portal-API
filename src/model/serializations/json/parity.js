/**
 * Parity between two OMC-JSON Schemas: what each Entity accepts, key by key, wherever its
 * definitions sit.
 *
 * Both schemas are read with the seed's `readSchema`, and each Entity is flattened into paths
 * (`Asset.versionInfo.Revision`) by following every class-typed row, so a definition written inline
 * in one and reached by `$ref` in the other compares equal. Each path carries what decides
 * validation: cardinality, null, the datatypes, an edge's target Entities, a value list (in any order), format,
 * pattern, range, and whether its class is closed. Titles and descriptions are not compared.
 *
 * @module model/serializations/json/parity
 */

import { readSchema } from '../../seed/readSchema.js';

/**
 * Every path an Entity accepts, with what decides each.
 *
 * @param {object} schema
 * @returns {Map<string, object>}
 */
export function flatten(schema) {
    const read = readSchema(schema);
    const byName = new Map(read.classes.map((cls) => [cls.name, cls]));
    const out = new Map();

    const rowsOf = ((cls) => [...cls.mixins.flatMap((name) => byName.get(name)?.rows ?? []), ...cls.rows]);
    const walk = ((cls, path, seen) => {
        out.set(path, { ...(out.get(path) ?? {}), closed: cls.closed });
        rowsOf(cls).forEach((row) => {
            const here = `${path}.${row.key}`;
            const classTypes = row.value.types.filter((type) => typeof type !== 'string');
            const fact = {
                min: row.min,
                max: row.max,
                nullable: Boolean(row.nullable),
                array: Boolean(row.array),
                datatypes: row.value.types.filter((type) => typeof type === 'string').sort().join(' '),
            };
            if (row.value.edge) fact.edge = classTypes.map((type) => type.class).sort().join(' ');
            if (row.value.values) fact.values = `${row.value.strictness}: ${[...row.value.values].sort().join(' ')}`;
            ['format', 'pattern', 'minimum', 'maximum'].forEach((key) => {
                if (row.value[key] !== undefined) fact[key] = row.value[key];
            });
            // An open object with no keys accepts anything an object can hold: the same as "any object".
            const empty = classTypes.map((type) => byName.get(type.class))
                .filter((target) => target && !target.closed && !rowsOf(target).length);
            if (!row.value.edge && empty.length) {
                fact.datatypes = [fact.datatypes, 'any'].filter(Boolean).join(' ');
            }
            out.set(here, fact);
            if (row.value.edge) return;
            classTypes.forEach((type) => {
                const target = byName.get(type.class);
                if (empty.includes(target)) return;
                if (target && !seen.has(target.name)) walk(target, here, new Set([...seen, target.name]));
            });
        });
    });
    read.classes.filter((cls) => cls.kind === 'entity').forEach((cls) => walk(cls, cls.name, new Set([cls.name])));
    return out;
}

/**
 * Compare two schemas, path by path.
 *
 * @param {object} published
 * @param {object} generated
 * @returns {Array<{path: string, kind: 'missing'|'extra'|'differs', published?: object, generated?: object, fields?: string[]}>}
 */
export function parity(published, generated) {
    const a = flatten(published);
    const b = flatten(generated);
    const out = [];
    a.forEach((fact, path) => {
        if (!b.has(path)) {
            out.push({ path, kind: 'missing', published: fact });
            return;
        }
        const other = b.get(path);
        const fields = [...new Set([...Object.keys(fact), ...Object.keys(other)])]
            .filter((key) => JSON.stringify(fact[key]) !== JSON.stringify(other[key]));
        if (fields.length) out.push({ path, kind: 'differs', published: fact, generated: other, fields });
    });
    b.forEach((fact, path) => {
        if (!a.has(path)) out.push({ path, kind: 'extra', generated: fact });
    });
    return out;
}

/**
 * Compare the edges objects of two schemas: for each verb, the Entity types it reaches.
 *
 * @param {object} published
 * @param {object} generated
 * @param {string} pointer - Where both keep their edges object
 * @returns {Array<{verb: string, published: boolean, generated: boolean, missing: string[], extra: string[]}>}
 *   Only the verbs that differ
 */
export function edgeParity(published, generated, pointer) {
    const at = ((schema) => pointer.replace(/^#\//, '').split('/').reduce((node, part) => node?.[part], schema));
    const verbs = ((schema) => new Map(Object.entries(at(schema)?.properties ?? {})
        .map(([verb, def]) => [verb, new Set(Object.keys(def.properties ?? {}))])));
    const a = verbs(published);
    const b = verbs(generated);
    return [...new Set([...a.keys(), ...b.keys()])].sort().map((verb) => ({
        verb,
        published: a.has(verb),
        generated: b.has(verb),
        missing: [...(a.get(verb) ?? [])].filter((type) => !b.get(verb)?.has(type)).sort(),
        extra: [...(b.get(verb) ?? [])].filter((type) => !a.get(verb)?.has(type)).sort(),
    })).filter((one) => !one.published || !one.generated || one.missing.length || one.extra.length);
}
