/**
 * model.json → OMC-JSON Schema (draft 2019-09, as v3.0 is).
 *
 * The rules: every optional property also accepts null, required ones do not; a value property with
 * max above 1 is an array; an intrinsic edge is always an array of references; a Mixin's properties
 * are written into each class taking it in; properties every Subclass shares are top level,
 * Subclass-specific ones go in an open `<name>Properties`; no if/then. A class is closed when its
 * record says so. The Line's layout map puts definitions at the $ref paths consumers follow.
 *
 * @module model/generators/jsonSchema
 */

const DATATYPE = {
    string: { type: 'string' },
    integer: { type: 'integer' },
    number: { type: 'number' },
    boolean: { type: 'boolean' },
    date: { type: 'string', format: 'date' },
    dateTime: { type: 'string', format: 'date-time' },
    // A uri is a string; `format: uri` is written only when the property asks for it.
    uri: { type: 'string' },
    any: {},
};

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

/**
 * @param {object} model - From `openModel`
 * @returns {object} The schema
 */
export function genJsonSchema(model) {
    const layout = model.raw.line.json.layout ?? {};
    const classPath = ((classId) => layout.classes?.[model.className(classId)] ?? `#/$defs/${model.className(classId)}`);
    const ref = ((classId) => ({ $ref: classPath(classId) }));
    const REFERENCE = { $ref: layout.reference ?? '#/$defs/reference' };
    const placedProperties = new Map();

    /** The schema for one value of a property, before cardinality. */
    const valueSchema = ((propertyId) => {
        const p = model.prop(propertyId);
        const alternatives = p.types.map((type) => {
            const classId = model.classIdOf(type);
            return classId ? ref(classId) : { ...DATATYPE[type] };
        });
        // Several datatypes with nothing but `type` merge into one type list, as v3.0 writes them.
        const typeOnly = alternatives.every((s) => Object.keys(s).length === 1 && typeof s.type === 'string');
        let schema;
        if (alternatives.length === 1) schema = alternatives[0];
        else schema = typeOnly ? { type: alternatives.map((s) => s.type) } : { anyOf: alternatives };
        if (p.minimum_value !== undefined) schema = { ...schema, minimum: p.minimum_value };
        if (p.maximum_value !== undefined) schema = { ...schema, maximum: p.maximum_value };
        if (p.format) schema = { ...schema, format: p.format };
        if (p.pattern) schema = { ...schema, pattern: p.pattern };
        if (p.vocabulary) {
            const vocabulary = model.raw.vocabularies[p.vocabulary];
            const notations = vocabulary.values.map((value) => value.notation);
            schema = vocabulary.strictness === 'closed' ? { ...schema, enum: notations } : { ...schema, 'x-controlledValues': notations };
        }
        return schema;
    });

    /** The schema for a property on a class row, cardinality and nullability applied. */
    const rowSchema = ((row) => {
        const describe = { title: model.label(row.property), description: model.term(row.property).definition };
        if (model.prop(row.property).status === 'deprecated') describe.deprecated = true;
        let schema;
        if (model.isIntrinsic(row.property)) {
            const targets = model.classTypes(row.property).filter(model.isEntity);
            schema = { type: 'array', items: { anyOf: [REFERENCE, ...targets.map(ref)] } };
            if (row.max !== null) schema.maxItems = row.max;
            if (row.min > 0) schema.minItems = row.min;
        } else if (row.max === null || row.max > 1) {
            schema = { type: 'array', items: valueSchema(row.property) };
            if (row.max !== null) schema.maxItems = row.max;
            if (row.min > 0) schema.minItems = row.min;
        } else {
            schema = valueSchema(row.property);
        }
        if (row.min === 0) schema = nullable(schema);
        return { ...describe, ...schema };
    });

    /** A row's schema, or a $ref to where the layout keeps that property's schema. */
    const rowOrRef = ((row) => {
        const path = layout.properties?.[model.jsonKey(row.property)];
        if (!path) return rowSchema(row);
        if (!placedProperties.has(path)) placedProperties.set(path, rowSchema(row));
        return { $ref: path };
    });

    const rowsToProperties = ((rows) => {
        const properties = {};
        const required = [];
        rows.forEach((row) => {
            properties[model.jsonKey(row.property)] = rowOrRef(row);
            if (row.min > 0) required.push(model.jsonKey(row.property));
        });
        return { properties, required };
    });

    /** The open object holding the properties only some Subclasses have, or null for a class no value selects among. */
    const subclassProperties = ((rootId) => {
        if (model.selectionRoot(rootId) !== rootId || !model.subclasses(rootId).length) return null;
        const rows = model.subclassOnlyRows(rootId);
        // Inside the open object every property is optional: which ones apply depends on the Subclass.
        const { properties } = rowsToProperties(rows.map((row) => ({ ...row, min: 0 })));
        const name = model.className(rootId);
        return {
            name: `${name[0].toLowerCase()}${name.slice(1)}Properties`,
            schema: {
                type: ['object', 'null'],
                title: `${model.label(rootId)} Properties`,
                description: `Properties of particular kinds of ${model.label(rootId)}, chosen by its ${model.label(model.selectorOf(rootId))}.`,
                properties,
                additionalProperties: true,
            },
        };
    });

    /**
     * An `edges` object: by verb, then by the type of Entity at the other end, as v3.0 has it. For
     * one Entity it holds that Entity's ends; shared (`holder` null), every Entity's. An end
     * reaching an abstract class names no type, so the verb accepts any.
     */
    const edgesSchema = ((holder) => {
        const properties = {};
        model.edgeEnds().filter(({ end, holder: at }) => end.placement === 'edges' && end.json && (holder === null || at === holder))
            .forEach(({ end, target }) => {
                properties[end.verb] ??= { type: ['object', 'null'], properties: {} };
                // A Subclass is written as the Entity a document holds it as.
                const entity = model.jsonEntityOf(target);
                if (!entity) return;
                properties[end.verb].properties[model.className(entity)] = {
                    title: model.label(entity),
                    type: ['array', 'null'],
                    items: { anyOf: [REFERENCE, ref(entity)] },
                };
            });
        return { type: ['object', 'null'], title: 'Edges', properties, additionalProperties: true };
    });

    const classDef = ((classId) => {
        const { properties, required } = rowsToProperties(model.allRows(classId));
        const sub = subclassProperties(classId);
        if (sub) properties[sub.name] = sub.schema;
        const entity = model.isEntity(classId);
        const def = {
            type: 'object',
            title: model.label(classId),
            description: model.term(classId).definition,
            properties: entity
                ? {
                    entityType: { title: 'Entity Type', const: model.className(classId) },
                    schemaVersion: { title: 'Schema Version', enum: [model.raw.line.json.schemaVersion] },
                    ...properties,
                    edges: layout.edges ? { $ref: layout.edges } : edgesSchema(classId),
                }
                : properties,
        };
        const allRequired = entity ? ['entityType', 'schemaVersion', ...required] : required;
        if (allRequired.length) def.required = allRequired;
        if (model.cls(classId).closed) def.additionalProperties = false;
        return def;
    });

    const schema = {
        $schema: 'https://json-schema.org/draft/2019-09/schema',
        $id: model.raw.line.json.schemaVersion,
        title: `OMC-JSON ${model.raw.line.label} (generated from the meta-model)`,
        $comment: 'GENERATED from model.json. Do not edit.',
        $defs: {},
    };
    const identifierClass = Object.keys(model.raw.classes).find((id) => model.token(id) === 'identifier');
    const identifierRow = { property: identifierClass, min: 1, max: null };
    // Each definition with its path. A class the model holds at the reference's path replaces this one.
    const placements = [[REFERENCE.$ref, {
        type: ['object', 'null'],
        title: 'Reference',
        description: 'A reference to an Entity by its identifier.',
        properties: { identifier: rowOrRef(identifierRow) },
        required: ['identifier'],
        additionalProperties: false,
    }]];
    const entities = model.jsonEntities();
    [...model.jsonUtilities(), ...entities].forEach((id) => placements.push([classPath(id), classDef(id)]));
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
            type: ['object'],
            title: 'Entity Map',
            properties: Object.fromEntries(entities.map((id) => [model.className(id), {
                type: ['array', 'null'],
                title: model.label(id),
                items: { anyOf: [REFERENCE, ref(id)] },
            }])),
            additionalProperties: false,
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
