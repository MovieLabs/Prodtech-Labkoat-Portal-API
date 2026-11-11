/**
 * OMC-JSON documents → Turtle, through the model, so one set of documents can be checked by the
 * generated JSON Schema and by the generated SHACL shapes alike.
 *
 * A document is one Entity, an array of them, or an entity map (`{"Asset": [...], ...}`). An
 * Entity's subject is a URN from its first identifier. An Entity given inline where a reference
 * would do is written as well. A selector's value types the object with the class it selects; a
 * Subclass's own properties are read out of the open properties object. Each `edges.<verb>.<Type>`
 * becomes the edge property the model names for it. A key the model does not know is reported,
 * never dropped silently.
 *
 * @module model/jsonToRdf
 */

import { declarations } from './generators/rdf.js';

const XSD = { string: 'xsd:string', integer: 'xsd:integer', number: 'xsd:decimal', boolean: 'xsd:boolean', date: 'xsd:date', dateTime: 'xsd:dateTime', uri: 'xsd:anyURI' };
const esc = ((text) => String(text).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r'));
const lowerFirst = ((s) => s[0].toLowerCase() + s.slice(1));

/** The subject for an identifier list, or null. */
const iriOf = ((identifier) => {
    const first = Array.isArray(identifier) ? identifier[0] : null;
    return first?.identifierScope && first?.identifierValue
        ? `<urn:omc:${encodeURIComponent(first.identifierScope)}:${encodeURIComponent(first.identifierValue)}>`
        : null;
});

/**
 * @param {object} model - From `openModel`
 * @param {*} document - One OMC-JSON document
 * @returns {{turtle: string, unknown: string[]}}
 */
export function jsonToRdf(model, document) {
    const { raw } = model;
    const { vocabularies } = declarations(model);
    const triples = [];
    const unknown = [];
    const written = new Set();
    let blank = 0;
    const entityByType = new Map(model.jsonEntities().map((id) => [model.className(id), id]));

    /** The class a selector value picks for an object of a class, or the class itself. */
    const selected = ((classId, object) => {
        const root = model.selectionRoot(classId) === classId ? classId : null;
        const selector = root && model.selectorOf(root);
        if (!selector) return classId;
        const vocabulary = raw.vocabularies[model.selectorVocabulary(selector)];
        return vocabulary.values.find((value) => value.notation === object[model.jsonKey(selector)])?.selects ?? classId;
    });

    const literal = ((propertyId, value) => {
        const p = raw.properties[propertyId];
        const vocabulary = p.vocabulary && vocabularies.get(p.vocabulary);
        const listed = vocabulary?.values.find((one) => one.notation === value);
        if (listed) return listed.iri;
        // A value outside a vocabulary is written as text, so the list's shape reports it.
        // A string value of a property that takes strings among other types is a string.
        const type = typeof value === 'string' && p.types.includes('string')
            ? 'string'
            : p.types.find((t) => !model.classIdOf(t) && t !== 'any');
        if (typeof value === 'number' && Number.isInteger(value) && (type === 'integer' || !type)) return `"${value}"^^xsd:integer`;
        if (typeof value === 'number' && (type === 'number' || type === 'integer' || !type)) return `"${value}"^^xsd:decimal`;
        if (typeof value === 'boolean') return `"${value}"^^xsd:boolean`;
        if (typeof value === 'object') return `"${esc(JSON.stringify(value))}"`;
        // A value of the wrong JSON type stays text, so SHACL reports it as JSON Schema does.
        return `"${esc(value)}"^^${(type && !vocabulary && XSD[type]) || 'xsd:string'}`;
    });

    /** The edge property for `edges.<verb>.<Type>` on an Entity of a class, or null. */
    const edgeProperty = ((classId, verb, type) => {
        const lineage = [classId, ...model.ancestors(classId)];
        const hit = model.edgeEnds().find(({ end, holder, target }) => end.placement === 'edges' && end.verb === verb && end.rdf
            && (lineage.includes(holder) || model.ancestors(holder).includes(classId))
            && model.className(model.jsonEntityOf(target) ?? target) === type);
        return hit ? `omc:${hit.end.rdfName}` : null;
    });

    /** Write an object's keys as triples on a subject, for the class it is. */
    function writeObject(subject, classId, object, path) {
        triples.push(`${subject} rdf:type omc:${model.className(classId)} .`);
        const root = model.selectionRoot(classId);
        const bag = root && model.subclasses(root).length ? `${lowerFirst(model.className(root))}Properties` : null;
        const rows = [...model.allRows(classId), ...(root ? model.subclassOnlyRows(root) : [])];
        const byKey = new Map();
        rows.forEach((row) => {
            if (!byKey.has(model.jsonKey(row.property))) byKey.set(model.jsonKey(row.property), row);
        });
        const pairs = [
            ...Object.entries(object),
            ...Object.entries(bag && object[bag] && typeof object[bag] === 'object' ? object[bag] : {}),
        ];
        pairs.forEach(([key, value]) => {
            if (['entityType', 'schemaVersion'].includes(key) || key === bag || value === null || value === undefined) return;
            if (key === 'edges' && model.isEntity(classId)) {
                writeEdges(subject, classId, value, path);
                return;
            }
            const row = byKey.get(key);
            if (!row) {
                unknown.push(`${path}.${key}`);
                return;
            }
            if (model.selectorVocabulary(row.property)) return;
            const predicate = `omc:${model.rdfPropertyName(row.property)}`;
            (Array.isArray(value) ? value : [value]).forEach((item, i) => {
                if (item === null) return;
                const target = model.classTypes(row.property)[0];
                if (target && model.isEntity(target)) {
                    const iri = iriOf(item?.identifier);
                    if (iri) triples.push(`${subject} ${predicate} ${iri} .`);
                    if (iri && item.entityType) writeEntity(item, `${path}.${key}[${i}]`);
                } else if (target && item && typeof item === 'object' && !Array.isArray(item)) {
                    blank += 1;
                    const node = `_:b${blank}`;
                    triples.push(`${subject} ${predicate} ${node} .`);
                    writeObject(node, selected(target, item), item, `${path}.${key}`);
                } else {
                    triples.push(`${subject} ${predicate} ${literal(row.property, item)} .`);
                }
            });
        });
    }

    function writeEdges(subject, classId, edges, path) {
        Object.entries(edges ?? {}).forEach(([verb, byType]) => Object.entries(byType ?? {}).forEach(([type, items]) => {
            const predicate = edgeProperty(classId, verb, type);
            if (!predicate) {
                unknown.push(`${path}.edges.${verb}.${type}`);
                return;
            }
            (items ?? []).forEach((item, i) => {
                const iri = iriOf(item?.identifier);
                if (iri) triples.push(`${subject} ${predicate} ${iri} .`);
                if (iri && item.entityType) writeEntity(item, `${path}.edges.${verb}.${type}[${i}]`);
            });
        }));
    }

    function writeEntity(object, path) {
        const entityId = entityByType.get(object?.entityType);
        if (!entityId) {
            unknown.push(`${path} (entityType ${object?.entityType})`);
            return;
        }
        const subject = iriOf(object.identifier);
        if (subject && written.has(subject)) return;
        if (subject) written.add(subject);
        blank += 1;
        writeObject(subject ?? `_:e${blank}`, selected(entityId, object), object, path);
    }

    const entities = Array.isArray(document) ? document : [document];
    entities.forEach((object, i) => {
        if (object && !object.entityType && typeof object === 'object') {
            // An entity map: arrays of Entities under their types.
            Object.entries(object).forEach(([type, items]) => (Array.isArray(items) ? items : [])
                .forEach((item, j) => writeEntity(item, `${type}[${j}]`)));
        } else {
            writeEntity(object, `[${i}]`);
        }
    });
    const turtle = [
        `@prefix omc: <${raw.line.rdf.namespace}> .`,
        '@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .',
        '@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .',
        '',
        ...triples,
        '',
    ].join('\n');
    return { turtle, unknown };
}
