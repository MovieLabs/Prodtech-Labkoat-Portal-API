/**
 * The RDF check: the names OMC-RDF derives must not collide, and each override is listed. An edge's
 * direction named as a verb is merged into that verb's own property, which is meant only for a
 * direction of that verb ("the verb alone"); named as a property, it is merged into the property.
 *
 * @module model/serializations/rdf/check
 */

import {
    across, findingsList, named, on,
} from '../findings.js';

import { openRdf } from './openRdf.js';

const NAME = /^[A-Za-z][A-Za-z0-9]*$/;

/**
 * @param {object} model - From `openModel`
 * @returns {Array<{severity: 'error'|'warning', where: string, about: Array<object>, message: string}>}
 */
export function checkRdf(model) {
    const rdf = openRdf(model);
    const { raw } = model;
    const { findings, add, clash } = findingsList();
    const listOverride = ((kind, id, record, what) => {
        if (record.rdf?.name) add('warning', on(kind, id), `name override: RDF ${what} ${record.rdf.name}`);
    });

    Object.entries(raw.classes).forEach(([id, c]) => listOverride('class', id, c, 'class'));
    Object.entries(raw.properties).forEach(([id, p]) => listOverride('property', id, p, 'property'));
    Object.entries(raw.vocabularies).forEach(([id, v]) => listOverride('vocabulary', id, v, 'value-set class'));
    Object.entries(raw.datatypes).forEach(([id, d]) => listOverride('datatype', id, d, 'datatype'));
    Object.entries(raw.verbs).forEach(([id, v]) => listOverride('verb', id, v, 'verb'));

    const classes = Object.keys(raw.classes);
    classes.forEach((id) => {
        if (!NAME.test(rdf.className(id))) add('error', on('class', id), `RDF name ${rdf.className(id)} is not letters and digits starting with a letter`);
    });
    // Value-set classes and datatypes share the namespace with the classes.
    clash([
        ...classes.map((id) => [rdf.className(id), named('class', id)]),
        ...Object.keys(raw.vocabularies).map((id) => [rdf.vocabularyName(id), named('vocabulary', id, `vocabulary ${id}`)]),
        ...Object.keys(raw.datatypes).map((id) => [rdf.datatypeName(id), named('datatype', id, `datatype ${id}`)]),
    ], across('RDF class names'));
    clash([
        ...model.propertyIds().map((id) => [rdf.propertyName(id), named('property', id)]),
        // A path through a Property class is a property of its own; edges giving one name share it, as several chains.
        ...new Map(model.edgeEnds().filter(({ end }) => end.path?.length > 1).reverse()
            .map((at) => [rdf.endName(at), named('edge', at.edge.id)])).entries(),
    ], across('RDF property names'));

    const verbNamed = new Map(Object.keys(raw.verbs).map((id) => [rdf.verbName(id), id]));
    const propertyNamed = new Map(model.propertyIds().map((id) => [rdf.propertyName(id), id]));
    model.edgeEnds().forEach((at) => {
        const name = rdf.endName(at);
        const place = on('edge', at.edge.id, at.edge.id);
        const override = at.edge.rdf?.[at.side]?.name;
        if (override) add('warning', place, `name override: RDF ${at.side} direction ${override}, in place of ${rdf.derivedEndName(at)}`);
        const verb = verbNamed.get(name);
        if (verb && verb !== at.end.verb) {
            add('error', place, `its ${at.side} direction is named ${name}, the name of the verb ${model.label(verb)}: RDF would merge it into that verb's property`);
        }
        const property = propertyNamed.get(name);
        if (at.end.verb && property) {
            add('warning', place, `its ${at.side} direction is named ${name}, as the property ${model.label(property)} is: RDF merges the two into one property`);
        }
    });
    return findings;
}
