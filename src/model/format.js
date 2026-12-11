/**
 * The shape of a Version's model.json: the model's own part (`format.schema.json`), with each
 * serialization's block added to the records it describes, under the serialization's name. A
 * block is optional unless its serialization requires it.
 *
 * @module model/format
 */

import { readFileSync } from 'node:fs';

import { SERIALIZATIONS } from './serializations/index.js';

/** Where in the model's shape each kind of record's own properties are. */
const PLACES = {
    version: ['properties', 'version'],
    class: ['properties', 'classes', 'additionalProperties'],
    property: ['properties', 'properties', 'additionalProperties'],
    vocabulary: ['properties', 'vocabularies', 'additionalProperties'],
    datatype: ['properties', 'datatypes', 'additionalProperties'],
    subset: ['properties', 'version', 'properties', 'subsets', 'additionalProperties'],
    edge: ['properties', 'edges', 'items'],
    verb: ['properties', 'verbs', 'additionalProperties'],
    value: ['properties', 'vocabularies', 'additionalProperties', 'properties', 'values', 'items'],
};

/** Where else a kind's blocks go: an imported vocabulary's settings on a value take a value's blocks. */
const ALSO = { value: [['properties', 'vocabularies', 'additionalProperties', 'properties', 'valueSettings', 'additionalProperties']] };

let assembled = null;

/**
 * The whole shape, assembled once.
 *
 * @returns {object} A JSON Schema; callers must not change it
 */
export function formatSchema() {
    if (assembled) return assembled;
    const schema = JSON.parse(readFileSync(new URL('./format.schema.json', import.meta.url), 'utf8'));
    SERIALIZATIONS.forEach((serialization) => {
        Object.entries(serialization.blocks).forEach(([kind, block]) => {
            const place = PLACES[kind].reduce((node, key) => node[key], schema);
            if (place.properties[serialization.name]) throw new Error(`${serialization.name} is already a property of a ${kind} record`);
            place.properties[serialization.name] = block.schema;
            if (block.required) place.required = [...(place.required ?? []), serialization.name];
            (ALSO[kind] ?? []).forEach((path) => {
                path.reduce((node, key) => node[key], schema).properties[serialization.name] = block.schema;
            });
        });
    });
    assembled = schema;
    return schema;
}

/** The fields of a kind of record in the whole shape, each serialization's block among them. */
const fieldsOfKind = ((kind) => PLACES[kind].reduce((node, key) => node[key], formatSchema()).properties);

/**
 * What an editor needs of the shape without knowing how it is laid out: each serialization's block
 * on each kind of record it describes, and the values offered where a record's field is a choice.
 *
 * @returns {{blocks: Object<string, Object<string, object>>, choices: {datatypes: string[], bases: string[], listed: string[]}}}
 */
export function editingFormat() {
    const blocks = Object.fromEntries(SERIALIZATIONS.map((serialization) => [serialization.name,
        Object.fromEntries(Object.keys(serialization.blocks).map((kind) => [kind, fieldsOfKind(kind)[serialization.name]]))]));
    const rowTypes = fieldsOfKind('class').properties.items.properties.types.items.anyOf;
    return {
        blocks,
        choices: {
            datatypes: rowTypes.find((one) => one.enum).enum,
            bases: fieldsOfKind('datatype').base.enum,
            listed: fieldsOfKind('vocabulary').listed.enum,
        },
    };
}

/** Each serialization's class-block fields that list the class's own rows, as `[serialization, field]`. */
let rowFields = null;

/**
 * A class record with each serialization's lists of its own rows (`#/$defs/classRow`) kept to the
 * rows it has, a list left empty taken out: a row moved or removed leaves no setting naming it.
 *
 * @param {object} body - A class record's body
 * @returns {object} The body, or a copy where a list changed
 */
export function withRowListsInStep(body) {
    if (!rowFields) {
        rowFields = Object.entries(fieldsOfKind('class')).flatMap(([name, block]) => Object.entries(block.properties ?? {})
            .filter(([, field]) => field.type === 'array' && field.items?.$ref === '#/$defs/classRow')
            .map(([field]) => [name, field]));
    }
    const rows = new Set((body.properties ?? []).map((row) => row.property));
    let next = body;
    rowFields.forEach(([name, field]) => {
        const list = next[name]?.[field];
        if (!Array.isArray(list) || list.every((id) => rows.has(id))) return;
        const kept = list.filter((id) => rows.has(id));
        const { [field]: _gone, ...rest } = next[name];
        next = { ...next, [name]: kept.length ? { ...rest, [field]: kept } : rest };
    });
    return next;
}
