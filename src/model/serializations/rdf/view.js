/**
 * What an editor shows of one record as OMC-RDF writes it: the names RDF gives it, the name each
 * override in its `rdf` block would replace, and its declarations and shapes, as Turtle.
 *
 * @module model/serializations/rdf/view
 */

import { edgeNames } from '../edgeNames.js';
import { lastMade } from '../lastMade.js';

import {
    aboutKey, declarations, ontologyParts, shapeParts,
} from './ontology.js';

/** A Version's declarations, and the Turtle of both files by the record each part is about, in file order. */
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
 * @returns {{classes: object, properties: object, vocabularies: object, datatypes: object, values: object, edges: object,
 *   verbs: object, overridden: Object<string, string[]>}} `edges`, `verbs` and `overridden` as `edgeNames` gives them
 */
export function rdfNames(model) {
    const { raw } = model;
    const { rdf, vocabularies } = madeFor(model).declared;
    return {
        classes: Object.fromEntries(Object.keys(raw.classes).map((id) => [id, rdf.className(id)])),
        properties: Object.fromEntries(model.propertyIds().map((id) => [id, rdf.propertyName(id)])),
        vocabularies: Object.fromEntries(Object.keys(raw.vocabularies).map((id) => [id, rdf.vocabularyName(id)])),
        datatypes: Object.fromEntries(Object.keys(raw.datatypes).map((id) => [id, rdf.datatypeName(id)])),
        values: Object.fromEntries([...vocabularies.values()].map((vocabulary) => [vocabulary.id,
            Object.fromEntries(vocabulary.values.map((value) => [value.term, value.local]))])),
        ...edgeNames(model, rdf.endName, rdf.verbName, ((one) => Boolean(rdf.endOverride(one)))),
    };
}

/**
 * @param {object} model - From `openModel`
 * @param {'version'|'class'|'property'|'vocabulary'|'datatype'|'edge'|'verb'} kind
 * @param {string} key
 * @returns {{facts: Array<{label: string, value: string}>, derived: object, snippet: {language: string, text: string}|null,
 *   titles?: {forward?: string, reverse?: string}}} `titles`, for an edge, each override group's title
 */
export function rdfView(model, kind, key) {
    const { raw } = model;
    const { declared: { rdf, vocabularies }, byRecord } = madeFor(model);
    const found = byRecord.get(aboutKey(kind, key)) ?? [];
    const snippet = found.length ? { language: 'turtle', text: found.join('\n\n') } : null;

    if (kind === 'version') {
        return { facts: [{ label: 'Namespace', value: `omc: ${raw.version.rdf.namespace}` }], derived: {}, snippet };
    }
    if (kind === 'class') {
        const c = model.cls(key);
        const facts = [{ label: 'Class', value: `omc:${rdf.className(key)}` }, ...(c.is_a ? [{ label: 'Subclass of', value: `omc:${rdf.className(c.is_a)}` }] : [])];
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
    if (kind === 'edge') {
        const ends = model.edgeEnds().filter((one) => one.edge.id === key);
        return {
            facts: ends.map((one) => ({ label: one.side === 'forward' ? 'Forward' : 'Reverse', value: `omc:${rdf.endName(one)}` })),
            derived: Object.fromEntries(ends.map((one) => [one.side, { name: rdf.derivedEndName(one) }])),
            // Each override group by the direction it renames, as the model names it.
            titles: Object.fromEntries(ends.map((one) => [one.side, `Override: ${one.end.verb ? model.label(one.end.verb) : model.pathLabel(one.end.path)}`])),
            snippet,
        };
    }
    if (kind === 'verb') {
        const pair = model.verb(key)?.pair;
        return {
            facts: [{ label: 'Verb', value: `omc:${rdf.verbName(key)}` }, ...(pair ? [{ label: 'Inverse of', value: `omc:${rdf.verbName(pair)}` }] : [])],
            derived: { name: rdf.derivedVerbName(key) },
            snippet,
        };
    }
    return { facts: [], derived: {}, snippet: null };
}
