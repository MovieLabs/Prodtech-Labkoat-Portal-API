/**
 * A class's properties and edges as table rows, laid out the way the OMC model documents lay them out
 * (`Overview-NotationalConventions/ClassDefinitions.md`). The Portal's Doc Editor turns the rows into
 * markdown.
 *
 * Both tables cover the class and every class below it, in the view's order.
 *
 * - **Properties:** per class, its superclasses, then what it holds — fields, attached records, slots —
 *   then its intrinsic relationships, the directions published at a named property of the entity.
 * - **Edges:** every other relationship a class is at either end of, written from that class's side,
 *   each row carrying the direction leaving it and the one answering it.
 *
 * @module vocabulary/edges/docTables
 */

import { DIRECTIONS, carries } from './check.js';
import { qualifierFor } from './classes.js';

/**
 * What a direction is called: its OMC-JSON predicate, or its RDF name where it publishes only to RDF.
 *
 * @param {object} [stored] - One direction of an edge
 * @returns {string|null} Null where it publishes nothing
 */
function nameOf(stored) {
    if (stored?.json?.include) return stored?.names?.predicate?.value ?? null;
    if (stored?.rdf?.include !== false) return stored?.names?.rdfName?.value ?? null;
    return null;
}

/** Whether a direction is published at a named property of the entity rather than under `edges`. */
const isIntrinsic = ((stored) => stored?.names?.placement?.value === 'property');

/**
 * An edge end as the documents write it: the class, narrowed as `Asset(Script)`.
 *
 * @param {object} index - From `classIndex`
 * @param {object} [end] - An edge's `domain` or `range`
 * @returns {{id: string, label: string}}
 */
function endOf(index, end) {
    const label = index.classes.get(end?.term)?.label ?? end?.term ?? '';
    const narrowed = qualifierFor(index.qualifiers, end?.qualifier);
    return { id: end?.term, label: narrowed ? `${label}(${narrowed.value.label})` : label };
}

/**
 * A class and every class below it, in the view's order.
 *
 * @param {object} index
 * @param {string} id
 * @returns {object[]} Class entries
 */
function subtree(index, id) {
    return [...index.classes.values()].filter((entry) => entry.id === id || entry.ancestors.includes(id));
}

/**
 * The directions of an edge that leave a class, with the direction answering each.
 *
 * A self-loop leaves the class both ways and is listed once, forward.
 *
 * @param {object} edge
 * @param {string} classId
 * @returns {Array<{direction: string, from: string, to: string, other: string}>}
 */
function leaving(edge, classId) {
    const found = DIRECTIONS
        .filter(({ from }) => edge[from]?.term === classId)
        .map((dir) => ({ ...dir, other: dir.direction === 'forward' ? 'reverse' : 'forward' }));
    return found.slice(0, 1);
}

/**
 * The properties table for a class and its subclasses.
 *
 * @param {object} params
 * @param {object} params.index - From `classIndex`
 * @param {Array<object>} params.edges - Stored edges
 * @param {string} params.id - A class's term id
 * @returns {Array<{class: object, supers: object[], inherits: object[], rows: object[]}>|null} One
 *   block per class; null when the id is not a class
 */
export function propertyTables({ index, edges, id }) {
    if (!index.classes.has(id)) return null;
    const ref = ((classId) => ({ id: classId, label: index.classes.get(classId)?.label ?? classId }));

    return subtree(index, id).map((entry) => {
        const held = (entry.members ?? []).map((member) => {
            const base = { id: member.id, attribute: member.label, description: member.definition ?? '' };
            if (member.kind === 'field') return { ...base, kind: 'field', type: member.datatype };
            if (member.kind === 'record') return { ...base, kind: 'record', type: member.label };
            if (member.kind === 'slot') return { ...base, kind: 'slot', type: member.holds.map((one) => one.label).join(' or ') };
            return { ...base, kind: 'member', type: '' };
        });

        const intrinsic = [];
        edges.forEach((edge) => {
            leaving(edge, entry.id).forEach(({ direction, to }) => {
                const stored = edge[direction];
                if (!carries(edge, direction) || !isIntrinsic(stored)) return;
                const name = nameOf(stored);
                if (!name) return;
                const range = endOf(index, edge[to]);
                intrinsic.push({
                    id: range.id,
                    kind: 'relationship',
                    attribute: `${name}→`,
                    type: range.label,
                    description: index.classes.get(range.id)?.definition ?? '',
                });
            });
        });
        intrinsic.sort((a, b) => a.attribute.localeCompare(b.attribute) || a.type.localeCompare(b.type));

        return {
            class: ref(entry.id),
            supers: entry.supers.map(ref),
            inherits: entry.ancestors.map(ref),
            rows: [...held, ...intrinsic],
        };
    });
}

/**
 * The edges table for a class and its subclasses.
 *
 * @param {object} params
 * @param {object} params.index - From `classIndex`
 * @param {Array<object>} params.edges - Stored edges
 * @param {string} params.id - A class's term id
 * @returns {Array<{domain: object, out: string|null, back: string|null, range: object}>|null} Null when
 *   the id is not a class
 */
export function edgeTable({ index, edges, id }) {
    if (!index.classes.has(id)) return null;

    return subtree(index, id).flatMap((entry) => {
        const rows = [];
        edges.forEach((edge) => {
            leaving(edge, entry.id).forEach(({ direction, other, to }) => {
                const outStored = carries(edge, direction) ? edge[direction] : null;
                if (isIntrinsic(outStored)) return;
                const out = outStored ? nameOf(outStored) : null;
                const back = carries(edge, other) ? nameOf(edge[other]) : null;
                if (!out && !back) return;
                rows.push({
                    domain: { id: entry.id, label: entry.label },
                    out,
                    back,
                    range: endOf(index, edge[to]),
                });
            });
        });
        return rows.sort((a, b) => (a.out ?? a.back).localeCompare(b.out ?? b.back) || a.range.label.localeCompare(b.range.label));
    });
}
