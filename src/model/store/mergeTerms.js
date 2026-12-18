/**
 * Merge several property terms of a Version into one: every row, edge path and other value naming
 * one of them names the term kept, and their own records go. Pure: a Version's records in, changed, with what changed.
 *
 * @module model/store/mergeTerms
 */

import { doubledBy, openModel } from '../openModel.js';

import { canonical, fromRecords, record } from './records.js';

/** Record kinds a merged term may not be the key of: a merge joins names of rows, not these. */
const NOT_A_ROW_NAME = ['class', 'datatype', 'vocabulary', 'verb', 'edge'];

/**
 * Make each of `from` the term `into`: a value or body key naming one names `into`; the term and
 * property records of `from` go. Refused, changing nothing, where the merge would lose something:
 * a merged term that is also a class, datatype, vocabulary, verb or edge; a property record of
 * `from` that differs from the one kept; a class left holding the one term on two rows, counting
 * inherited rows.
 *
 * @param {Array<object>} records - A Version's records
 * @param {string} into - The term kept
 * @param {string[]} from - The terms merged into it
 * @param {function(object): object} restamp
 * @param {{label?: string, definition?: string}} [wording] - Set on the kept term's own record
 * @returns {import('./migrations.js').Migrated}
 * @throws {Error} Naming each reason the merge is refused
 */
export function mergeTerms(records, into, from, restamp, wording = {}) {
    const merged = new Set(from);
    const of = ((kind, key) => records.find((one) => one.kind === kind && one.key === key));
    const refusals = [];
    if (merged.has(into) || !from.length) refusals.push('give one term to keep and at least one other to merge into it');
    records.filter((one) => merged.has(one.key) && NOT_A_ROW_NAME.includes(one.kind)).forEach((one) => refusals.push(`${one.key} is a ${one.kind}`));
    const kept = of('property', into)?.body;
    from.forEach((id) => {
        const own = of('property', id)?.body;
        if (own && kept && canonical(own) !== canonical(kept)) refusals.push(`${id}'s property record differs from ${into}'s: make them the same first`);
    });
    if ((wording.label || wording.definition) && !of('term', into)) refusals.push(`${into} has no term record of its own to set the wording on`);

    const swap = ((text) => (merged.has(text) ? into : text));
    const rewrite = ((value) => {
        if (typeof value === 'string') return swap(value);
        if (Array.isArray(value)) return value.map(rewrite);
        if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, inner]) => [swap(key), rewrite(inner)]));
        return value;
    });
    const firstProperty = from.map((id) => of('property', id)).find(Boolean);
    const changed = [];
    const after = records.flatMap((one) => {
        if (merged.has(one.key) && one.kind === 'term') {
            changed.push({ kind: one.kind, key: one.key, fields: ['dropped'] });
            return [];
        }
        if (merged.has(one.key) && one.kind === 'property') {
            if (kept || one !== firstProperty) {
                changed.push({ kind: one.kind, key: one.key, fields: ['dropped'] });
                return [];
            }
            changed.push({ kind: one.kind, key: into, fields: ['key'] });
            return [restamp({ ...one, ...record(one.version, one.kind, into, one.body) })];
        }
        const worded = one.kind === 'term' && one.key === into ? { ...one.body, ...wording } : one.body;
        const body = rewrite(worded);
        if (canonical(body) === canonical(one.body)) return [one];
        changed.push({ kind: one.kind, key: one.key, fields: ['body'] });
        return [restamp({ ...one, ...record(one.version, one.kind, one.key, body) })];
    });
    const opened = ((list) => openModel(fromRecords(list, new Map()).raw));
    doubledBy(opened(records), opened(after), into)
        .forEach((id) => refusals.push(`${id} would hold ${into} on more than one row, counting inherited rows`));
    if (refusals.length) throw new Error(`The merge is refused:\n  ${refusals.join('\n  ')}`);
    return { records: after, changed };
}
