/**
 * The edges as omc-util builds its edge table from them (`build/source/omc-edges.json`): each
 * direction of each edge written as the rows OMC-JSON stores it in, already resolved, so omc-util
 * shapes them and decides nothing.
 *
 * A row is one storage path on one OMC-JSON entityType: `edges.<verb>.<Range>` for a verb, the
 * intrinsic property's JSON path for a property (`versionInfo.Revision`). It names its predicate
 * (the verb's key, or the property's), the entityTypes it admits, the path its reverse is written at,
 * how many it may hold, and the RDF properties it is (`omc:featuresInCharacter`). Several of the
 * model's edges can land on one row, since JSON writes a Subclass as the entityType holding it: the
 * row lists each one's RDF property, names as its own (`omcPredicate`) the one whose ends are the
 * entityTypes themselves, and where the model's end is narrower than the entityType (a
 * Depiction, written as a Realization; an Asset whose Asset Function is Script) it says so in
 * `narrowed`, which JSON Schema cannot check but a validator can.
 *
 * A verb from or to a class no document holds (an abstract Entity) reaches each of its concrete
 * classes, and is written as a spread group omc-util expands when its table is loaded, not as a row
 * per pairing. A path is always written as rows.
 *
 * @module model/build/edgeRows
 */

import { pascal } from '../serializations/casing.js';
import { openJson } from '../serializations/json/openJson.js';
import { openRdf } from '../serializations/rdf/openRdf.js';

/** Unique, in the order first seen. */
const unique = ((list) => [...new Set(list)]);

/**
 * @param {object} model - From `openModel`
 * @returns {{document: object, problems: string[]}}
 */
export function genEdgeRows(model) {
    const { raw } = model;
    const json = openJson(model);
    const rdf = openRdf(model);
    const omc = ((name) => `omc:${name}`);
    const problems = [];
    const ends = model.edgeEnds();

    /** Each OMC-JSON entityType one end reaches, with the classes of the model it writes as it. */
    const entityTypesOf = ((edge, at) => {
        const byType = new Map();
        model.edgeReach(edge, at).forEach((classId) => {
            const entity = json.jsonEntityOf(classId);
            if (!entity) return;
            const name = json.className(entity);
            byType.set(name, [...(byType.get(name) ?? []), classId]);
        });
        return byType;
    });
    /** Whether an end reaches every entityType, from above them all. */
    const isSpread = ((edge, at) => !json.jsonEntityOf(edge[at]) && !edge.except?.[at]);

    /**
     * The path a direction is stored at on one of the classes it starts from, as a document of the
     * entityType it is written as holds it: a Subclass's own property sits in its Type root's
     * properties object.
     */
    const pathOf = ((one, classId, rangeType) => (one.end.verb
        ? `edges.${json.verbKey(one.end.verb)}.${rangeType}`
        : json.storedKeys(json.jsonEntityOf(classId) ?? classId, one.end.path, rangeType, classId).join('.')));
    /** A direction's predicate: the verb's key, the last property's, or, where a class stores it in a map, the entityType the map keys it by. */
    const predicateOf = ((end, rangeType, classId) => {
        if (end.verb) return json.verbKey(end.verb);
        return json.endsOnMap(classId, end.path) ? rangeType : json.keysAlong(classId, end.path).at(-1);
    });
    /**
     * How many a direction may hold, undefined for any number: a verb's own cardinality, none setting no
     * limit, or the last row's, none holding one.
     */
    const maxItemsOf = ((end, classId) => {
        if (end.verb) return end.cardinality?.maxItems ?? undefined;
        const [row] = model.lastRows(classId, end.path);
        if (!row) return undefined;
        return row.cardinality ? (row.cardinality.maxItems ?? undefined) : 1;
    });

    /** Where the term narrowing an end is held, as JSON keys from the end's class. */
    const qualifierPath = ((classId, value) => {
        const by = model.narrowingOf(classId, value);
        return by ? json.keysAlong(classId, by.path).join('.') : null;
    });

    const rows = new Map();
    const spread = {};
    ends.forEach((one) => {
        const {
            edge, end, from, to,
        } = one;
        const other = ends.find((next) => next.edge === edge && next !== one) ?? null;
        const name = omc(rdf.endName(one));
        // A path is written as rows, one for each entityType it starts from that has its property.
        if (end.verb && (isSpread(edge, from) || isSpread(edge, to))) {
            const predicate = predicateOf(end);
            spread[predicate] ??= {
                predicate, inverse: other?.end.verb ? predicateOf(other.end) : null, rdf: `const:${name}`, connects: [],
            };
            const group = { domain: [...entityTypesOf(edge, from).keys()], range: [...entityTypesOf(edge, to).keys()], spread: true };
            // Edges narrowed differently can spread over the same entityTypes, which JSON states once.
            if (!spread[predicate].connects.some((held) => JSON.stringify(held) === JSON.stringify(group))) spread[predicate].connects.push(group);
            return;
        }
        const ranges = entityTypesOf(edge, to);
        entityTypesOf(edge, from).forEach((classIds, domainType) => {
            // The classes written as one entityType can store a direction at different paths.
            const byPath = new Map();
            const holding = classIds.filter((classId) => {
                if (end.verb || model.lastRows(classId, end.path).length) return true;
                problems.push(`${edge.id}: ${model.label(classId)} is beneath ${model.label(edge[from])} but has no ${model.pathLabel(end.path)}, so cannot store it`);
                return false;
            });
            holding.forEach((classId) => ranges.forEach((_, rangeType) => {
                const path = pathOf(one, classId, rangeType);
                const entry = byPath.get(path) ?? { ranges: [], classId };
                entry.ranges = unique([...entry.ranges, rangeType]);
                byPath.set(path, entry);
            }));
            byPath.forEach(({ ranges: allowed, classId }, path) => {
                const key = `${domainType}|${path}`;
                const row = rows.get(key) ?? {
                    domain: domainType,
                    path,
                    bucket: end.verb ? 'edges' : 'intrinsic',
                    predicate: predicateOf(end, allowed[0], classId),
                    allowed: [],
                    maxItems: maxItemsOf(end, classId),
                    inverse: null,
                    rdf: [],
                    omcPredicate: null,
                    narrowed: [],
                    edges: [],
                };
                row.allowed = unique([...row.allowed, ...allowed]);
                row.rdf = unique([...row.rdf, name]);
                row.edges = unique([...row.edges, edge.id]);
                // A row several edges land on takes its RDF property and its inverse from the one whose
                // ends are the entityTypes themselves, not narrower classes written as them.
                const exact = json.jsonEntityOf(edge[to]) === edge[to] && json.jsonEntityOf(edge[from]) === edge[from];
                if (exact) row.omcPredicate ??= name;
                if (other) {
                    const [targetClass] = ranges.get(allowed[0]);
                    const inversePath = pathOf(other, targetClass, domainType);
                    if (!row.inverse || (exact && !row.inverse.exact)) {
                        if (row.inverse && row.inverse.path !== inversePath) problems.push(`${key}: reverses to ${inversePath}, not ${row.inverse.path}, which a narrower edge gives`);
                        row.inverse = { path: inversePath, maxItems: maxItemsOf(other.end, targetClass), exact };
                    } else if (row.inverse.path !== inversePath) {
                        problems.push(`${key}: reverses to ${row.inverse.path}; a${exact ? 'nother' : ' narrower'} edge on it reverses to ${inversePath}`);
                    }
                }
                allowed.forEach((rangeType) => {
                    // The model's end, where it is narrower than the entityType JSON writes it as.
                    const target = edge[to];
                    if (json.className(json.jsonEntityOf(target) ?? target) === rangeType && json.jsonEntityOf(target) !== target) {
                        row.narrowed.push({
                            range: rangeType, as: rdf.className(target), kind: 'class', property: name,
                        });
                    }
                    const value = edge.narrow?.[to];
                    if (value) {
                        row.narrowed.push({
                            range: rangeType, as: pascal(model.label(value)), kind: 'qualifier', via: qualifierPath(target, value), property: name,
                        });
                    }
                });
                rows.set(key, row);
            });
        });
    });

    // The flat map fMam reads: each predicate to its inverse's, verbs by their pairs.
    const inverses = {};
    Object.entries(raw.verbs).forEach(([id, v]) => {
        if (v.pair) inverses[json.verbKey(id)] = json.verbKey(v.pair);
    });
    rows.forEach((row) => {
        if (!row.inverse || inverses[row.predicate]) return;
        const segments = row.inverse.path.split('.');
        inverses[row.predicate] = segments[0] === 'edges' ? segments[1] : segments[segments.length - 1];
    });

    const listed = [...rows.values()].map(({
        narrowed, inverse, omcPredicate, ...row
    }) => ({
        ...row,
        omcPredicate: omcPredicate ?? (row.rdf.length === 1 ? row.rdf[0] : null),
        inverse: inverse && { path: inverse.path, ...(inverse.maxItems !== undefined ? { maxItems: inverse.maxItems } : {}) },
        ...(narrowed.length ? { narrowed: unique(narrowed.map((one) => JSON.stringify(one))).map((one) => JSON.parse(one)) } : {}),
    }));
    return {
        document: {
            generated: {
                format: 'omc-model-edges',
                version: 1,
                model: raw.version.id,
                schemaVersion: raw.version.json?.schemaVersion ?? null,
                edges: raw.edges.length,
                rows: listed.length,
            },
            rows: listed,
            spread,
            inverses,
        },
        problems,
    };
}
