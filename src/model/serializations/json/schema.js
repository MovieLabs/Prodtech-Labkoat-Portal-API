/**
 * model.json → OMC-JSON Schema (draft 2019-09, as v3.0 is).
 *
 * The rules: every optional property also accepts null, required ones do not; a property with a
 * cardinality is an array, its minItems and maxItems from it, a required one holding at least one;
 * an intrinsic edge is always an array of references, of at most one where it has no cardinality,
 * unless it is a list over an abstract Entity: a map of its concrete classes (an object of such
 * arrays, one per entityType), written once and referred to. A class with a Type field (its `json`
 * block says so)
 * gets `<name>Type`, listing itself and its Subclasses, and an open `<name>Properties` holding the
 * properties only some Subclasses have; no if/then. Every class is closed.
 *
 * Where a definition sits follows from the model: a class at
 * `$defs/<entities|propertyClasses>/properties/<group>/properties/<Name>`, its group the subset
 * `groupOf` gives; the format's own definitions (reference, any one Entity, the entity map, the
 * edges object every Entity shares) at `$defs/<name>`, and beside them the map and the "one of" of
 * any other abstract Entity a definition names. A document's top level is an entity map, one
 * Entity, or an array.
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

/** Where the format's own definitions sit: no class is placed at these. */
const FORMAT = {
    reference: '#/$defs/reference', rootEntity: '#/$defs/rootEntity', entityMap: '#/$defs/entityMap', edges: '#/$defs/edges',
};
/** The two kinds a class's definition is filed under, with their titles. */
const KINDS = { entities: 'Entities', propertyClasses: 'Property classes' };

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
 * The schema, or, given `forClass`, the schema for one Entity or one value of a Type field: its
 * definition (a Type root's, for a class a Type chooses), by `$ref` into the published schema. A
 * Type is fixed to that value and the properties object closed to the keys that class allows,
 * inherited ones included, each required where its row is; an Entity's `edges` name the edges that
 * class has, where the published schema shares one object among every Entity. The edges objects are
 * open, so this names what is expected without refusing other edges. It is made on request for a
 * validator and the editor, and never published.
 *
 * @param {object} model - From `openModel`
 * @param {{forClass?: string}} [options] - `forClass`: an Entity, or a class a Type field chooses
 * @returns {object} The schema
 */
export function genJsonSchema(model, { forClass = undefined } = {}) {
    const json = openJson(model);
    /** The abstract Entities a definition names, by the form JSON writes them in. */
    const expanded = { map: new Set(), oneOf: new Set() };
    const formatPath = ((name) => `#/$defs/${name}`);
    /**
     * A class's definition. A class a Type chooses has none of its own: it is its Type root's, with the
     * Type one of the values it or a class beneath it is written with; with no such value (all of them
     * abstract), the root's as it is. An abstract Entity has none either: it is one of its concrete classes.
     */
    const ref = ((classId) => {
        if (json.isExpanded(classId)) {
            expanded.oneOf.add(classId);
            return { $ref: formatPath(json.oneOfName(classId)) };
        }
        if (!json.isTyped(classId)) return { $ref: json.definitionPath(classId) };
        const rootId = json.typeRoot(classId);
        const values = [classId, ...model.descendants(classId)].filter((id) => !model.cls(id).abstract).map(json.typeValue);
        if (!values.length) return { $ref: json.definitionPath(rootId) };
        return {
            allOf: [{ $ref: json.definitionPath(rootId) }],
            required: [json.typeKey(rootId)],
            properties: { [json.typeKey(rootId)]: values.length === 1 ? { const: values[0] } : { enum: values } },
        };
    });
    const REFERENCE = { $ref: FORMAT.reference };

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
    /** A map row: the shared map of the one class it ranges over, otherwise its own object over the concrete classes of them all. */
    const mapRowSchema = ((row) => {
        const classes = model.classTypes(row);
        if (classes.length === 1 && row.types.length === 1) {
            expanded.map.add(classes[0]);
            return { $ref: formatPath(json.mapName(classes[0])) };
        }
        return entityMapOf(json.concreteClasses(classes));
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
        if (json.isMapRow(row)) {
            schema = mapRowSchema(row);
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

    const rowsToProperties = ((rows) => {
        const properties = {};
        const required = [];
        rows.forEach((row) => {
            properties[json.jsonKey(row.property)] = rowSchema(row);
            if (row.required) required.push(json.jsonKey(row.property));
        });
        return { properties, required };
    });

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
                    edges: { $ref: FORMAT.edges },
                }
                : properties,
        };
        const allRequired = entity ? ['entityType', 'schemaVersion', ...required] : required;
        if (allRequired.length) def.required = allRequired;
        def.additionalProperties = false;
        return def;
    });

    if (forClass) {
        const rootId = json.typeRoot(forClass);
        if (!rootId && !json.jsonEntities().includes(forClass)) throw new Error(`${forClass} is neither an Entity nor chosen by a Type field`);
        const id = model.raw.version.json.schemaVersion;
        const properties = {};
        const required = [];
        if (rootId) {
            const own = new Set(model.allRows(rootId).map((row) => row.property));
            const bagged = model.allRows(forClass).filter((row) => json.isBagged(rootId, row.property) || !own.has(row.property));
            const bag = rowsToProperties(bagged);
            properties[json.typeKey(rootId)] = { const: json.typeValue(forClass) };
            properties[json.bagKey(rootId)] = refsAgainst(id, {
                type: bag.required.length ? 'object' : ['object', 'null'],
                properties: bag.properties,
                ...(bag.required.length ? { required: bag.required } : {}),
                additionalProperties: false,
            });
            required.push(json.typeKey(rootId));
        }
        if (model.isEntity(forClass)) properties.edges = refsAgainst(id, edgesSchema(forClass));
        return {
            $schema: 'https://json-schema.org/draft/2019-09/schema',
            title: rootId ? `${model.label(rootId)}: ${model.label(forClass)}` : model.label(forClass),
            $comment: `GENERATED on request for one ${rootId ? json.typeKey(rootId) : 'entityType'}; not published. Its $refs are into ${id}.`,
            allOf: [refsAgainst(id, ref(rootId ?? forClass))],
            type: 'object',
            ...(required.length ? { required } : {}),
            properties,
        };
    }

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
    const entities = json.jsonEntities();
    const anyEntity = { oneOf: entities.map(ref) };
    // The format's own definitions first, then each class's, filed by kind and group.
    const placements = [
        [FORMAT.reference, {
            type: ['object', 'null'],
            title: 'Reference',
            description: 'A reference to an Entity by its identifier.',
            properties: referenceRow ? { [referenceKey]: rowSchema({ ...referenceRow, required: true }) } : {},
            required: referenceRow ? [referenceKey] : [],
            additionalProperties: false,
        }],
        [FORMAT.rootEntity, anyEntity],
        [FORMAT.edges, edgesSchema(null)],
        [FORMAT.entityMap, {
            title: 'Entity Map',
            description: 'An object keyed by entity type, each property holding an array of entities of that type or references to them. Every instantiable entity type has a slot here.',
            ...entityMapOf(entities),
        }],
        ...[...json.jsonPropertyClasses(), ...entities].map((id) => [json.definitionPath(id), classDef(id)]),
    ];
    placements.forEach(([path, value]) => place(schema, path, value));
    // Every other abstract Entity a definition names, written once. Their keys and alternatives name only concrete classes.
    const rootId = model.raw.version.entity;
    [...expanded.map].filter((id) => id !== rootId).forEach((id) => place(schema, formatPath(json.mapName(id)), {
        title: `${model.label(id)} Map`,
        description: `An object keyed by entity type, each property holding an array of entities of that type or references to them: one for each concrete class of ${model.label(id)}.`,
        ...entityMapOf(json.concreteClasses([id])),
    }));
    [...expanded.oneOf].filter((id) => id !== rootId).forEach((id) => place(schema, formatPath(json.oneOfName(id)), {
        title: model.label(id),
        description: `One of the concrete classes of ${model.label(id)}.`,
        oneOf: json.concreteClasses([id]).map(ref),
    }));
    // Each kind and group a definition is filed under is titled, for a reader of the schema.
    const subsets = model.raw.version.subsets ?? {};
    Object.entries(KINDS).forEach(([kind, title]) => {
        const held = schema.$defs[kind];
        if (!held) return;
        held.title = title;
        Object.entries(held.properties).filter(([name]) => subsets[name]).forEach(([name, group]) => {
            group.title = subsets[name].title ?? name;
        });
    });
    // A document's top level: an entity map of arrays, one Entity, or an array of them.
    schema.oneOf = [{ $ref: FORMAT.entityMap }, { $ref: FORMAT.rootEntity }, { type: 'array', items: { $ref: FORMAT.rootEntity } }];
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
