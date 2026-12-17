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

/**
 * What each of the shape's named term ids names, by its definition's name: the kinds of record it
 * can be, and the text before the id where it is written with one (`class:<id>`). A narrowing names
 * a class where it is one, otherwise a value; the id being renamed is one or the other.
 */
const NAMES = {
    classId: { kinds: ['class'] },
    propertyId: { kinds: ['property'] },
    vocabularyId: { kinds: ['vocabulary'] },
    datatypeId: { kinds: ['datatype'] },
    verbId: { kinds: ['verb'] },
    valueId: { kinds: ['value'] },
    narrowId: { kinds: ['class', 'value'] },
    classType: { kinds: ['class'], prefix: 'class:' },
    datatypeType: { kinds: ['datatype'], prefix: 'datatype:' },
};

/**
 * A record's body with one record's id put in place of another's wherever the body names that
 * record, read from the shape: a class's id where the shape says a class is named, not where the
 * same term names a property. Everything else is left as it is.
 *
 * @param {string} recordKind - The kind of the record whose body it is
 * @param {object} body
 * @param {string} named - The kind of the record being renamed: class, property, vocabulary, datatype, verb or value
 * @param {string} from - Its id
 * @param {string} to - The id it takes
 * @param {boolean} [fromIsClass] - Whether `from` is also a class's: a narrowing then names the class, not a value
 * @returns {object} The body, or a copy where something changed
 */
export function renamedIn(recordKind, body, named, from, to, fromIsClass = false) {
    const schema = formatSchema();
    const names = ((node) => {
        const definition = node?.$ref?.startsWith('#/$defs/') ? node.$ref.slice('#/$defs/'.length) : null;
        if (!definition) return null;
        return NAMES[definition] ?? names(schema.$defs[definition]);
    });
    const resolved = ((node) => (node?.$ref?.startsWith('#/$defs/') ? resolved(schema.$defs[node.$ref.slice('#/$defs/'.length)]) : node));
    const swapText = ((node, text) => {
        const role = names(node);
        if (!role?.kinds.includes(named)) return text;
        if (role === NAMES.narrowId && named === 'value' && fromIsClass) return text;
        const prefix = role.prefix ?? '';
        return text === `${prefix}${from}` ? `${prefix}${to}` : text;
    });
    const rewrite = ((node, value) => {
        if (!node || value === null || value === undefined) return value;
        if (typeof value === 'string') {
            const swapped = swapText(node, value);
            if (swapped !== value) return swapped;
            const shape = resolved(node);
            return [...(shape.anyOf ?? []), ...(shape.oneOf ?? []), ...(shape.allOf ?? [])].reduce((text, branch) => (text === value ? swapText(branch, text) : text), value);
        }
        const shape = resolved(node);
        const branches = [...(shape.anyOf ?? []), ...(shape.oneOf ?? []), ...(shape.allOf ?? [])];
        return branches.reduce((now, branch) => rewrite(branch, now), rewriteOwn(shape, value));
    });
    /** A value rewritten by a shape's own items or properties, not its branches. */
    const rewriteOwn = ((shape, value) => {
        if (Array.isArray(value)) {
            if (!shape.items) return value;
            const next = value.map((one) => rewrite(shape.items, one));
            return next.some((one, at) => one !== value[at]) ? next : value;
        }
        if (typeof value !== 'object') return value;
        let changed = false;
        const next = Object.fromEntries(Object.entries(value).map(([key, inner]) => {
            const newKey = shape.propertyNames ? swapText(shape.propertyNames, key) : key;
            const field = shape.properties?.[key] ?? (typeof shape.additionalProperties === 'object' ? shape.additionalProperties : null);
            const newInner = rewrite(field, inner);
            if (newKey !== key || newInner !== inner) changed = true;
            return [newKey, newInner];
        }));
        return changed ? next : value;
    });
    return rewrite(PLACES[recordKind].reduce((node, key) => node[key], schema), body);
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
