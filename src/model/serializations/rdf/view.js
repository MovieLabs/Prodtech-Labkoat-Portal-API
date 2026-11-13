/**
 * What an editor shows of one record as OMC-RDF writes it: the names RDF gives it, the name each
 * override in its `rdf` block would replace, and its declarations and shapes, as Turtle.
 *
 * @module model/serializations/rdf/view
 */

import { lastMade } from '../lastMade.js';

import {
    aboutKey, declarations, ontologyParts, shapeParts,
} from './ontology.js';

/** A Line's declarations, and the Turtle of both files by the record each part is about, in file order. */
const madeFor = lastMade((model) => {
    const declared = declarations(model);
    const byRecord = new Map();
    [...ontologyParts(model, declared), ...shapeParts(model, declared)].forEach((part) => part.about.forEach((key) => {
        if (!byRecord.has(key)) byRecord.set(key, []);
        byRecord.get(key).push(part.text.trim());
    }));
    return { declared, byRecord };
});

/**
 * Every RDF name in the model, by record, for a tree drawn in RDF's names.
 *
 * @param {object} model - From `openModel`
 * @returns {{classes: object, properties: object, vocabularies: object, datatypes: object, values: object}}
 */
export function rdfNames(model) {
    const { raw } = model;
    const { rdf, vocabularies } = madeFor(model).declared;
    return {
        classes: Object.fromEntries(Object.keys(raw.classes).map((id) => [id, rdf.className(id)])),
        properties: Object.fromEntries(Object.keys(raw.properties).map((id) => [id, rdf.propertyName(id)])),
        vocabularies: Object.fromEntries(Object.keys(raw.vocabularies).map((id) => [id, rdf.vocabularyName(id)])),
        datatypes: Object.fromEntries(Object.keys(raw.datatypes).map((id) => [id, rdf.datatypeName(id)])),
        values: Object.fromEntries([...vocabularies.values()].map((vocabulary) => [vocabulary.id,
            Object.fromEntries(vocabulary.values.map((value) => [value.term, value.local]))])),
    };
}

/**
 * @param {object} model - From `openModel`
 * @param {'line'|'class'|'property'|'vocabulary'|'datatype'} kind
 * @param {string} key
 * @returns {{facts: Array<{label: string, value: string}>, derived: object, snippet: {language: string, text: string}|null}}
 */
export function rdfView(model, kind, key) {
    const { raw } = model;
    const { declared: { rdf, vocabularies }, byRecord } = madeFor(model);
    const found = byRecord.get(aboutKey(kind, key)) ?? [];
    const snippet = found.length ? { language: 'turtle', text: found.join('\n\n') } : null;

    if (kind === 'line') {
        return { facts: [{ label: 'Namespace', value: `omc: ${raw.line.rdf.namespace}` }], derived: {}, snippet };
    }
    if (kind === 'class') {
        const c = model.cls(key);
        const facts = model.kindOf(key) === 'mixin'
            ? [{ label: 'Not a class', value: 'A Mixin is not a kind of thing: its properties name the classes that take it in.' }]
            : [{ label: 'Class', value: `omc:${rdf.className(key)}` }, ...(c.is_a ? [{ label: 'Subclass of', value: `omc:${rdf.className(c.is_a)}` }] : [])];
        return { facts, derived: { name: rdf.derivedClassName(key) }, snippet };
    }
    if (kind === 'property') {
        return { facts: [{ label: 'Property', value: `omc:${rdf.propertyName(key)}` }], derived: { name: rdf.derivedPropertyName(key) }, snippet };
    }
    if (kind === 'datatype') {
        return { facts: [{ label: 'Datatype', value: `omc:${rdf.datatypeName(key)}` }], derived: { name: rdf.derivedDatatypeName(key) }, snippet };
    }
    if (kind === 'vocabulary') {
        return {
            facts: [{ label: 'Value-set class', value: `omc:${rdf.vocabularyName(key)}` }, { label: 'Scheme', value: vocabularies.get(key)?.scheme ?? '' }],
            derived: { name: rdf.derivedVocabularyName(key) },
            snippet,
        };
    }
    return { facts: [], derived: {}, snippet: null };
}
