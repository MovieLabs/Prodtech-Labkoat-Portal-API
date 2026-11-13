/**
 * What an editor shows of one record as OMC-JSON writes it: the names JSON gives it, the name each
 * override in its `json` block would replace, and the part of the generated schema it makes.
 *
 * @module model/serializations/json/view
 */

import { lastMade } from '../lastMade.js';

import { openJson } from './openJson.js';
import { genJsonSchema } from './schema.js';

const schemaOf = lastMade(genJsonSchema);

/** The definition a JSON pointer names in a schema. */
const at = ((schema, pointer) => pointer.replace(/^#\//, '').split('/').reduce((node, part) => node?.[part], schema));

/**
 * Every JSON name in the model, by record, for a tree drawn in JSON's names.
 *
 * @param {object} model - From `openModel`
 * @returns {{classes: object, properties: object, vocabularies: object, values: object}}
 */
export function jsonNames(model) {
    const json = openJson(model);
    const { raw } = model;
    return {
        // A class a Type chooses is known in JSON by its Type value.
        classes: Object.fromEntries(Object.keys(raw.classes).map((id) => [id, json.isTyped(id) ? json.typeValue(id) : json.className(id)])),
        datatypes: {},
        properties: Object.fromEntries(Object.keys(raw.properties).map((id) => [id, json.jsonKey(id)])),
        vocabularies: {},
        values: Object.fromEntries(Object.entries(raw.vocabularies).map(([id, vocabulary]) => [id,
            Object.fromEntries(vocabulary.values.map((value) => [value.term, json.valueName(id, value)]))])),
    };
}

/**
 * @param {object} model - From `openModel`
 * @param {'line'|'class'|'property'|'vocabulary'} kind
 * @param {string} key
 * @returns {{facts: Array<{label: string, value: string}>, derived: object, values?: Array<object>, snippet: {language: string, text: string}|null}}
 */
export function jsonView(model, kind, key) {
    const json = openJson(model);
    const { raw } = model;
    const schema = schemaOf(model);
    const layout = raw.line.json.layout ?? {};
    const text = ((value) => ({ language: 'json', text: JSON.stringify(value, null, 2) }));
    const defOf = ((classId) => at(schema, layout.classes?.[json.className(classId)] ?? `#/$defs/${json.className(classId)}`));

    if (kind === 'line') {
        const top = { ...schema, $defs: Object.fromEntries(Object.keys(schema.$defs).map((name) => [name, '…'])) };
        return {
            facts: [
                { label: 'Definitions', value: String([...json.jsonEntities(), ...json.jsonUtilities()].length) },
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
            // A class a Type chooses has no definition of its own: it is a value, and the keys it allows.
            const entry = json.subclassTable().find((one) => one.class === root)?.values.find((one) => one.class === key);
            facts.push({ label: 'Written as', value: `${json.typeKey(root)}: "${json.typeValue(key)}"` });
            facts.push({ label: 'Inside', value: json.className(json.jsonEntityOf(key) ?? root) });
            snippet = text({
                [json.typeKey(root)]: json.typeValue(key),
                [json.bagKey(root)]: Object.fromEntries((entry?.keys ?? []).filter((one) => !model.allRows(root).some((row) => json.jsonKey(row.property) === one.key))
                    .map((one) => [one.key, `${one.required ? 'required' : 'optional'}${one.cardinality ? ', a list' : ''}`])),
            });
        } else {
            facts.push({ label: 'Definition', value: json.className(key) });
            if (model.isEntity(key) && !model.cls(key).abstract) facts.push({ label: 'entityType', value: json.className(key) });
            if (root === key) {
                facts.push({ label: 'Type field', value: json.typeKey(key) });
                facts.push({ label: 'Type values', value: json.typeValues(key).join(', ') });
                facts.push({ label: 'Properties object', value: json.bagKey(key) });
            }
            const def = defOf(key);
            snippet = def ? text(def) : null;
            if (!def) facts.push({ label: 'Not written', value: model.kindOf(key) === 'mixin' ? 'A Mixin\'s rows are written into each class that takes it in.' : 'No definition: an abstract class.' });
        }
        return { facts, derived: { name: json.derivedClassName(key) }, snippet };
    }

    if (kind === 'property') {
        const on = model.domains(key).filter((id) => !json.isTyped(id));
        const holder = on.find((id) => defOf(id)?.properties?.[json.jsonKey(key)]);
        const typedHolder = model.domains(key).find((id) => json.isTyped(id));
        let fragment = holder ? defOf(holder).properties[json.jsonKey(key)] : null;
        if (!fragment && typedHolder) fragment = defOf(json.typeRoot(typedHolder))?.properties?.[json.bagKey(json.typeRoot(typedHolder))]?.properties?.[json.jsonKey(key)];
        if (fragment?.$ref) fragment = { $ref: fragment.$ref, ...at(schema, fragment.$ref) };
        return {
            facts: [
                { label: 'Key', value: json.jsonKey(key) },
                { label: 'On', value: model.domains(key).map((id) => (json.isTyped(id) ? json.typeValue(id) : json.className(id))).join(', ') || 'no class' },
            ],
            derived: { name: json.derivedKey(key) },
            snippet: fragment ? text({ [json.jsonKey(key)]: fragment }) : null,
        };
    }

    if (kind === 'datatype') {
        const d = model.datatype(key);
        const users = Object.keys(raw.properties).filter((id) => raw.properties[id].types.includes(`datatype:${key}`)).map(json.jsonKey);
        const written = { type: d.base };
        if (d.pattern !== undefined) written.pattern = d.pattern;
        if (d.minimum_value !== undefined) written.minimum = d.minimum_value;
        if (d.maximum_value !== undefined) written.maximum = d.maximum_value;
        if (d.json?.format) written.format = d.json.format;
        return {
            facts: [{ label: 'Written inline at', value: users.join(', ') || 'no property' }],
            derived: {},
            snippet: text(written),
        };
    }

    if (kind === 'vocabulary') {
        const vocabulary = raw.vocabularies[key];
        const names = vocabulary.values.map((value) => json.valueName(key, value));
        const keys = Object.keys(raw.properties).filter((id) => raw.properties[id].vocabulary === key).map(json.jsonKey);
        return {
            facts: [{ label: 'Used by', value: keys.join(', ') || 'no property' }],
            derived: {},
            values: vocabulary.values.map((value) => ({ term: value.term, name: json.valueName(key, value), derived: { name: json.valueName(key, value, { derived: true }) } })),
            snippet: text(vocabulary.strictness === 'closed' ? { enum: names } : { 'x-controlledValues': names }),
        };
    }
    return { facts: [], derived: {}, snippet: null };
}
