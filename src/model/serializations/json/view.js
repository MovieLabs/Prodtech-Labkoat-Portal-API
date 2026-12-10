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
 * @returns {{classes: object, datatypes: object, properties: object, vocabularies: object, values: object}}
 */
export function jsonNames(model) {
    const json = openJson(model);
    const { raw } = model;
    return {
        // A class a Type chooses is known in JSON by its Type value.
        classes: Object.fromEntries(Object.keys(raw.classes).map((id) => [id, json.isTyped(id) ? json.typeValue(id) : json.className(id)])),
        datatypes: {},
        properties: Object.fromEntries(model.propertyIds().map((id) => [id, json.jsonKey(id)])),
        vocabularies: {},
        values: Object.fromEntries(Object.entries(raw.vocabularies).map(([id, vocabulary]) => [id,
            Object.fromEntries(vocabulary.values.map((value) => [value.term, json.valueName(id, value)]))])),
        // A direction is its verb's key under `edges`, or the keys leading to its property.
        ...edgeNames(model, ((one) => (one.end.verb ? json.verbKey(one.end.verb) : json.keysAlong(one.holder, one.end.path).join('.'))), json.verbKey),
    };
}

/**
 * @param {object} model - From `openModel`
 * @param {'version'|'class'|'property'|'vocabulary'|'datatype'|'edge'|'verb'} kind
 * @param {string} key
 * @returns {{facts: Array<{label: string, value: string}>, derived: object, values?: Array<object>,
 *   paths?: Array<{path: string[], text: string}>, snippet: {language: string, text: string}|null}} `paths`
 *   is each row path in a class's block as JSON writes it
 */
export function jsonView(model, kind, key) {
    const json = openJson(model);
    const { raw } = model;
    const schema = schemaOf(model);
    const layout = raw.version.json.layout ?? {};
    const text = ((value) => ({ language: 'json', text: JSON.stringify(value, null, 2) }));
    const defOf = ((classId) => pointerAt(schema, layout.classes?.[json.className(classId)] ?? `#/$defs/${json.className(classId)}`));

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
            snippet = text(genJsonSchema(model, { subtype: key }));
        } else {
            // An Entity is named by its entityType; any other class by the definition it is written as.
            if (json.jsonEntities().includes(key)) facts.push({ label: 'entityType', value: json.className(key) });
            else facts.push({ label: 'Name', value: json.className(key) });
            if (root === key) {
                facts.push({ label: json.typeKey(key), value: json.typeValues(key).join(', ') });
                facts.push({ label: 'Properties object', value: json.bagKey(key) });
            }
            const def = defOf(key);
            snippet = def ? text(def) : null;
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
        const holder = on.find((id) => defOf(id)?.properties?.[json.jsonKey(key)]);
        const typedHolder = model.holders(key).find((id) => json.isTyped(id));
        let fragment = holder ? defOf(holder).properties[json.jsonKey(key)] : null;
        if (!fragment && typedHolder) fragment = defOf(json.typeRoot(typedHolder))?.properties?.[json.bagKey(json.typeRoot(typedHolder))]?.properties?.[json.jsonKey(key)];
        if (fragment?.$ref) fragment = { $ref: fragment.$ref, ...pointerAt(schema, fragment.$ref) };
        return {
            facts: [
                { label: 'Key', value: json.jsonKey(key) },
                { label: 'On', value: model.holders(key).map((id) => (json.isTyped(id) ? json.typeValue(id) : json.className(id))).join(', ') || 'no class' },
            ],
            derived: { name: json.derivedKey(key) },
            snippet: fragment ? text({ [json.jsonKey(key)]: fragment }) : null,
        };
    }

    if (kind === 'datatype') {
        const users = [...new Set(model.rowsOfDatatype(key).map((row) => json.jsonKey(row.property)))];
        return {
            facts: [{ label: 'Written inline at', value: users.join(', ') || 'no property' }],
            derived: {},
            snippet: text(datatypeSchema(model, key)),
        };
    }

    if (kind === 'vocabulary') {
        const vocabulary = raw.vocabularies[key];
        const names = vocabulary.values.map((value) => json.valueName(key, value));
        const keys = [...new Set(model.rowsUsing(key).map((row) => json.jsonKey(row.property)))];
        return {
            facts: [{ label: 'Used by', value: keys.join(', ') || 'no property' }],
            derived: {},
            values: vocabulary.values.map((value) => ({ term: value.term, name: json.valueName(key, value), derived: { name: json.valueName(key, value, { derived: true }) } })),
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
