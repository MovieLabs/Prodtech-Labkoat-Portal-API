/**
 * Arrangements: where a term or view keeps its rows, and which terms a view reaches through them.
 *
 * A **container** holds member rows: a view's own `member`, a term's default arrangement (its
 * `member`), or one of its forks (`fork[].member`). A row names a term, and optionally which of that
 * term's arrangements it brings (`arrangement`: a fork id, or `'none'` for none). Everything that
 * needs to know that shape asks here rather than reading `member` and `fork` itself.
 *
 * **Reach** is which terms a view shows: every term on a row reached from the view, through the
 * arrangement each row brings, hidden headings and status-filtered terms included. It is a fact about
 * the arrangements alone, which is why it needs no resolution and is the one answer to "which views
 * reach X", Dictionary membership included. `resolveView` with no status filter reports the same set
 * as `reached`; with one, it does not walk the arrangement of a term the filter leaves out.
 *
 * Pure: give it documents, it touches no database.
 *
 * @module vocabulary/arrangement
 */

import { ARRANGEMENT_NONE, arrangementContainer } from './store/ids.js';

/**
 * The rows one arrangement of a term holds.
 *
 * @param {object|null} term
 * @param {string|null} [forkId] - Nothing for the term's default arrangement
 * @returns {Array<object>|null} The member array, or null when no such fork exists
 */
export function arrangementOf(term, forkId = null) {
    if (!term) return null;
    if (!forkId) return term.member ?? null;
    const fork = (term.fork ?? []).find((one) => one.id === forkId);
    return fork ? fork.member ?? [] : null;
}

/**
 * Every arrangement a term carries: the default first, when it has rows, then its forks.
 *
 * The default's name is held on the term as `arrangementName`, since the default is not a fork.
 *
 * @param {object} term
 * @returns {Array<{forkId: string|null, name: string|null, member: Array<object>}>}
 */
export function arrangementsOf(term) {
    const found = [];
    if (term?.member?.length) {
        found.push({ forkId: null, name: term.arrangementName ?? null, member: term.member });
    }
    (term?.fork ?? []).forEach((fork) => found.push({
        forkId: fork.id, name: fork.name ?? null, member: fork.member ?? [],
    }));
    return found;
}

/**
 * Every row a term or view holds, in its own list and in each fork.
 *
 * @param {object|null} doc
 * @returns {Array<object>}
 */
export const rowsOf = ((doc) => [...(doc?.member ?? []), ...(doc?.fork ?? []).flatMap((fork) => fork.member ?? [])]);

/**
 * A term or view with every one of its row lists passed through `change`. A list it does not carry
 * stays absent, except `member`, which a container always answers for.
 *
 * @param {object} doc
 * @param {function(Array<object>): Array<object>} change
 * @returns {object}
 */
export const withEveryRowList = ((doc, change) => ({
    ...doc,
    member: change(doc.member ?? []),
    ...(Array.isArray(doc.fork) ? { fork: doc.fork.map((fork) => ({ ...fork, member: change(fork.member ?? []) })) } : {}),
}));

/**
 * The rows of a list reachable from its top through `parent`, which are the ones a view walks. A row
 * whose parent is not in the list, or whose parents loop, is never reached.
 *
 * @param {Array<object>} rows
 * @returns {Array<object>}
 */
function rootedRows(rows) {
    const byParent = new Map();
    rows.forEach((row) => {
        const key = row.parent ?? null;
        if (!byParent.has(key)) byParent.set(key, []);
        byParent.get(key).push(row);
    });
    const found = [];
    const seen = new Set();
    const queue = [...(byParent.get(null) ?? [])];
    while (queue.length) {
        const row = queue.shift();
        if (seen.has(row)) continue;
        seen.add(row);
        found.push(row);
        queue.push(...(byParent.get(row.mid) ?? []));
    }
    return found;
}

/**
 * What a view reaches.
 *
 * @param {object} view - With its `member`
 * @param {Map<string, object>} terms - Every term, or at least every one the view can reach, with
 *   `member` and `fork`. A row naming a term not in it reaches nothing.
 * @returns {{terms: Set<string>, containers: Set<string>}} The terms shown, and the arrangements
 *   walked, by container id
 */
export function reach(view, terms) {
    const reached = new Set();
    const containers = new Set();
    const queue = [view.member ?? []];
    while (queue.length) {
        rootedRows(queue.shift()).forEach((row) => {
            const term = row.term ? terms.get(row.term) : null;
            if (!term) return;
            reached.add(row.term);
            if (row.arrangement === ARRANGEMENT_NONE) return;
            const rows = arrangementOf(term, row.arrangement ?? null);
            const into = arrangementContainer(row.term, row.arrangement ?? null);
            if (!rows?.length || containers.has(into)) return;
            containers.add(into);
            queue.push(rows);
        });
    }
    return { terms: reached, containers };
}

/**
 * The membership these views imply and these terms lack: each term a view with a Dictionary reaches
 * belongs to that Dictionary.
 *
 * @param {Array<object>} views
 * @param {Map<string, object>} terms - Every term, with `member`, `fork` and `dictionary`
 * @returns {Map<string, string[]>} Term id → the Dictionaries it should join
 */
export function missingMembership(views, terms) {
    const missing = new Map();
    views.filter((view) => view.dictionary).forEach((view) => {
        reach(view, terms).terms.forEach((id) => {
            if ((terms.get(id).dictionary ?? []).includes(view.dictionary)) return;
            const into = missing.get(id) ?? [];
            if (!into.includes(view.dictionary)) into.push(view.dictionary);
            missing.set(id, into);
        });
    });
    return missing;
}
