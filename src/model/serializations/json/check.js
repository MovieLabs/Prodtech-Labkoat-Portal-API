/**
 * The JSON check: what the model must give for OMC-JSON to write it. Its names must not collide
 * where JSON uses them, every class with Subclasses must have a Type to say which, and each
 * override is listed.
 *
 * @module model/serializations/json/check
 */

import { openJson } from './openJson.js';

const KEY = /^[A-Za-z][A-Za-z0-9]*$/;

/**
 * @param {object} model - From `openModel`
 * @returns {Array<{severity: 'error'|'warning', where: string, message: string}>}
 */
export function checkJson(model) {
    const json = openJson(model);
    const { raw } = model;
    const findings = [];
    const add = ((severity, where, message) => findings.push({ severity, where, message }));
    const clash = ((names, where) => {
        const seen = new Map();
        names.forEach(([name, id]) => {
            if (seen.has(name) && seen.get(name) !== id) add('error', where, `${name} names both ${seen.get(name)} and ${id}`);
            seen.set(name, id);
        });
    });

    Object.entries(raw.classes).forEach(([id, c]) => {
        if (c.json?.name) add('warning', `class ${id}`, `name override: JSON ${json.isTyped(id) ? 'Type segment' : 'name'} ${c.json.name}`);
        if (c.json?.typeField && c.is_a && json.typeRoot(c.is_a)) {
            add('error', `class ${id}`, `has a Type field under ${model.label(json.typeRoot(c.is_a))}, which has one already`);
        }
        if (!json.isTyped(id) && !KEY.test(json.className(id))) add('error', `class ${id}`, `JSON name ${json.className(id)} is not letters and digits starting with a letter`);
        // A class with Subclasses needs a Type to say which one a document holds.
        if (model.hierarchyRoot(id) === id && model.inHierarchy(id) && !json.typeRoot(id)) {
            add('error', `class ${id}`, `${model.label(id)} has Subclasses, but nothing in JSON says which one a document holds: give it a Type field`);
        }
        const keys = model.allRows(id).filter((row) => raw.properties[row.property]).map((row) => [json.jsonKey(row.property), row.property]);
        if (json.typeRoot(id) === id) {
            keys.push([json.typeKey(id), `the Type field of ${id}`], [json.bagKey(id), `the properties object of ${id}`]);
            clash(model.subclassOnlyRows(id).filter((row) => raw.properties[row.property])
                .map((row) => [json.jsonKey(row.property), row.property]), `JSON keys of ${json.bagKey(id)} on ${id}`);
            clash(json.typeValues(id).map((value, at) => [value, [id, ...model.descendants(id)][at]]), `Type values of ${id}`);
        }
        clash(keys, `JSON keys of ${id}`);
    });

    Object.entries(raw.properties).forEach(([id, p]) => {
        if (p.json?.name) add('warning', `property ${id}`, `name override: JSON key ${p.json.name}`);
        if (!KEY.test(json.jsonKey(id))) add('error', `property ${id}`, `JSON key ${json.jsonKey(id)} is not letters and digits starting with a letter`);
    });

    Object.entries(raw.vocabularies).forEach(([id, vocabulary]) => {
        vocabulary.values.forEach((value) => {
            if (value.json?.name) add('warning', `vocabulary ${id}`, `name override: JSON value ${value.json.name} for ${model.label(value.term)}`);
        });
        clash(vocabulary.values.map((value) => [json.valueName(id, value), value.term]), `JSON values of ${id}`);
    });

    // Every class JSON writes as a definition of its own is named once.
    clash([...json.jsonEntities(), ...json.jsonUtilities()].map((id) => [json.className(id), id]), 'JSON definition names');

    return findings;
}
