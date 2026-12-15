/**
 * model.json → OMC-JSON Schema (draft 2019-09, as v3.0 is).
 *
 * The rules: every optional property also accepts null, required ones do not; a property with a
 * cardinality is an array, its minItems and maxItems from it, a required one holding at least one;
 * an intrinsic edge is always an array of references, of at most one where it has no cardinality,
 * unless its property's block makes it an entity map (an object of such arrays, one per entityType). A
 * class with a Type field (its `json` block says so)
 * gets `<name>Type`, listing itself and its Subclasses, and an open `<name>Properties` holding the
 * properties only some Subclasses have; no if/then. Every class is closed. The
 * Version's layout map puts definitions at the $ref paths consumers follow.
 *
 * @module model/serializations/json/schema
 */

import { openJson } from './openJson.js';

const DATATYPE = {
    string: { type: 'string' },
    integer: { type: 'integer' },
    number: { type: 'number' },
    boolean: { type: 'boolean' },
    any: {},
};

/** The definition a JSON pointer names in a schema, or undefined. */
export const pointerAt = ((schema, pointer) => pointer.replace(/^#\//, '').split('/').reduce((node, part) => node?.[part], schema));

/**
 * A named datatype, written where it is used: its base, its pattern and range, and its JSON format.
 *
 * @param {object} model - From `openModel`
 * @param {string} datatypeId
 * @returns {object} A JSON Schema
 */
export const datatypeSchema = ((model, datatypeId) => {
    const d = model.datatype(datatypeId);
    const schema = { ...DATATYPE[d.base] };
    if (d.pattern !== undefined) schema.pattern = d.pattern;
    if (d.minimum_value !== undefined) schema.minimum = d.minimum_value;
    if (d.maximum_value !== undefined) schema.maximum = d.maximum_value;
    if (d.json?.format) schema.format = d.json.format;
    return schema;
});

/** Add null to a schema: into `type` where it has one, otherwise as an alternative. */
const nullable = ((schema) => {
    // A closed list refuses whatever it does not name, so null goes in the list as well.
    const listed = schema.enum ? { ...schema, enum: [...schema.enum, null] } : schema;
    if (Array.isArray(schema.type)) return { ...listed, type: [...schema.type, 'null'] };
    if (typeof schema.type === 'string') return { ...listed, type: [schema.type, 'null'] };
    return { anyOf: [schema, { type: 'null' }] };
});

/** Set `value` at a JSON pointer inside `root`, making the containers on the way. */
const place = ((root, pointer, value) => {
    const parts = pointer.replace(/^#\//, '').split('/');
    let node = root;
    parts.slice(0, -1).forEach((part) => {
        node[part] ??= {};
        node = node[part];
    });
    node[parts[parts.length - 1]] = value;
});

/** A schema with each `$ref` inside this document (`#/…`) written against the document's `$id`, so it resolves from another. */
const refsAgainst = ((id, schema) => {
    if (Array.isArray(schema)) return schema.map((inner) => refsAgainst(id, inner));
    if (!schema || typeof schema !== 'object') return schema;
    return Object.fromEntries(Object.entries(schema).map(([key, inner]) => [key,
        key === '$ref' && typeof inner === 'string' && inner.startsWith('#') ? `${id}${inner}` : refsAgainst(id, inner)]));
});

/**
 * The schema, or, given `subtype`, the schema for one value of a Type field: the Type root's
 * definition, by `$ref` into the published schema, with the Type fixed to that value and the
 * properties object closed to the keys that class allows, inherited ones included, each required
 * where its row is. It is made on request for a validator and the editor, and never published.
 *
 * @param {object} model - From `openModel`
 * @param {{subtype?: string}} [options] - `subtype`: a class a Type field chooses, or the Type root itself
 * @returns {object} The schema
 */
export function genJsonSchema(model, { subtype = undefined } = {}) {
    const json = openJson(model);
    const layout = model.raw.version.json.layout ?? {};
    const classPath = ((classId) => layout.classes?.[json.className(classId)] ?? `#/$defs/${json.className(classId)}`);
    const ref = ((classId) => ({ $ref: classPath(classId) }));
    const REFERENCE = { $ref: layout.reference ?? '#/$defs/reference' };
    const placedProperties = new Map();

    /** The schema for one value a row holds, before cardinality. */
    const valueSchema = ((row) => {
        const alternatives = row.types.map((type) => {
            const classId = model.classIdOf(type);
            if (classId) return ref(classId);
            const named = model.datatypeIdOf(type);
            return named ? datatypeSchema(model, named) : { ...DATATYPE[type] };
        });
        // Several datatypes with nothing but `type` merge into one type list, as v3.0 writes them.
        const typeOnly = alternatives.every((s) => Object.keys(s).length === 1 && typeof s.type === 'string');
        let schema;
        if (alternatives.length === 1) schema = alternatives[0];
        else schema = typeOnly ? { type: alternatives.map((s) => s.type) } : { anyOf: alternatives };
        if (row.vocabulary) {
            const vocabulary = model.raw.vocabularies[row.vocabulary];
            const names = model.listedValues(row.vocabulary).map((value) => json.valueName(row.vocabulary, value));
            schema = vocabulary.strictness === 'closed' ? { ...schema, enum: names } : { ...schema, 'x-controlledValues': names };
        }
        return schema;
    });

    /** An entity map over these Entities: an object keyed by each one's entityType, holding an array of it or references to it. */
    const entityMapOf = ((entityIds) => ({
        type: 'object',
        properties: Object.fromEntries(entityIds.map((id) => [json.className(id), {
            title: model.label(id),
            description: model.term(id).definition,
            type: ['array', 'null'],
            items: { anyOf: [REFERENCE, ref(id)] },
        }])),
        additionalProperties: false,
    }));
    /** A row JSON writes as an entity map: the Version's own where it reaches every Entity, otherwise its own object. */
    const entityMapRow = ((row) => {
        const reached = json.entityMapEntities(row);
        return layout.entityMap && reached.length === json.jsonEntities().length ? { $ref: layout.entityMap } : entityMapOf(reached);
    });

    /** The schema for a property on a class row, cardinality and nullability applied. */
    const rowSchema = ((row) => {
        const describe = { title: model.label(row.property), description: model.term(row.property).definition };
        if (model.prop(row.property)?.deprecated) describe.deprecated = true;
        const range = row.cardinality;
        // A required list holds at least one, as a required property does in RDF.
        const least = Math.max(row.required ? 1 : 0, range?.minItems ?? 0);
        const most = range ? range.maxItems : 1;
        let schema;
        if (json.isEntityMap(row.property)) {
            schema = entityMapRow(row);
        } else if (model.isIntrinsic(row)) {
            const targets = model.classTypes(row).filter(model.isEntity);
            schema = { type: 'array', items: { anyOf: [REFERENCE, ...targets.map(ref)] } };
        } else if (range) {
            schema = { type: 'array', items: valueSchema(row) };
        } else {
            schema = valueSchema(row);
        }
        if (schema.type === 'array') {
            if (most !== null) schema.maxItems = most;
            if (least > 0) schema.minItems = least;
        }
        if (!row.required) schema = nullable(schema);
        return { ...describe, ...schema };
    });

    /** A row's schema, or a $ref to where the layout keeps that property's schema. */
    const rowOrRef = ((row) => {
        const path = layout.properties?.[json.jsonKey(row.property)];
        if (!path) return rowSchema(row);
        if (!placedProperties.has(path)) placedProperties.set(path, rowSchema(row));
        return { $ref: path };
    });

    const rowsToProperties = ((rows) => {
        const properties = {};
        const required = [];
        rows.forEach((row) => {
            properties[json.jsonKey(row.property)] = rowOrRef(row);
            if (row.required) required.push(json.jsonKey(row.property));
        });
        return { properties, required };
    });

    if (subtype) {
        const rootId = json.typeRoot(subtype);
        if (!rootId) throw new Error(`${subtype} is not chosen by a Type field`);
        const own = new Set(model.allRows(rootId).map((row) => row.property));
        const bagged = model.allRows(subtype).filter((row) => json.isBagged(rootId, row.property) || !own.has(row.property));
        const { properties, required } = rowsToProperties(bagged);
        const id = model.raw.version.json.schemaVersion;
        return {
            $schema: 'https://json-schema.org/draft/2019-09/schema',
            title: `${model.label(rootId)}: ${model.label(subtype)}`,
            $comment: `GENERATED on request for one ${json.typeKey(rootId)}; not published. Its $refs are into ${id}.`,
            allOf: [refsAgainst(id, ref(rootId))],
            type: 'object',
            required: [json.typeKey(rootId)],
            properties: {
                [json.typeKey(rootId)]: { const: json.typeValue(subtype) },
                [json.bagKey(rootId)]: refsAgainst(id, {
                    type: required.length ? 'object' : ['object', 'null'],
                    properties,
                    ...(required.length ? { required } : {}),
                    additionalProperties: false,
                }),
            },
        };
    }

    /** A Type root's `<name>Type`, always required, and its `<name>Properties`. */
    const typeFields = ((rootId) => {
        const type = {
            'title': `${model.label(rootId)} Type`,
            'description': `Which kind of ${model.label(rootId)} this is.`,
            'type': 'string',
            'x-controlledSubtypes': json.typeValues(rootId),
        };
        // Inside the open object every property is optional: which ones apply depends on the Subclass.
        const { properties } = rowsToProperties(json.bagRows(rootId).map((row) => ({ ...row, required: false })));
        return {
            fields: {
                [json.typeKey(rootId)]: type,
                [json.bagKey(rootId)]: {
                    type: ['object', 'null'],
                    title: `${model.label(rootId)} Properties`,
                    description: `Properties of particular kinds of ${model.label(rootId)}, chosen by its ${json.typeKey(rootId)}.`,
                    properties,
                    additionalProperties: true,
                },
            },
        };
    });

    /**
     * An `edges` object: by verb, then by the type of Entity at the other end, as v3.0 has it. For
     * one Entity it holds the verb directions that start at it or above it; shared (`holder` null),
     * every Entity's. A direction reaches the classes covering its far end (`edgeCover`, as RDF's
     * does) and those beneath, each written as the Entity a document holds it as. One leading to a
     * class no document holds (an abstract root) names no type, so the verb accepts any, unless it has
     * exceptions.
     */
    const edgesSchema = ((holder) => {
        const properties = {};
        model.edgeEnds().filter(({ edge, end, from }) => end.verb && (holder === null || model.edgeReach(edge, from).includes(holder)))
            .forEach(({ edge, end, to }) => {
                const key = json.verbKey(end.verb);
                properties[key] ??= { type: ['object', 'null'], properties: {} };
                if (!json.jsonEntityOf(edge[to]) && !edge.except?.[to]) return;
                new Set(model.edgeReach(edge, to).map(json.jsonEntityOf).filter(Boolean)).forEach((entity) => {
                    properties[key].properties[json.className(entity)] = {
                        title: model.label(entity),
                        type: ['array', 'null'],
                        items: { anyOf: [REFERENCE, ref(entity)] },
                    };
                });
            });
        return { type: ['object', 'null'], title: 'Edges', properties, additionalProperties: true };
    });

    const classDef = ((classId) => {
        const { properties, required } = rowsToProperties(json.topRows(classId));
        if (json.typeRoot(classId) === classId) {
            const typed = typeFields(classId);
            Object.assign(properties, typed.fields);
            required.push(json.typeKey(classId));
        }
        const entity = model.isEntity(classId);
        const def = {
            type: 'object',
            title: model.label(classId),
            description: model.term(classId).definition,
            properties: entity
                ? {
                    entityType: { title: 'Entity Type', const: json.className(classId) },
                    schemaVersion: { title: 'Schema Version', enum: [model.raw.version.json.schemaVersion] },
                    ...properties,
                    edges: layout.edges ? { $ref: layout.edges } : edgesSchema(classId),
                }
                : properties,
        };
        const allRequired = entity ? ['entityType', 'schemaVersion', ...required] : required;
        if (allRequired.length) def.required = allRequired;
        def.additionalProperties = false;
        return def;
    });

    const schema = {
        $schema: 'https://json-schema.org/draft/2019-09/schema',
        $id: model.raw.version.json.schemaVersion,
        title: `OMC-JSON ${model.raw.version.label} (generated from the meta-model)`,
        $comment: 'GENERATED from model.json. Do not edit.',
        $defs: {},
    };
    // A reference holds the row every Entity has that the Version's JSON settings name: in OMC, the identifier.
    const referenceRow = json.jsonEntities().map((id) => model.allRows(id).find((row) => row.property === model.raw.version.json.referenceProperty))
        .find(Boolean);
    const referenceKey = referenceRow && json.jsonKey(referenceRow.property);
    // Each definition with its path. A class the model holds at the reference's path replaces this one.
    const placements = [[REFERENCE.$ref, {
        type: ['object', 'null'],
        title: 'Reference',
        description: 'A reference to an Entity by its identifier.',
        properties: referenceRow ? { [referenceKey]: rowOrRef({ ...referenceRow, required: true }) } : {},
        required: referenceRow ? [referenceKey] : [],
        additionalProperties: false,
    }]];
    const entities = json.jsonEntities();
    [...json.jsonPropertyClasses(), ...entities].forEach((id) => placements.push([classPath(id), classDef(id)]));
    placedProperties.forEach((value, path) => placements.push([path, value]));
    if (layout.edges) placements.push([layout.edges, edgesSchema(null)]);

    // Where a document's top level is: one Entity, an array of them, or an entity map of arrays.
    const anyEntity = { oneOf: entities.map(ref) };
    const rootEntity = layout.rootEntity ? { $ref: layout.rootEntity } : anyEntity;
    if (layout.rootEntity) placements.push([layout.rootEntity, anyEntity]);
    const top = [rootEntity, { type: 'array', items: rootEntity }];
    // A model holding the entity map as a class has it placed with the classes.
    if (layout.entityMap && !Object.values(layout.classes ?? {}).includes(layout.entityMap)) {
        placements.push([layout.entityMap, {
            title: 'Entity Map',
            description: 'An object keyed by entity type, each property holding an array of entities of that type or references to them. Every instantiable entity type has a slot here.',
            ...entityMapOf(entities),
        }]);
    }
    if (layout.entityMap) top.unshift({ $ref: layout.entityMap });

    // Shallow paths first, so a definition kept inside another (Identifier, inside `identifier`'s
    // items) is written into its holder rather than overwritten by it.
    const depth = ((path) => path.split('/').length);
    placements.map((entry, at) => [...entry, at])
        .sort((a, b) => depth(a[0]) - depth(b[0]) || a[2] - b[2])
        .forEach(([path, value]) => place(schema, path, value));
    schema.oneOf = top;
    return schema;
}

/**
 * The subclass table as its own file, for a validator to check what the schema leaves open: which
 * keys each Type value allows inside `<name>Properties`, inherited ones included.
 *
 * @param {object} model - From `openModel`
 * @returns {object}
 */
export function genSubclassTable(model) {
    return {
        $comment: 'GENERATED from model.json. Do not edit.',
        schemaVersion: model.raw.version.json.schemaVersion,
        roots: openJson(model).subclassTable(),
    };
}
