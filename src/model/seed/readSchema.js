/**
 * A published OMC-JSON Schema read as classes and rows, the first step in seeding a Version from it.
 *
 * Nothing here knows about terms. Each class is named as the schema names it: a definition carrying
 * an `entityType` const is an Entity of that name; any other object is a Property class, named after
 * its definition, or after its key when it is written inline. Each row is one key on one class, with
 * the cardinality and the value shape the schema gives it. What the reader cannot place is returned
 * as a finding, never dropped.
 *
 * Two definitions are generated from the model rather than read as classes: the root-entity
 * dispatch and the `edges` object. The entity map is read as a Property class, one edge per Entity,
 * because a row (a Collection's `includes`) can reach it. The definition every Entity takes in by
 * `allOf` (`baseEntity`) is the base.
 *
 * @module model/seed/readSchema
 */

import { NARROWABLE } from '../openModel.js';
import { upperFirst } from '../serializations/casing.js';

/** Keys the generator writes on every Entity, so they are not rows. */
const ENTITY_KEYS = new Set(['entityType', 'schemaVersion', 'edges']);

/** Keywords that say nothing about structure. */
const ANNOTATIONS = new Set(['title', 'description', '$comment', 'examples', 'default']);

/**
 * @typedef {object} ValueShape
 * @property {Array<string|{class: string}>} types - Datatypes, and classes by schema name
 * @property {boolean} edge - Items are references to an Entity, or the Entity inline
 * @property {string} [format]
 * @property {string} [pattern]
 * @property {number} [minimum]
 * @property {number} [maximum]
 * @property {string[]} [values] - The notations of a value list
 * @property {'closed'|'suggested'} [strictness]
 * @property {string} [shared] - The pointer of a definition the row reaches by $ref, when it is not a class
 */

/**
 * @typedef {object} SchemaRow
 * @property {string} key
 * @property {string|null} title
 * @property {string|null} description
 * @property {boolean} required - The key is in its object's `required`
 * @property {number} min - The fewest values it holds: 1 or its minItems where required, else 0
 * @property {number|null} max
 * @property {number|null} minItems - An array's own minItems (0 where it gives none); null for one value
 * @property {boolean} nullable
 * @property {boolean} array - Written as an array, whatever its max
 * @property {ValueShape} value
 */

/**
 * @typedef {object} SchemaClass
 * @property {string} name - The entityType, or the definition's or key's name capitalised
 * @property {string} pointer - Where it sits in the schema
 * @property {'entity'|'propertyClass'|'base'} kind - `base`: the definition every Entity takes in by `allOf`
 * @property {string|null} title
 * @property {string|null} description
 * @property {boolean} closed
 * @property {boolean} inline - Written inside a row rather than as a definition
 * @property {string[]} allOf - The definitions it takes in by `allOf`, by name
 * @property {SchemaRow[]} rows
 */

/**
 * Read a schema.
 *
 * @param {object} schema - A published OMC-JSON Schema, draft 2019-09
 * @returns {{classes: SchemaClass[], findings: Array<{where: string, message: string}>, layout: object}}
 */
export function readSchema(schema) {
    const findings = [];
    const note = ((where, message) => findings.push({ where, message }));
    const at = ((pointer) => pointer.replace(/^#\//, '').split('/').reduce((node, part) => node?.[part], schema));

    const core = '#/$defs/core/properties';
    const generated = new Set([`${core}/rootEntity`, `${core}/rootObject`, `${core}/edges`]);
    const baseEntity = `${core}/baseEntity`;
    const reference = `${core}/reference`;

    // Every definition: the groups under $defs hold theirs in `properties`.
    const definitions = new Map();
    Object.entries(schema.$defs ?? {}).forEach(([group, holder]) => Object.entries(holder.properties ?? {})
        .forEach(([name, def]) => definitions.set(`#/$defs/${group}/properties/${name}`, { name, def })));
    /** A definition's name: its key in a group, else the last part of its path. */
    const defName = ((pointer, key) => definitions.get(pointer)?.name
        ?? pointer.split('/').filter((part) => part && part !== 'items').pop() ?? key);

    const isObject = ((def) => Boolean(def) && (def.properties || def.allOf) && !def.items
        && [def.type].flat().filter(Boolean).every((t) => t === 'object' || t === 'null'));
    const entityTypeOf = ((def) => def?.properties?.entityType?.const ?? null);

    /** Classes by pointer, so a definition reached twice is read once. */
    const classes = new Map();
    const byName = new Map();

    /**
     * The class a definition or an inline object is, read on first sight.
     *
     * @param {string} pointer
     * @param {object} def
     * @param {string} fallbackName
     * @param {boolean} inline
     * @returns {string} Its name
     */
    function classAt(pointer, def, fallbackName, inline) {
        if (classes.has(pointer)) return classes.get(pointer).name;
        const entityType = entityTypeOf(def);
        let kind = 'propertyClass';
        if (entityType) kind = 'entity';
        if (pointer === baseEntity) kind = 'base';
        let name = pointer === baseEntity ? 'EntityProperties' : (entityType ?? upperFirst(fallbackName));
        // Two inline objects under one key (each Entity's own `versionInfo`) are two classes; the
        // later one takes its owner's name in front.
        if (inline && byName.has(name)) {
            const owner = [...classes.values()].filter((one) => pointer.startsWith(`${one.pointer}/`))
                .sort((a, b) => b.pointer.length - a.pointer.length)[0];
            if (owner) {
                note(pointer, `a second ${name}, named ${owner.name}${name}`);
                name = `${owner.name}${name}`;
            }
        }
        const cls = {
            name,
            pointer,
            kind,
            title: def.title ?? null,
            description: def.description ?? null,
            closed: def.additionalProperties === false || def.unevaluatedProperties === false,
            inline,
            allOf: [],
            rows: [],
        };
        classes.set(pointer, cls);
        if (byName.has(name)) note(pointer, `${name} is also the name of ${byName.get(name)}`);
        else byName.set(name, pointer);

        (def.allOf ?? []).forEach((part) => {
            if (part.$ref === baseEntity) {
                cls.allOf.push(classAt(baseEntity, at(baseEntity), 'EntityProperties', false));
            } else {
                note(pointer, `allOf part not read: ${JSON.stringify(part).slice(0, 80)}`);
            }
        });
        const required = new Set(def.required ?? []);
        Object.entries(def.properties ?? {}).forEach(([key, sub]) => {
            if (kind !== 'propertyClass' && ENTITY_KEYS.has(key)) return;
            cls.rows.push(rowOf(`${pointer}/properties/${key}`, key, sub, required.has(key)));
        });
        Object.keys(def).filter((k) => !['type', 'properties', 'required', 'additionalProperties', 'unevaluatedProperties', 'allOf']
            .includes(k) && !ANNOTATIONS.has(k))
            .forEach((k) => note(pointer, `keyword ${k} on a class not read`));
        return name;
    }

    /**
     * One key on a class.
     *
     * @param {string} pointer
     * @param {string} key
     * @param {object} sub
     * @param {boolean} required
     * @returns {SchemaRow}
     */
    function rowOf(pointer, key, sub, required) {
        const shape = shapeOf(pointer, key, sub);
        return {
            key,
            title: sub.title ?? null,
            description: sub.description ?? null,
            required: Boolean(required),
            min: required ? Math.max(1, shape.minItems ?? 1) : 0,
            max: shape.many ? (shape.maxItems ?? null) : 1,
            minItems: shape.many ? (shape.minItems ?? 0) : null,
            nullable: shape.nullable,
            array: shape.many,
            value: shape.value,
        };
    }

    /**
     * What a row holds: the value shape, whether it is an array, and whether it takes null.
     *
     * @returns {{value: ValueShape, many: boolean, maxItems?: number, minItems?: number, nullable: boolean}}
     */
    function shapeOf(pointer, key, sub) {
        // A $ref to a definition that is not a class is a shared property: read the definition, and
        // remember where it is so the Version's layout can put it back.
        if (sub.$ref && !generated.has(sub.$ref)) {
            const target = at(sub.$ref);
            if (!target) {
                note(pointer, `$ref ${sub.$ref} resolves to nothing`);
                return { value: { types: ['any'], edge: false }, many: false, nullable: true };
            }
            if (isObject(target)) {
                const name = classAt(sub.$ref, target, defName(sub.$ref, key), false);
                return { value: { types: [{ class: name }], edge: false }, many: false, nullable: nullableOf(target) };
            }
            const shape = shapeOf(sub.$ref, defName(sub.$ref, key), target);
            return { ...shape, value: { ...shape.value, shared: sub.$ref } };
        }

        const alternatives = sub.oneOf ?? sub.anyOf;
        if (alternatives) {
            const nonNull = alternatives.filter((alt) => !isNullOnly(alt));
            const nullable = nonNull.length < alternatives.length || [sub.type].flat().includes('null');
            // A single reference or Entity, not an array of them: an edge holding at most one.
            const refs = nonNull.map((alt) => alt.$ref);
            if (refs.includes(reference)) {
                const targets = refs.filter((r) => r && r !== reference && at(r));
                targets.forEach((r) => classAt(r, at(r), defName(r, key), false));
                return {
                    value: { types: targets.map((r) => ({ class: entityTypeOf(at(r)) ?? defName(r, key) })), edge: true, single: true },
                    many: false,
                    nullable,
                };
            }
            if (nonNull.length === 1) {
                const shape = shapeOf(pointer, key, { ...nonNull[0], title: sub.title });
                return { ...shape, nullable: shape.nullable || nullable };
            }
            const shapes = nonNull.map((alt) => shapeOf(pointer, key, alt));
            return {
                value: { types: [...new Set(shapes.flatMap((s) => s.value.types.map((t) => JSON.stringify(t))))].map((t) => JSON.parse(t)), edge: false },
                many: shapes.some((s) => s.many),
                nullable,
            };
        }

        const types = [sub.type].flat().filter(Boolean);
        const nullable = types.includes('null');
        const nonNull = types.filter((t) => t !== 'null');

        if (nonNull.includes('array') && nonNull.length === 1) {
            const items = sub.items ?? {};
            const refs = (items.anyOf ?? []).map((alt) => alt.$ref);
            if (refs.includes(reference)) {
                const targets = refs.filter((r) => r !== reference).map((r) => entityTypeOf(at(r)) ?? defName(r, key));
                // Read each target once, so an Entity reached only by an edge is still a class.
                refs.filter((r) => r !== reference && at(r)).forEach((r) => classAt(r, at(r), defName(r, key), false));
                return {
                    value: { types: targets.map((name) => ({ class: name })), edge: true },
                    many: true,
                    maxItems: sub.maxItems,
                    minItems: sub.minItems,
                    nullable,
                };
            }
            const inner = shapeOf(`${pointer}/items`, key, items);
            if (inner.many) note(pointer, 'an array of arrays');
            return { value: inner.value, many: true, maxItems: sub.maxItems, minItems: sub.minItems, nullable };
        }

        if (isObject({ ...sub, type: nonNull.length ? nonNull : undefined }) && sub.properties) {
            const name = classAt(pointer, sub, key, true);
            return { value: { types: [{ class: name }], edge: false }, many: false, nullable };
        }

        const value = { types: [], edge: false };
        nonNull.forEach((t) => {
            if (NARROWABLE.includes(t)) value.types.push(t);
            else if (t === 'object' || t === 'array') value.types.push('any');
            else note(pointer, `type ${t} not read`);
        });
        if (!nonNull.length && sub.enum === undefined && sub.const === undefined) value.types.push('any');
        if (sub.format) value.format = sub.format;
        if (sub.pattern) value.pattern = sub.pattern;
        if (sub.minimum !== undefined) value.minimum = sub.minimum;
        if (sub.maximum !== undefined) value.maximum = sub.maximum;
        if (sub.enum) {
            value.values = sub.enum.filter((v) => v !== null);
            value.strictness = 'closed';
            if (!value.types.length) value.types.push('string');
        } else if (sub['x-controlledValues'] || sub['x-controlledSubtypes']) {
            value.values = sub['x-controlledValues'] ?? sub['x-controlledSubtypes'];
            value.strictness = 'suggested';
        }
        if (sub.const !== undefined) value.const = sub.const;
        value.types = [...new Set(value.types)];
        Object.keys(sub).filter((k) => !['type', 'format', 'pattern', 'minimum', 'maximum', 'enum', 'x-controlledValues', 'x-controlledSubtypes', 'const', 'items', 'maxItems', 'minItems', 'additionalProperties']
            .includes(k) && !ANNOTATIONS.has(k))
            .forEach((k) => note(pointer, `keyword ${k} on a value not read`));
        // A closed list takes null only when it names it, whatever `type` says.
        return { value, many: false, nullable: sub.enum ? sub.enum.includes(null) : nullable };
    }

    const isNullOnly = ((alt) => [alt.type].flat().filter(Boolean).every((t) => t === 'null') && Boolean(alt.type));
    const nullableOf = ((def) => [def.type].flat().includes('null'));

    // Entities first, from the dispatch the schema lists them in; then every other definition, so a
    // shared property nobody reaches is still seen.
    const dispatch = at(`${core}/rootEntity`)?.allOf ?? [];
    dispatch.filter((part) => part.then?.$ref).forEach((part) => {
        const target = at(part.then.$ref);
        classAt(part.then.$ref, target, definitions.get(part.then.$ref)?.name, false);
    });
    definitions.forEach(({ name, def }, pointer) => {
        if (generated.has(pointer) || pointer === reference || classes.has(pointer)) return;
        if (isObject(def)) classAt(pointer, def, name, false);
    });

    // Where each class and shared property sits, for the Version's layout map.
    const layout = {
        reference,
        classes: Object.fromEntries([...classes.values()].filter((c) => !c.inline && c.kind !== 'base').map((c) => [c.name, c.pointer])),
        properties: {},
    };
    [...classes.values()].forEach((c) => c.rows.forEach((row) => {
        if (row.value.shared) layout.properties[definitions.get(row.value.shared)?.name ?? row.key] = row.value.shared;
    }));

    return { classes: [...classes.values()], findings, layout };
}
