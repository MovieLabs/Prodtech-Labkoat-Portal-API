/**
 * The JSON check: what the model must give for OMC-JSON to write it. Its names must not collide
 * where JSON uses them, every class with Subclasses must have a Type to say which, the Version must
 * say what a reference holds, an Entity's merge key must reach values through its rows, and each
 * override is listed.
 *
 * @module model/serializations/json/check
 */

import { findingsList } from '../findings.js';

import { openJson } from './openJson.js';

const KEY = /^[A-Za-z][A-Za-z0-9]*$/;

/**
 * @param {object} model - From `openModel`
 * @returns {Array<{severity: 'error'|'warning', where: string, message: string}>}
 */
export function checkJson(model) {
    const json = openJson(model);
    const { raw } = model;
    const { findings, add, clash } = findingsList();

    // A reference to an Entity is written {key: value}, holding a property every Entity JSON writes has.
    const { referenceProperty } = raw.version.json;
    if (!referenceProperty) {
        add('error', 'version', 'nothing says what a reference to an Entity holds: name the property in the Version\'s JSON settings (Reference property)');
    } else {
        const without = json.jsonEntities().filter((id) => !model.allRows(id).some((row) => row.property === referenceProperty));
        if (without.length) add('error', 'version', `the reference property ${model.label(referenceProperty)} is not a row of ${without.map(model.label).join(', ')}`);
    }

    Object.entries(raw.classes).forEach(([id, c]) => {
        if (c.json?.name && model.isEntity(id) && !json.isTyped(id)) add('error', `class ${id}`, `name override ${c.json.name} on an Entity, whose name is its entityType`);
        else if (c.json?.name) add('warning', `class ${id}`, `name override: JSON ${json.isTyped(id) ? 'Type value' : 'name'} ${c.json.name}`);
        if (c.json?.typeField && c.is_a && json.typeRoot(c.is_a)) {
            add('error', `class ${id}`, `has a Type field under ${model.label(json.typeRoot(c.is_a))}, which has one already`);
        }
        if (!json.isTyped(id) && !KEY.test(json.className(id))) add('error', `class ${id}`, `JSON name ${json.className(id)} is not letters and digits starting with a letter`);
        (c.json?.mergeKey ?? []).forEach((path) => {
            const words = path.map(model.label).join(' › ');
            const missed = model.missedStep(id, path);
            if (!model.isEntity(id)) add('error', `class ${id}`, `has the merge key ${words}, which only an Entity has`);
            else if (missed >= 0) add('error', `class ${id}`, `merge key ${words}: ${model.label(path[missed])} is not a row where the key takes it`);
            else if (model.lastRows(id, path).some((row) => model.classTypes(row).length)) add('error', `class ${id}`, `merge key ${words} ends on a structured value, not a value`);
        });
        // A class with Subclasses needs a Type to say which one a document holds.
        if (model.hierarchyRoot(id) === id && model.inHierarchy(id) && !json.typeRoot(id)) {
            add('error', `class ${id}`, `${model.label(id)} has Subclasses, but nothing in JSON says which one a document holds: give it a Type field`);
        }
        // Rows written in the properties object are the Type root's own (the shape holds it to having a Type field).
        (c.json?.inPropertiesObject ?? []).filter((propertyId) => !c.properties.some((row) => row.property === propertyId))
            .forEach((propertyId) => add('error', `class ${id}`, `${model.label(propertyId)} is in the properties object but is not one of its own rows`));
        const keys = json.topRows(id).map((row) => [json.jsonKey(row.property), row.property]);
        if (json.typeRoot(id) === id) {
            keys.push([json.typeKey(id), `the Type field of ${id}`], [json.bagKey(id), `the properties object of ${id}`]);
            clash(json.bagRows(id)
                .map((row) => [json.jsonKey(row.property), row.property]), `JSON keys of ${json.bagKey(id)} on ${id}`);
            clash([id, ...model.descendants(id)].filter((one) => !model.cls(one).abstract).map((one) => [json.typeValue(one), one]), `Type values of ${id}`);
        }
        clash(keys, `JSON keys of ${id}`);
    });

    model.propertyIds().forEach((id) => {
        const name = model.prop(id)?.json?.name;
        if (name) add('warning', `property ${id}`, `name override: JSON key ${name}`);
        if (!KEY.test(json.jsonKey(id))) add('error', `property ${id}`, `JSON key ${json.jsonKey(id)} is not letters and digits starting with a letter`);
    });

    Object.entries(raw.vocabularies).forEach(([id, vocabulary]) => {
        vocabulary.values.forEach((value) => {
            if (value.json?.name) add('warning', `vocabulary ${id}`, `name override: JSON value ${value.json.name} for ${model.label(value.term)}`);
        });
        clash(model.listedValues(id).map((value) => [json.valueName(id, value), value.term]), `JSON values of ${id}`);
    });

    // Every class JSON writes as a definition of its own is named once.
    clash([...json.jsonEntities(), ...json.jsonPropertyClasses()].map((id) => [json.className(id), id]), 'JSON definition names');

    return findings;
}
