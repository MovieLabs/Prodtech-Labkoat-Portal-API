/**
 * The RDF check: the names OMC-RDF derives must not collide, and each override is listed.
 *
 * @module model/serializations/rdf/check
 */

import { openRdf } from './openRdf.js';

const NAME = /^[A-Za-z][A-Za-z0-9]*$/;

/**
 * @param {object} model - From `openModel`
 * @returns {Array<{severity: 'error'|'warning', where: string, message: string}>}
 */
export function checkRdf(model) {
    const rdf = openRdf(model);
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
    const listOverride = ((kind, id, record, what) => {
        if (record.rdf?.name) add('warning', `${kind} ${id}`, `name override: RDF ${what} ${record.rdf.name}`);
    });

    Object.entries(raw.classes).forEach(([id, c]) => listOverride('class', id, c, 'class'));
    Object.entries(raw.properties).forEach(([id, p]) => listOverride('property', id, p, 'property'));
    Object.entries(raw.vocabularies).forEach(([id, v]) => listOverride('vocabulary', id, v, 'value-set class'));
    Object.entries(raw.datatypes).forEach(([id, d]) => listOverride('datatype', id, d, 'datatype'));

    const classes = Object.keys(raw.classes).filter((id) => model.kindOf(id) !== 'mixin');
    classes.forEach((id) => {
        if (!NAME.test(rdf.className(id))) add('error', `class ${id}`, `RDF name ${rdf.className(id)} is not letters and digits starting with a letter`);
    });
    // A value-set class shares the namespace with the classes.
    // Value-set classes and datatypes share the namespace with the classes.
    clash([
        ...classes.map((id) => [rdf.className(id), id]),
        ...Object.keys(raw.vocabularies).map((id) => [rdf.vocabularyName(id), `vocabulary ${id}`]),
        ...Object.keys(raw.datatypes).map((id) => [rdf.datatypeName(id), `datatype ${id}`]),
    ], 'RDF class names');
    clash(Object.keys(raw.properties).map((id) => [rdf.propertyName(id), id]), 'RDF property names');
    return findings;
}
