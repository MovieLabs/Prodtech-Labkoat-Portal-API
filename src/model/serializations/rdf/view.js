/**
 * What an editor shows of one record as OMC-RDF writes it: the names RDF gives it, the name each
 * override in its `rdf` block would replace, and its declarations and shapes, as Turtle.
 *
 * @module model/serializations/rdf/view
 */

import { lastMade } from '../lastMade.js';

import { declarations, genOntology, genShapes } from './ontology.js';

/**
 * The Turtle blocks of a file, by subject: each block starts at a line that is not indented.
 *
 * @param {string} turtle
 * @returns {Map<string, string>}
 */
const blocksBySubject = ((turtle) => {
    const out = new Map();
    let subject = null;
    let lines = [];
    const flush = (() => {
        if (subject) out.set(subject, lines.join('\n').trim());
    });
    turtle.split('\n').forEach((line) => {
        if (/^\S/.test(line)) {
            flush();
            subject = /^(#|@prefix)/.test(line) ? null : line.trim();
            lines = [line];
        } else if (subject) {
            lines.push(line);
        }
    });
    flush();
    return out;
});

/** Both files, and every Turtle block in them by subject. */
const turtleOf = lastMade((model) => {
    const ontology = genOntology(model);
    return { ontology, blocks: new Map([...blocksBySubject(ontology), ...blocksBySubject(genShapes(model))]) };
});

/**
 * Every RDF name in the model, by record, for a tree drawn in RDF's names.
 *
 * @param {object} model - From `openModel`
 * @returns {{classes: object, properties: object, vocabularies: object, values: object}}
 */
export function rdfNames(model) {
    const { raw } = model;
    const { rdf, vocabularies } = declarations(model);
    return {
        classes: Object.fromEntries(Object.keys(raw.classes).map((id) => [id, rdf.className(id)])),
        properties: Object.fromEntries(Object.keys(raw.properties).map((id) => [id, rdf.propertyName(id)])),
        vocabularies: Object.fromEntries(Object.keys(raw.vocabularies).map((id) => [id, rdf.vocabularyName(id)])),
        datatypes: Object.fromEntries(Object.keys(raw.datatypes).map((id) => [id, rdf.datatypeName(id)])),
        values: Object.fromEntries([...vocabularies.values()].map((vocabulary) => [vocabulary.id,
            Object.fromEntries(vocabulary.values.map((value) => [value.term, value.iri.replace(/^<.*\//, '').replace(/>$/, '')]))])),
    };
}

/**
 * @param {object} model - From `openModel`
 * @param {'line'|'class'|'property'|'vocabulary'} kind
 * @param {string} key
 * @returns {{facts: Array<{label: string, value: string}>, derived: object, snippet: {language: string, text: string}|null}}
 */
export function rdfView(model, kind, key) {
    const { raw } = model;
    const { rdf, vocabularies } = declarations(model);
    const { ontology, blocks } = turtleOf(model);
    const turtle = ((subjects) => {
        const found = subjects.map((one) => blocks.get(one)).filter(Boolean);
        return found.length ? { language: 'turtle', text: found.join('\n\n') } : null;
    });

    if (kind === 'line') {
        const prefixes = ontology.split('\n').filter((line) => line.startsWith('@prefix')).join('\n');
        const head = turtle([`<${raw.line.rdf.ontology}>`]);
        return {
            facts: [{ label: 'Namespace', value: `omc: ${raw.line.rdf.namespace}` }],
            derived: {},
            snippet: { language: 'turtle', text: [prefixes, head?.text].filter(Boolean).join('\n\n') },
        };
    }
    if (kind === 'class') {
        const name = rdf.className(key);
        const c = model.cls(key);
        const facts = model.kindOf(key) === 'mixin'
            ? [{ label: 'Not a class', value: 'A Mixin is not a kind of thing: its properties name the classes that take it in.' }]
            : [{ label: 'Class', value: `omc:${name}` }, ...(c.is_a ? [{ label: 'Subclass of', value: `omc:${rdf.className(c.is_a)}` }] : [])];
        return {
            facts,
            derived: { name: rdf.derivedClassName(key) },
            snippet: turtle([`omc:${name}`, `omc:${name}Shape`, `omc:${name}GenericShape`, `omc:${name}AllowedShape`]),
        };
    }
    if (kind === 'property') {
        const name = rdf.propertyName(key);
        return {
            facts: [{ label: 'Property', value: `omc:${name}` }],
            derived: { name: rdf.derivedPropertyName(key) },
            snippet: turtle([`omc:${name}`, `omc:${name}UsageShape`, `omc:${name}ValueShape`]),
        };
    }
    if (kind === 'datatype') {
        const name = rdf.datatypeName(key);
        return {
            facts: [{ label: 'Datatype', value: `omc:${name}` }],
            derived: { name: rdf.derivedDatatypeName(key) },
            snippet: turtle([`omc:${name}`]),
        };
    }
    if (kind === 'vocabulary') {
        const vocabulary = vocabularies.get(key);
        return {
            facts: [{ label: 'Value-set class', value: `omc:${rdf.vocabularyName(key)}` }, { label: 'Scheme', value: vocabulary?.scheme ?? '' }],
            derived: { name: rdf.derivedVocabularyName(key) },
            snippet: vocabulary ? turtle([`omc:${vocabulary.name}`, vocabulary.scheme, ...vocabulary.values.map((value) => value.iri)]) : null,
        };
    }
    return { facts: [], derived: {}, snippet: null };
}
