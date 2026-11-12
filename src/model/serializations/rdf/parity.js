/**
 * Parity between two ontologies, by local name, so a versioned namespace and an unversioned one
 * compare: which classes each declares and under which parents, which properties (object or
 * datatype) and what each is for and points at, and which values each value-set class holds.
 *
 * @module model/serializations/rdf/parity
 */

import { parseTurtle } from './checkTurtle.js';

const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';
const OWL = 'http://www.w3.org/2002/07/owl#';
const SKOS = 'http://www.w3.org/2004/02/skos/core#';
const SCHEMA = 'https://schema.org/';

/** The part of an IRI after its last `#` or `/`. */
const local = ((iri) => iri.replace(/^.*[#/]/, ''));

/**
 * What an ontology declares, by local name.
 *
 * @param {string[]} turtles - The files that make it up
 * @returns {{classes: Map<string, Set<string>>, properties: Map<string, object>, values: Map<string, Set<string>>}}
 */
export function readOntology(turtles) {
    const store = parseTurtle('');
    turtles.forEach((text) => store.addQuads(parseTurtle(text).getQuads(null, null, null, null)));
    const named = ((terms) => new Set(terms.filter((t) => t.termType === 'NamedNode').map((t) => local(t.value))));
    const classes = new Map(store.getSubjects(`${RDF}type`, `${OWL}Class`, null).filter((t) => t.termType === 'NamedNode')
        .map((c) => [local(c.value), named(store.getObjects(c, `${RDFS}subClassOf`, null))]));
    const properties = new Map();
    [['object', `${OWL}ObjectProperty`], ['datatype', `${OWL}DatatypeProperty`]].forEach(([kind, type]) => {
        store.getSubjects(`${RDF}type`, type, null).forEach((p) => properties.set(local(p.value), {
            kind,
            domains: named(store.getObjects(p, `${SCHEMA}domainIncludes`, null)),
            ranges: named([...store.getObjects(p, `${SCHEMA}rangeIncludes`, null), ...store.getObjects(p, `${RDFS}range`, null)]),
            parents: named(store.getObjects(p, `${RDFS}subPropertyOf`, null)),
        }));
    });
    // Values by the value-set class they are typed with, as notations.
    const values = new Map();
    store.getSubjects(`${RDF}type`, `${SKOS}Concept`, null).forEach((concept) => {
        const notation = store.getObjects(concept, `${SKOS}notation`, null)[0]?.value ?? local(concept.value);
        store.getObjects(concept, `${RDF}type`, null).filter((t) => t.value !== `${SKOS}Concept`).forEach((type) => {
            const name = local(type.value);
            if (!values.has(name)) values.set(name, new Set());
            values.get(name).add(notation);
        });
    });
    return { classes, properties, values };
}

const minus = ((a, b) => [...a].filter((x) => !b.has(x)).sort());

/**
 * Compare two ontologies.
 *
 * @param {object} a - From `readOntology`: the reference
 * @param {object} b - From `readOntology`: the generated one
 * @returns {object} Each list holds what differs; `onlyA`/`onlyB` name what one side alone has
 */
export function rdfParity(a, b) {
    const sides = ((mapA, mapB) => ({ onlyA: minus(new Set(mapA.keys()), new Set(mapB.keys())), onlyB: minus(new Set(mapB.keys()), new Set(mapA.keys())) }));
    const both = ((mapA, mapB) => [...mapA.keys()].filter((key) => mapB.has(key)).sort());
    const setDiff = ((x, y) => ({ onlyA: minus(x, y), onlyB: minus(y, x) }));
    const differs = ((d) => d.onlyA.length || d.onlyB.length);

    const classes = sides(a.classes, b.classes);
    const parents = both(a.classes, b.classes).map((name) => ({ name, ...setDiff(a.classes.get(name), b.classes.get(name)) })).filter(differs);
    const properties = sides(a.properties, b.properties);
    const propertyDiffs = both(a.properties, b.properties).map((name) => {
        const [x, y] = [a.properties.get(name), b.properties.get(name)];
        return {
            name,
            kind: x.kind === y.kind ? null : `${x.kind} → ${y.kind}`,
            domains: setDiff(x.domains, y.domains),
            ranges: setDiff(x.ranges, y.ranges),
            parents: setDiff(x.parents, y.parents),
        };
    }).filter((d) => d.kind || differs(d.domains) || differs(d.ranges) || differs(d.parents));
    const values = sides(a.values, b.values);
    const valueDiffs = both(a.values, b.values).map((name) => ({ name, ...setDiff(a.values.get(name), b.values.get(name)) })).filter(differs);
    return { classes, parents, properties, propertyDiffs, values, valueDiffs };
}
