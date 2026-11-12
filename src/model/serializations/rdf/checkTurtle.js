/**
 * The generated RDF checked on its own terms: both files parse, and nothing in them dangles.
 *
 * Every class a property's domain or range names is declared, every `owl:inverseOf` is stated
 * both ways, every value is in a scheme, and every path a shape names is a declared property.
 * Declarations restrict nothing, so there is no `rdfs:domain`, and no `rdfs:range` on an object
 * property. Validating data against the shapes is pyshacl's job, outside this check.
 *
 * @module model/serializations/rdf/checkTurtle
 */

import { Parser, Store } from 'n3';

const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';
const OWL = 'http://www.w3.org/2002/07/owl#';
const SKOS = 'http://www.w3.org/2004/02/skos/core#';
const SH = 'http://www.w3.org/ns/shacl#';
const SCHEMA = 'https://schema.org/';

/** Parse Turtle into a store. Throws on a syntax error. */
export const parseTurtle = ((text) => new Store(new Parser({ format: 'text/turtle' }).parse(text)));

/**
 * @param {string} ontologyTtl
 * @param {string} shapesTtl
 * @param {string} namespace - The ontology's own namespace; a range outside it (xsd, skos) is not checked
 * @returns {{problems: string[], counts: object}}
 */
export function checkTurtle(ontologyTtl, shapesTtl, namespace) {
    const problems = [];
    let ontology;
    let shapes;
    try {
        ontology = parseTurtle(ontologyTtl);
    } catch (err) {
        return { problems: [`the ontology does not parse: ${err.message}`], counts: {} };
    }
    try {
        shapes = parseTurtle(shapesTtl);
    } catch (err) {
        return { problems: [`the shapes do not parse: ${err.message}`], counts: {} };
    }
    const subjects = ((store, p, o) => store.getSubjects(p, o, null).map((t) => t.value));
    const objects = ((store, s, p) => store.getObjects(s, p, null));
    const classes = new Set(subjects(ontology, `${RDF}type`, `${OWL}Class`));
    const objectProperties = new Set(subjects(ontology, `${RDF}type`, `${OWL}ObjectProperty`));
    const properties = new Set([...objectProperties, ...subjects(ontology, `${RDF}type`, `${OWL}DatatypeProperty`)]);
    const ours = ((term) => term.termType === 'NamedNode' && term.value.startsWith(namespace));

    properties.forEach((p) => {
        objects(ontology, p, `${SCHEMA}domainIncludes`).forEach((d) => {
            if (!classes.has(d.value)) problems.push(`${p} is for ${d.value}, which is not a declared class`);
        });
        objects(ontology, p, `${SCHEMA}rangeIncludes`).filter(ours).forEach((r) => {
            if (!classes.has(r.value)) problems.push(`${p} points at ${r.value}, which is not a declared class`);
        });
        if (objects(ontology, p, `${RDFS}domain`).length) problems.push(`${p} has an rdfs:domain, which would re-type what uses it`);
        if (objectProperties.has(p) && objects(ontology, p, `${RDFS}range`).length) problems.push(`${p} is an object property with an rdfs:range`);
        objects(ontology, p, `${RDFS}subPropertyOf`).filter(ours).forEach((sup) => {
            if (!properties.has(sup.value)) problems.push(`${p} is beneath ${sup.value}, which is not declared`);
        });
    });
    ontology.getQuads(null, `${OWL}inverseOf`, null, null).forEach(({ subject, object }) => {
        if (!ontology.getQuads(object, `${OWL}inverseOf`, subject, null).length) {
            problems.push(`${subject.value} owl:inverseOf ${object.value} is not stated both ways`);
        }
    });
    ontology.getQuads(null, `${RDFS}subClassOf`, null, null).filter(({ object }) => ours(object)).forEach(({ subject, object }) => {
        if (!classes.has(object.value)) problems.push(`${subject.value} is beneath ${object.value}, which is not a declared class`);
    });
    const concepts = subjects(ontology, `${RDF}type`, `${SKOS}Concept`);
    concepts.forEach((c) => {
        if (!objects(ontology, c, `${SKOS}inScheme`).length) problems.push(`${c} is in no scheme`);
    });
    shapes.getQuads(null, `${SH}path`, null, null).forEach(({ object }) => {
        if (object.termType === 'NamedNode' && object.value !== `${RDF}type` && !properties.has(object.value)) {
            problems.push(`a shape names ${object.value}, which the ontology does not declare`);
        }
    });
    ['targetClass', 'class'].forEach((key) => shapes.getQuads(null, `${SH}${key}`, null, null).forEach(({ object }) => {
        if (ours(object) && !classes.has(object.value)) problems.push(`a shape names the class ${object.value}, which the ontology does not declare`);
    }));
    return {
        problems,
        counts: {
            triples: ontology.size,
            classes: classes.size,
            properties: properties.size,
            values: concepts.length,
            shapeTriples: shapes.size,
            nodeShapes: subjects(shapes, `${RDF}type`, `${SH}NodeShape`).length,
        },
    };
}
