/**
 * A seeded model's edges: one for each Entity's own row to an Entity, with no inverse yet, made
 * over into the model's format (`edgeRecords.js`). What that changes is reported.
 *
 * @module model/seed/seedEdges
 */

import { openJson } from '../serializations/json/openJson.js';
import { openRdf } from '../serializations/rdf/openRdf.js';

import { toModelEdges } from './edgeRecords.js';

/**
 * @param {object} model - The seeded model, from `openModel`
 * @returns {{edges: Array<object>, verbs: Object<string, object>, terms: Object<string, object>,
 *   decisions: Array<{kind: string, where: string, message: string}>}}
 */
export function seedEdges(model) {
    const { raw } = model;
    const names = openJson(model);
    const links = Object.keys(raw.classes).flatMap(model.intrinsicLinks);
    const decisions = links.map((link) => ({
        kind: 'edge', where: `${model.label(link.holder)}.${names.jsonKey(link.property)}`, message: 'an intrinsic property: given an edge, with no inverse yet',
    }));
    const edges = links.map((link, at) => ({
        id: `local:e${at + 1}`, domain: link.holder, range: link.target, forward: { placement: 'property', path: [link.property], json: true, rdf: true }, reverse: null,
    }));

    const made = toModelEdges(edges, { rdfClassName: openRdf(model).className, terms: new Set(Object.keys(raw.terms)) });
    made.notes.forEach((note) => decisions.push({ kind: 'edge', where: 'edge', message: note }));
    return {
        edges: made.edges, verbs: made.verbs, terms: made.terms, decisions,
    };
}
