/**
 * The one-time pass that ends a Version's local terms. First, within the Version: a local term
 * nothing names goes, then local terms sharing a label are merged (`mergeTerms`), a property into the
 * class it names where one is a class. What is left is minted in the vocabulary, and each local id
 * is swapped for its minted one in every record (`reidentify`). `tools/model/local-terms.mjs` runs it.
 *
 * Pure, like the migrations.
 *
 * @module model/store/localTerms
 */

import { isLocal } from '../terms.js';

import { mergeTerms } from './mergeTerms.js';
import { fromRecords, reidentify, termIdsIn } from './records.js';

/** A local id with no number at its end, kept before a numbered one (`local:bitDepth` before `local:bitDepth2`). */
const byPlainId = ((a, b) => Number(/\d$/.test(a)) - Number(/\d$/.test(b)) || a.localeCompare(b));

/**
 * Drop the local terms nothing names, and merge those that share a label. The kept term takes the
 * one definition among them where it has none; terms giving two different definitions are not merged.
 *
 * @param {Array<object>} records - A Version's records
 * @param {function(object): object} restamp
 * @returns {{records: Array<object>, merged: Array<{into: string, from: string[], label: string}>,
 *   refused: Array<{label: string, ids: string[], reason: string}>, dropped: string[],
 *   toMint: Array<{id: string, label: string, definition: string}>}}
 */
export function planLocalTerms(records, restamp) {
    const named = termIdsIn(fromRecords(records, new Map()).raw);
    const dropped = records.filter((one) => one.kind === 'term' && isLocal(one.key) && !named.has(one.key)).map((one) => one.key);
    const terms = records.filter((one) => one.kind === 'term' && isLocal(one.key) && !dropped.includes(one.key));
    const classes = new Set(records.filter((one) => one.kind === 'class').map((one) => one.key));
    const byLabel = new Map();
    terms.forEach((one) => byLabel.set(one.body.label, [...(byLabel.get(one.body.label) ?? []), one.key]));
    const definitionOf = ((id) => terms.find((one) => one.key === id)?.body.definition ?? '');

    let now = records.filter((one) => !(one.kind === 'term' && dropped.includes(one.key)));
    const merged = [];
    const refused = [];
    [...byLabel].filter(([, ids]) => ids.length > 1).forEach(([label, ids]) => {
        const held = ids.filter((id) => classes.has(id));
        const into = held.length === 1 ? held[0] : [...ids].sort(byPlainId)[0];
        const from = ids.filter((id) => id !== into);
        const definitions = [...new Set(ids.map(definitionOf).filter(Boolean))];
        if (definitions.length > 1) {
            refused.push({ label, ids, reason: 'they are defined differently' });
            return;
        }
        const wording = definitions.length && !definitionOf(into) ? { definition: definitions[0] } : {};
        try {
            now = mergeTerms(now, into, from, restamp, wording).records;
            merged.push({ into, from, label });
        } catch (err) {
            refused.push({ label, ids, reason: err.message.replace(/^The merge is refused:\n\s*/, '').replace(/\n\s*/g, '; ') });
        }
    });

    const toMint = now.filter((one) => one.kind === 'term' && isLocal(one.key))
        .map((one) => ({ id: one.key, label: one.body.label, definition: one.body.definition ?? '' }));
    return {
        records: now, merged, refused, dropped, toMint,
    };
}

/**
 * Each local term swapped for the vocabulary term minted for it, in every record; its own record goes.
 *
 * @param {Array<object>} records
 * @param {Map<string, string>} minted - Local id to vocabulary id
 * @param {function(object): object} restamp
 * @returns {Array<object>}
 */
export function swapMinted(records, minted, restamp) {
    let now = records;
    minted.forEach((to, from) => {
        const done = reidentify(now, from, to);
        const changed = new Set(done.changed.map(({ now: one }) => one));
        now = done.records.map((one) => (changed.has(one) ? restamp(one) : one));
    });
    return now;
}
