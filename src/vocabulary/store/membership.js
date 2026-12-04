/**
 * Which views show which terms, and the Dictionary membership that follows: every term a view
 * shows is a member of the view's Dictionary, including terms reached through another term's
 * arrangement.
 *
 * Every answer here is the arrangement module's `reach`, over one read of the store. Membership is
 * written by the write module, inside the commit that changes what a view reaches, so it is settled
 * before the write returns. It is only ever added; leaving a Dictionary is an explicit act
 * (`bulk.js`), refused for a term one of the Dictionary's views still shows.
 *
 * @module vocabulary/store/membership
 */

import { reach, missingMembership as missingFrom } from '../arrangement.js';

import { readArrangements } from './arrangements.js';
import { vocabularyWrite } from './vocabularyWrite.js';

/**
 * Every term a view shows, hidden headings and status-filtered terms included.
 *
 * @param {string} viewId
 * @returns {Promise<string[]>} Empty for a view that does not exist
 */
export async function termsShownBy(viewId) {
    const { views, terms } = await readArrangements();
    const view = views.find((one) => one._id === viewId);
    return view ? [...reach(view, terms).terms] : [];
}

/**
 * The views that show each term, by term id.
 *
 * @returns {Promise<Map<string, string[]>>}
 */
export async function viewsByTerm() {
    const { views, terms } = await readArrangements();
    const found = new Map();
    views.forEach((view) => reach(view, terms).terms
        .forEach((id) => found.set(id, [...(found.get(id) ?? []), view._id])));
    return found;
}

/**
 * The terms each Dictionary's views show, by Dictionary.
 *
 * @returns {Promise<Map<string, Set<string>>>}
 */
export async function shownByDictionary() {
    const { views, terms } = await readArrangements();
    const shown = new Map();
    views.filter((view) => view.dictionary).forEach((view) => {
        const into = shown.get(view.dictionary) ?? new Set();
        reach(view, terms).terms.forEach((id) => into.add(id));
        shown.set(view.dictionary, into);
    });
    return shown;
}

/**
 * Terms a Dictionary's views show that are not stored as its members. Empty unless something wrote
 * around the write module.
 *
 * @returns {Promise<Array<{dictionary: string, terms: string[]}>>}
 */
export async function missingMembership() {
    const { views, terms } = await readArrangements();
    const byDictionary = new Map();
    missingFrom(views, terms).forEach((dictionaries, id) => dictionaries.forEach((dictionary) => {
        byDictionary.set(dictionary, [...(byDictionary.get(dictionary) ?? []), id]);
    }));
    return [...byDictionary].map(([dictionary, ids]) => ({ dictionary, terms: ids.sort() }));
}

/**
 * Write whatever membership the views imply and the store lacks, as one commit.
 *
 * @param {string} actor
 * @returns {Promise<{added: number}>} How many terms joined a Dictionary
 */
export async function settleMembership(actor) {
    const { joined } = await vocabularyWrite(actor, { settle: true }).commit();
    return { added: joined.length };
}
