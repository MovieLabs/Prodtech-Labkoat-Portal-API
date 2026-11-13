/**
 * OMC-JSON documents → Turtle, through the model, so one set of documents can be checked by the
 * generated JSON Schema and by the generated SHACL shapes alike. It reads each document with the
 * JSON names and writes it with the RDF ones.
 *
 * A document is one Entity, an array of them, or an entity map (`{"Asset": [...], ...}`). An
 * Entity's subject is a URN from its first identifier. An Entity given inline where a reference
 * would do is written as well. A Type value types the object with the class it chooses; a
 * Subclass's own properties are read out of the open properties object. Each `edges.<verb>.<Type>`
 * becomes the edge property the model names for it. A key the model does not know is reported,
 * never dropped silently.
 *
 * @module model/serializations/rdf/fromJson
 */

import { openJson } from '../json/openJson.js';

import { declarations } from './ontology.js';

const XSD = { string: 'xsd:string', integer: 'xsd:integer', number: 'xsd:decimal', boolean: 'xsd:boolean', date: 'xsd:date', dateTime: 'xsd:dateTime', uri: 'xsd:anyURI' };
const esc = ((text) => String(text).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r'));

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
    const { vocabularies, rdf } = declarations(model);
    const json = openJson(model);
    const triples = [];
    const unknown = [];
    const written = new Set();
    let blank = 0;
    const entityByType = new Map(json.jsonEntities().map((id) => [json.className(id), id]));

    /** The class an object's Type value chooses, or the class itself. */
    const chosen = ((classId, object) => {
        if (json.typeRoot(classId) !== classId) return classId;
        const value = object[json.typeKey(classId)];
        return [classId, ...model.descendants(classId)].find((id) => json.typeValue(id) === value) ?? classId;
    });

    const literal = ((propertyId, value) => {
        const p = raw.properties[propertyId];
        const vocabulary = p.vocabulary && vocabularies.get(p.vocabulary);
        const listed = vocabulary?.values.find((one) => one.notation === value);
        if (listed) return listed.iri;
        // A value outside a vocabulary is written as text, so the list's shape reports it.
        // A string value of a property that takes strings among other types is a string.
        const bases = model.valueTypes(propertyId).map((one) => one.base);
        const type = typeof value === 'string' && bases.includes('string')
            ? 'string'
            : bases.find((one) => one && one !== 'any');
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
            && json.className(json.jsonEntityOf(target) ?? target) === type);
        return hit ? `omc:${hit.end.rdfName}` : null;
    });

    /** Write an object's keys as triples on a subject, for the class it is. */
    function writeObject(subject, classId, object, path) {
        triples.push(`${subject} rdf:type omc:${rdf.className(classId)} .`);
        const root = json.typeRoot(classId);
        const typeKey = root ? json.typeKey(root) : null;
        const bag = root ? json.bagKey(root) : null;
        const rows = [...model.allRows(classId), ...(root ? model.subclassOnlyRows(root) : [])];
        const byKey = new Map();
        rows.forEach((row) => {
            if (!byKey.has(json.jsonKey(row.property))) byKey.set(json.jsonKey(row.property), row);
        });
        const pairs = [
            ...Object.entries(object),
            ...Object.entries(bag && object[bag] && typeof object[bag] === 'object' ? object[bag] : {}),
        ];
        pairs.forEach(([key, value]) => {
            // The Type value is already the subject's rdf:type.
            if (['entityType', 'schemaVersion', typeKey, bag].includes(key) || value === null || value === undefined) return;
            if (key === 'edges' && model.isEntity(classId)) {
                writeEdges(subject, classId, value, path);
                return;
            }
            const row = byKey.get(key);
            if (!row) {
                unknown.push(`${path}.${key}`);
                return;
            }
            const predicate = `omc:${rdf.propertyName(row.property)}`;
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
                    writeObject(node, chosen(target, item), item, `${path}.${key}`);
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
        writeObject(subject ?? `_:e${blank}`, chosen(entityId, object), object, path);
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
