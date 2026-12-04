/**
 * Dictionary membership written from views: every term a view shows is a member of the view's
 * Dictionary, including terms reached through another term's member list.
 *
 * Membership is only ever added here. Leaving a Dictionary is an explicit act (`bulk.js`), refused
 * for a term one of the Dictionary's views still shows.
 *
 * @module vocabulary/store/membership
 */

import { resolveView } from '../resolve.js';

import { VOCAB_TERMS, vocabCollection } from './collections.js';
import { withHistory } from './history.js';
import { listViews } from './read.js';

/**
 * Every term a view shows, hidden headings and status-filtered terms included.
 *
 * @param {string} viewId
 * @returns {Promise<string[]>}
 */
export async function termsShownBy(viewId) {
    const resolution = await resolveView({ viewId });
    return [...resolution.terms.keys()];
}

/**
 * The views that show each term, by term id. Resolves every view once.
 *
 * @returns {Promise<Map<string, string[]>>}
 */
export async function viewsByTerm() {
    const found = new Map();
    for (const view of await listViews()) {
        (await termsShownBy(view._id)).forEach((id) => found.set(id, [...(found.get(id) ?? []), view._id]));
    }
    return found;
}

/**
 * The terms each Dictionary's views show, by Dictionary.
 *
 * @param {Array<object>} [views] - Defaults to every view
 * @returns {Promise<Map<string, Set<string>>>}
 */
export async function shownByDictionary(views) {
    const shown = new Map();
    for (const view of views ?? await listViews()) {
        if (!view.dictionary) continue;
        const ids = await termsShownBy(view._id);
        const into = shown.get(view.dictionary) ?? new Set();
        ids.forEach((id) => into.add(id));
        shown.set(view.dictionary, into);
    }
    return shown;
}

/**
 * Write the membership each view implies, for the views named or every view with a Dictionary.
 *
 * Each term changed is recorded in its history. A failure is logged and not thrown, since the write
 * that called this has already succeeded; `missingMembership` reports what is left undone.
 *
 * @param {string} [actor]
 * @param {string[]} [viewIds]
 * @returns {Promise<{added: number}>}
 */
export async function syncMembership(actor, viewIds = null) {
    try {
        const views = (await listViews()).filter((view) => view.dictionary
            && (!viewIds || viewIds.includes(view._id)));
        let added = 0;
        for (const [dictionary, ids] of await shownByDictionary(views)) {
            const filter = { _id: { $in: [...ids] }, dictionary: { $ne: dictionary } };
            // The `modified` stamp is left alone: it is what the editor's stale-write check compares,
            // and a term placed a moment ago must still save from the copy the editor holds.
            const outcome = await withHistory(VOCAB_TERMS, filter, actor, () => vocabCollection(VOCAB_TERMS)
                .updateMany(filter, { $addToSet: { dictionary } }));
            added += outcome?.modifiedCount ?? 0;
        }
        return { added };
    } catch (err) {
        console.error('Dictionary membership was not written:', err);
        return { added: 0 };
    }
}

let running = null;
let pending = null;

/**
 * Sync membership after the current write has answered, one run at a time.
 *
 * Resolving every Dictionary's views takes too long to sit in front of a drag on the graph, so this
 * is not awaited. Requests made while a run is going collapse into one more run; it joins the
 * caller's history batch, since the batch id travels with the async context.
 *
 * @param {string} [actor]
 */
export function scheduleMembershipSync(actor) {
    if (running) {
        pending = { actor };
        return;
    }
    running = syncMembership(actor).finally(() => {
        running = null;
        if (pending) {
            const next = pending;
            pending = null;
            scheduleMembershipSync(next.actor);
        }
    });
}

/** Resolves once no sync is running or queued, for a caller that must wait (scripts, checks). */
export async function membershipSettled() {
    while (running) await running;
}

/**
 * Terms a Dictionary's views show that are not stored as its members.
 *
 * @returns {Promise<Array<{dictionary: string, terms: string[]}>>}
 */
export async function missingMembership() {
    const missing = [];
    for (const [dictionary, ids] of await shownByDictionary()) {
        const absent = await vocabCollection(VOCAB_TERMS)
            .find({ _id: { $in: [...ids] }, dictionary: { $ne: dictionary } }, { projection: { _id: 1 } })
            .toArray();
        if (absent.length) missing.push({ dictionary, terms: absent.map((doc) => doc._id) });
    }
    return missing;
}
