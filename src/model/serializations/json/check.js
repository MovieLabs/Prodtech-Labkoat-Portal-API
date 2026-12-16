/**
 * The JSON check: what the model must give for OMC-JSON to write it. Its names must not collide
 * where JSON uses them, every class with Subclasses must have a Type to say which, the Version must
 * say what a reference holds, an Entity's merge key must reach values through its rows, an abstract
 * Entity a row or edge names must have a concrete class beneath it, and each override is listed.
 *
 * @module model/serializations/json/check
 */

import {
    across, findingsList, named, on,
} from '../findings.js';

import { openJson } from './openJson.js';

const KEY = /^[A-Za-z][A-Za-z0-9]*$/;

/**
 * @param {object} model - From `openModel`
 * @returns {Array<{severity: 'error'|'warning', where: string, about: Array<object>, message: string}>}
 */
export function checkJson(model) {
    const json = openJson(model);
    const { raw } = model;
    const { findings, add, clash } = findingsList();
    /** An abstract Entity JSON writes as its concrete classes, with none beneath it. */
    const empty = ((classId) => json.isExpanded(classId) && !json.concreteClasses([classId]).length);

    // A reference to an Entity is written {key: value}, holding a property every Entity JSON writes has.
    const { referenceProperty } = raw.version.json;
    if (!referenceProperty) {
        add('error', on('version'), 'nothing says what a reference to an Entity holds: name the property in the Version\'s JSON settings (Reference property)');
    } else {
        const without = json.jsonEntities().filter((id) => !model.allRows(id).some((row) => row.property === referenceProperty));
        if (without.length) add('error', on('version'), `the reference property ${model.label(referenceProperty)} is not a row of ${without.map(model.label).join(', ')}`);
    }

    Object.entries(raw.classes).forEach(([id, c]) => {
        if (c.json?.name && model.isEntity(id) && !json.isTyped(id)) add('error', on('class', id), `name override ${c.json.name} on an Entity, whose name is its entityType`);
        else if (c.json?.name) add('warning', on('class', id), `name override: JSON ${json.isTyped(id) ? 'Type value' : 'name'} ${c.json.name}`);
        if (c.json?.typeField && c.is_a && json.typeRoot(c.is_a)) {
            add('error', on('class', id), `has a Type field under ${model.label(json.typeRoot(c.is_a))}, which has one already`);
        }
        if (!json.isTyped(id) && !KEY.test(json.className(id))) add('error', on('class', id), `JSON name ${json.className(id)} is not letters and digits starting with a letter`);
        (c.json?.mergeKey ?? []).forEach((path) => {
            const words = path.map(model.label).join(' › ');
            const missed = model.missedStep(id, path);
            if (!model.isEntity(id)) add('error', on('class', id), `has the merge key ${words}, which only an Entity has`);
            else if (missed >= 0) add('error', on('class', id), `merge key ${words}: ${model.label(path[missed])} is not a row where the key takes it`);
            else if (model.lastRows(id, path).some((row) => model.classTypes(row).length)) add('error', on('class', id), `merge key ${words} ends on a structured value, not a value`);
        });
        // A class with Subclasses needs a Type to say which one a document holds.
        if (model.hierarchyRoot(id) === id && model.inHierarchy(id) && !json.typeRoot(id)) {
            add('error', on('class', id), `${model.label(id)} has Subclasses, but nothing in JSON says which one a document holds: give it a Type field`);
        }
        // Rows written in the properties object are the Type root's own (the shape holds it to having a Type field).
        (c.json?.inPropertiesObject ?? []).filter((propertyId) => !c.properties.some((row) => row.property === propertyId))
            .forEach((propertyId) => add('error', on('class', id), `${model.label(propertyId)} is in the properties object but is not one of its own rows`));
        const keys = json.topRows(id).map((row) => [json.rowKey(row), named('property', row.property)]);
        if (json.typeRoot(id) === id) {
            keys.push([json.typeKey(id), { said: `the Type field of ${id}` }], [json.bagKey(id), { said: `the properties object of ${id}` }]);
            clash(json.bagRows(id)
                .map((row) => [json.rowKey(row), named('property', row.property)]), on('class', id, `JSON keys of ${json.bagKey(id)} on ${id}`));
            clash([id, ...model.descendants(id)].filter((one) => !model.cls(one).abstract)
                .map((one) => [json.typeValue(one), named('class', one)]), on('class', id, `Type values of ${id}`));
            // The properties object holds one key for each property, so every class it holds must write it alike.
            const keysBelow = new Map();
            [id, ...model.descendants(id)].flatMap(model.ownRows).forEach((row) => keysBelow.set(row.property, new Set([...(keysBelow.get(row.property) ?? []), json.rowKey(row)])));
            keysBelow.forEach((written, propertyId) => {
                if (written.size > 1) add('error', on('class', id), `${model.label(propertyId)} is written ${[...written].join(' and ')} by classes under ${model.label(id)}'s Type: give them all a map, or all an array`);
            });
        }
        clash(keys, on('class', id, `JSON keys of ${id}`));
        // A map holds an array for each entityType, so no bound on the whole list can be written.
        c.properties.filter((row) => json.isMapRow(row) && row.cardinality.maxItems !== null).forEach((row) => {
            add('error', on('class', id), `${model.label(row.property)} is a list over an abstract Entity, which JSON writes as a map: it can have no upper bound`);
        });
        // JSON writes an abstract Entity as its concrete classes, so a row naming one with none has nothing to hold.
        c.properties.forEach((row) => model.classTypes(row).filter(empty).forEach((held) => {
            add('error', on('class', id), `${model.label(row.property)} holds ${model.label(held)}, which has no concrete class beneath it for JSON to write`);
        }));
    });
    raw.edges.forEach((edge) => ['domain', 'range'].filter((at) => empty(edge[at])).forEach((at) => {
        add('error', on('edge', edge.id, `edge ${edge.id}`), `its ${at} ${model.label(edge[at])} has no concrete class beneath it for JSON to write`);
    }));

    // A class in no subset is filed beside its kind's groups, so it may not share a name with one.
    [json.jsonEntities(), json.jsonPropertyClasses()].forEach((ids) => {
        const groups = new Set(ids.map(json.groupOf).filter(Boolean));
        ids.filter((id) => !json.groupOf(id) && groups.has(json.className(id)))
            .forEach((id) => add('error', on('class', id), `JSON name ${json.className(id)} is also a subset its kind is filed under: put the class in a subset, or rename one`));
    });

    model.propertyIds().forEach((id) => {
        const name = model.prop(id)?.json?.name;
        if (name) add('warning', on('property', id), `name override: JSON key ${name}`);
        if (name && json.derivedKeysOf(id).length > 1) {
            add('error', on('property', id), `name override ${name} puts a map row and an array of references under one key, where they are ${json.derivedKeysOf(id).join(' and ')}`);
        }
        if (!KEY.test(json.jsonKey(id))) add('error', on('property', id), `JSON key ${json.jsonKey(id)} is not letters and digits starting with a letter`);
    });

    Object.entries(raw.vocabularies).forEach(([id, vocabulary]) => {
        vocabulary.values.forEach((value) => {
            if (value.json?.name) add('warning', on('vocabulary', id), `name override: JSON value ${value.json.name} for ${model.label(value.term)}`);
        });
        clash(model.listedValues(id).map((value) => [json.valueName(id, value), { said: value.term }]), on('vocabulary', id, `JSON values of ${id}`));
    });

    // Every class JSON writes as a definition of its own is named once.
    clash([...json.jsonEntities(), ...json.jsonPropertyClasses()].map((id) => [json.className(id), named('class', id)]), across('JSON definition names'));

    return findings;
}
