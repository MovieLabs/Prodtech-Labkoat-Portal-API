/**
 * What an editor shows of one record as OMC-JSON writes it: the names JSON gives it, the name each
 * override in its `json` block would replace, and the part of the generated schema it makes.
 *
 * @module model/serializations/json/view
 */

import { genEdgeRows } from '../../build/edgeRows.js';
import { edgeNames } from '../edgeNames.js';
import { lastMade } from '../lastMade.js';

import { openJson } from './openJson.js';
import { datatypeSchema, genJsonSchema, pointerAt } from './schema.js';

const schemaOf = lastMade(genJsonSchema);
const rowsOf = lastMade(genEdgeRows);

/**
 * Every JSON name in the model, by record, for a tree drawn in JSON's names.
 *
 * @param {object} model - From `openModel`
 * @returns {{classes: object, datatypes: object, properties: object, rows: object, vocabularies: object, values: object,
 *   edges: object, verbs: object, notes: {classes: Object<string, string>, rows: Object<string, string>}}}
 */
export function jsonNames(model) {
    const json = openJson(model);
    const { raw } = model;
    return {
        // A class a Type chooses is known in JSON by its Type value.
        classes: Object.fromEntries(Object.keys(raw.classes).map((id) => [id, json.isTyped(id) ? json.typeValue(id) : json.className(id)])),
        datatypes: {},
        properties: Object.fromEntries(model.propertyIds().map((id) => [id, json.jsonKey(id)])),
        // Each row by `<class>|<property>` of the class it is the own row of: one property's rows can take different keys.
        rows: Object.fromEntries(Object.keys(raw.classes).flatMap((id) => model.ownRows(id).map((row) => [`${id}|${row.property}`, json.rowKey(row)]))),
        vocabularies: {},
        values: Object.fromEntries(Object.keys(raw.vocabularies).map((id) => [id,
            Object.fromEntries(model.listedValues(id).map((value) => [value.term, json.valueName(id, value)]))])),
        // A direction is its verb's key under `edges`, or the keys leading to its property.
        ...edgeNames(model, ((one) => (one.end.verb ? json.verbKey(one.end.verb) : json.keysAlong(one.holder, one.end.path).join('.'))), json.verbKey),
        notes: concreteClassNotes(model, json),
    };
}

/**
 * What JSON writes in place of each abstract Entity, in words: on the class, and on each row naming
 * one, by `<class>|<property>` of the class the row is written on.
 *
 * @param {object} model - From `openModel`
 * @param {object} json - From `openJson`
 * @returns {{classes: Object<string, string>, rows: Object<string, string>}}
 */
const concreteClassNotes = ((model, json) => {
    const count = ((id) => {
        const n = json.concreteClasses([id]).length;
        return `${n} concrete class${n === 1 ? '' : 'es'}`;
    });
    const expanded = Object.keys(model.raw.classes).filter(json.isExpanded);
    const rows = {};
    Object.keys(model.raw.classes).forEach((classId) => model.ownRows(classId).forEach((row) => {
        const named = model.classTypes(row).filter(json.isExpanded);
        if (!named.length) return;
        rows[`${classId}|${row.property}`] = json.isMapRow(row) && (row.types.length === 1)
            ? `JSON writes it as ${json.mapName(named[0])}: an object keyed by each of the ${count(named[0])} of ${model.label(named[0])}.`
            : `JSON writes ${named.map(model.label).join(', ')} as ${json.isMapRow(row) ? 'an object keyed by each of its concrete classes' : `one of its concrete classes (${named.map(json.oneOfName).join(', ')})`}.`;
    }));
    return {
        classes: Object.fromEntries(expanded.map((id) => [id,
            `JSON has no abstract classes, so it writes ${model.label(id)} as its ${count(id)}: a list as ${json.mapName(id)}, a single one as ${json.oneOfName(id)}.`])),
        rows,
    };
});

/**
 * @param {object} model - From `openModel`
 * @param {'version'|'class'|'property'|'vocabulary'|'datatype'|'edge'|'verb'} kind
 * @param {string} key
 * @returns {{facts: Array<{label: string, value: string}>, derived: object,
 *   paths?: Array<{path: string[], text: string}>, snippet: {language: string, text: string}|null}} `paths`
 *   is each row path in a class's block as JSON writes it
 */
export function jsonView(model, kind, key) {
    const json = openJson(model);
    const { raw } = model;
    const schema = schemaOf(model);
    const text = ((value) => ({ language: 'json', text: JSON.stringify(value, null, 2) }));
    const defOf = ((classId) => pointerAt(schema, json.definitionPath(classId)));

    if (kind === 'version') {
        const top = { ...schema, $defs: Object.fromEntries(Object.keys(schema.$defs).map((name) => [name, '…'])) };
        return {
            facts: [
                { label: 'Definitions', value: String([...json.jsonEntities(), ...json.jsonPropertyClasses()].length) },
                { label: 'Entities', value: json.jsonEntities().map(json.className).sort().join(', ') },
            ],
            derived: {},
            snippet: text(top),
        };
    }

    if (kind === 'class') {
        const root = json.typeRoot(key);
        const facts = [];
        let snippet = null;
        if (json.isTyped(key)) {
            // A class a Type chooses has no definition of its own: it is its root's, with a subtype value.
            const entity = json.jsonEntityOf(key);
            facts.push(entity ? { label: 'entityType', value: json.className(entity) } : { label: 'Name', value: json.className(root) });
            facts.push({ label: json.typeKey(root), value: json.typeValue(key) });
            snippet = text(genJsonSchema(model, { forClass: key }));
        } else {
            // An Entity is named by its entityType; any other class by the definition it is written as.
            if (json.jsonEntities().includes(key)) facts.push({ label: 'entityType', value: json.className(key) });
            else facts.push({ label: 'Name', value: json.className(key) });
            if (root === key) {
                facts.push({ label: json.typeKey(key), value: json.typeValues(key).join(', ') });
                facts.push({ label: 'Properties object', value: json.bagKey(key) });
            }
            const def = defOf(key);
            // An Entity's definition refers to the edges every Entity shares; shown with its own.
            const edges = def && json.jsonEntities().includes(key) ? genJsonSchema(model, { forClass: key }).properties.edges : null;
            snippet = def ? text(edges ? { ...def, properties: { ...def.properties, edges } } : def) : null;
            if (!def) facts.push({ label: 'Not written', value: 'No definition: an abstract class.' });
        }
        // Each row path in the block, as JSON writes it: the merge key's parts as dotted keys.
        const paths = (model.cls(key).json?.mergeKey ?? []).map((path) => ({ path, text: json.keysAlong(key, path).join('.') }));
        // An Entity's name is its entityType, so it has no override; short segments are kept for dotted values but not offered.
        const hidden = [...(model.isEntity(key) && !json.isTyped(key) ? ['name'] : []), 'typeField.shortSegments'];
        return {
            facts, derived: { name: json.derivedClassName(key) }, hidden, paths, snippet,
        };
    }

    if (kind === 'property') {
        const on = model.holders(key).filter((id) => !json.isTyped(id));
        const keys = json.keysOf(key);
        const keyOn = ((def) => keys.find((one) => def?.properties?.[one]));
        const holder = on.find((id) => keyOn(defOf(id)));
        const typedHolder = model.holders(key).find((id) => json.isTyped(id));
        const bagOf = typedHolder && defOf(json.typeRoot(typedHolder))?.properties?.[json.bagKey(json.typeRoot(typedHolder))];
        const shownKey = holder ? keyOn(defOf(holder)) : keyOn(bagOf);
        let fragment = holder ? defOf(holder).properties[shownKey] : null;
        if (!fragment && shownKey) fragment = bagOf.properties[shownKey];
        if (fragment?.$ref) fragment = { $ref: fragment.$ref, ...pointerAt(schema, fragment.$ref) };
        return {
            facts: [
                { label: keys.length > 1 ? 'Keys' : 'Key', value: keys.join(', ') || json.jsonKey(key) },
                { label: 'On', value: model.holders(key).map((id) => (json.isTyped(id) ? json.typeValue(id) : json.className(id))).join(', ') || 'no class' },
            ],
            derived: { name: json.derivedKeysOf(key).join(', ') || json.derivedKey(key) },
            snippet: fragment ? text({ [shownKey]: fragment }) : null,
        };
    }

    if (kind === 'datatype') {
        const users = [...new Set(model.rowsOfDatatype(key).map(json.rowKey))];
        return {
            facts: [{ label: 'Written inline at', value: users.join(', ') || 'no property' }],
            derived: {},
            snippet: text(datatypeSchema(model, key)),
        };
    }

    if (kind === 'vocabulary') {
        const vocabulary = raw.vocabularies[key];
        const names = model.listedValues(key).map((value) => json.valueName(key, value));
        const keys = [...new Set(model.rowsUsing(key).map(json.rowKey))];
        return {
            facts: [{ label: 'Used by', value: keys.join(', ') || 'no property' }],
            derived: {},
            snippet: text(vocabulary.strictness === 'closed' ? { enum: names } : { 'x-controlledValues': names }),
        };
    }

    // An edge or a verb as OMC-JSON stores it: the rows omc-util's edge table is built from.
    if (kind === 'edge' || kind === 'verb') {
        const { document } = rowsOf(model);
        const shown = ((row) => ({
            on: row.domain, path: row.path, allowed: row.allowed, ...(row.maxItems !== undefined ? { maxItems: row.maxItems } : {}), inverse: row.inverse?.path ?? null,
        }));
        if (kind === 'edge') {
            const rows = document.rows.filter((row) => row.edges.includes(key));
            const ends = model.edgeEnds().filter((one) => one.edge.id === key);
            return {
                facts: ends.map((one) => ({
                    label: one.side === 'forward' ? 'Forward' : 'Reverse',
                    value: one.end.verb ? `edges.${json.verbKey(one.end.verb)}` : json.keysAlong(one.holder, one.end.path).join('.'),
                })),
                derived: {},
                snippet: { ...text(rows.map(shown)), title: 'Where OMC-JSON stores it' },
            };
        }
        const verbKey = json.verbKey(key);
        const pair = model.verb(key)?.pair;
        return {
            facts: [{ label: 'Key', value: verbKey }, ...(pair ? [{ label: 'Pairs with', value: json.verbKey(pair) }] : [])],
            derived: { name: json.derivedVerbKey(key) },
            snippet: { ...text(document.rows.filter((row) => row.bucket === 'edges' && row.predicate === verbKey).map(shown)), title: 'Where OMC-JSON stores it' },
        };
    }
    return { facts: [], derived: {}, snippet: null };
}
