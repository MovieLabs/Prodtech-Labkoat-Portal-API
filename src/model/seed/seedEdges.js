/**
 * A seeded model's edges, from the Edge Editor's records.
 *
 * Each record joins a domain and a range class and names how each direction is written: as an
 * intrinsic property the holder reaches by a path (`versionInfo.Revision`), or as a verb in its
 * `edges` object. A path is resolved through the seeded model itself, so an end it cannot follow is
 * reported, not guessed. A record whose class is not a class of the model is kept on the Entity
 * JSON writes it as, when the record names one, and that is reported too. The edges are then made
 * over into the model's format (`edgeRecords.js`): its verbs become local terms, and what that
 * changes is reported.
 *
 * @module model/seed/seedEdges
 */

import { openJson } from '../serializations/json/openJson.js';
import { openRdf } from '../serializations/rdf/openRdf.js';

import { toModelEdges } from './edgeRecords.js';

/** A name the record gives, with its override applied. */
const named = ((name) => name?.override ?? name?.value ?? null);

/**
 * @param {Array<object>} records - The Edge Editor's edge records
 * @param {object} model - The seeded model, from `openModel`
 * @returns {{edges: Array<object>, verbs: Object<string, object>, terms: Object<string, object>,
 *   decisions: Array<{kind: string, where: string, message: string}>}}
 */
export function seedEdges(records, model) {
    const decisions = [];
    const decide = ((where, message) => decisions.push({ kind: 'edge', where, message }));
    const { raw } = model;
    const names = openJson(model);

    /** The model class for one end of a record: its own term, or the Entity JSON writes it as. */
    const classFor = ((side, basis, where) => {
        if (model.isEntity(side.term)) return side.term;
        const projected = basis?.jsonTerm;
        if (projected && model.isEntity(projected)) {
            decide(where, `${basis.label ?? side.term} is not a class of the model; kept on ${model.label(projected)}, the Entity JSON writes it as`);
            return projected;
        }
        return null;
    });

    /** One direction, or null when the record writes it nowhere. */
    const endFor = ((side, holder, where) => {
        if (!side || side.mode === 'none') return null;
        const json = side.json?.include !== false;
        const rdf = side.rdf?.include !== false;
        const placement = named(side.names?.placement);
        if (placement === 'property') {
            const keys = String(named(side.names?.path) ?? '').split('.').filter(Boolean);
            const path = names.resolvePath(holder, keys);
            if (!path) {
                decide(where, `${model.label(holder)} has no ${keys.join('.')}, so this direction is left out`);
                return null;
            }
            return { placement: 'property', path, json, rdf };
        }
        const verb = named(side.names?.predicate);
        if (!verb) return null;
        return { placement: 'edges', verb, rdfName: named(side.names?.rdfName) ?? verb, json, rdf };
    });

    const edges = [];
    records.forEach((record) => {
        const where = `${record._id} ${record.basis?.domain?.label ?? record.domain.term} → ${record.basis?.range?.label ?? record.range.term}`;
        const domain = classFor(record.domain, record.basis?.domain, where);
        const range = classFor(record.range, record.basis?.range, where);
        if (!domain || !range) {
            decide(where, 'joins a class that is not an Entity of the model; left out');
            return;
        }
        const forward = endFor(record.forward, domain, where);
        const reverse = endFor(record.reverse, range, where);
        if (!forward && !reverse) {
            decide(where, 'neither direction could be placed; left out');
            return;
        }
        // An edge is held from its forward end; a record placing only its reverse is turned round.
        const edge = forward
            ? { id: record._id, domain, range, forward, reverse }
            : { id: record._id, domain: range, range: domain, forward: reverse, reverse: null };
        if (record.spread) edge.spread = true;
        // A qualifier the Edge Editor narrows an end by: Asset narrowed to Production Set.
        const qualifiers = forward
            ? { domain: record.domain.qualifier, range: record.range.qualifier }
            : { domain: record.range.qualifier, range: record.domain.qualifier };
        const narrow = Object.fromEntries(Object.entries(qualifiers).filter(([, value]) => value));
        if (Object.keys(narrow).length) edge.narrow = narrow;
        edge.status = record.status;
        edges.push(edge);
    });

    // An intrinsic property no record covers is an edge with no inverse yet.
    const covered = new Set(edges.flatMap((edge) => [edge.forward, edge.reverse].filter((end) => end?.placement === 'property')
        .map((end) => end.path[end.path.length - 1])));
    Object.entries(raw.classes).filter(([id]) => model.isEntity(id)).forEach(([id]) => model.allRows(id)
        .filter((row) => !row.inherited && model.isIntrinsic(row.property) && !covered.has(row.property))
        .forEach((row) => decide(`${model.label(id)}.${names.jsonKey(row.property)}`, 'an intrinsic property with no edge record, so no inverse')));

    const made = toModelEdges(edges, { rdfClassName: openRdf(model).className, terms: new Set(Object.keys(raw.terms)) });
    made.notes.forEach((note) => decide('edge', note));
    return {
        edges: made.edges, verbs: made.verbs, terms: made.terms, decisions,
    };
}
