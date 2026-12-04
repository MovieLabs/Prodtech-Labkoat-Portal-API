/**
 * Terms whose names are close enough to be the same thing: the duplicate check behind the warning
 * while a label is typed, and the duplicates report.
 *
 * Two names match when, compared case-insensitively and with camelCase read as words:
 *
 * - they are the same once a trailing "Entity" and a plural ending are taken off ("Assets",
 *   "Asset Entity" and "asset" all match "Asset"), or
 * - both are at least `FUZZY_MIN_LENGTH` characters and differ by at most `FUZZY_MAX_EDITS`
 *   insertions, deletions or substitutions ("Colour Space" and "Color Space").
 *
 * Preferred and alternate labels are both compared. A pair of terms linked `distinctFrom`, either
 * way round, is never reported; the duplicates report also leaves out a pair where one replaced the
 * other or either is deprecated.
 *
 * @module vocabulary/similar
 */

/** The shortest name compared by edit distance. Shorter ones match too much. */
export const FUZZY_MIN_LENGTH = 6;

/** The most edits two names may differ by and still match. */
export const FUZZY_MAX_EDITS = 2;

/** The label types compared: what a term is called, rather than how it is written in a schema. */
const COMPARED = new Set(['pref', 'alternate', 'synonym', 'abbreviation', 'acronym']);

/**
 * A name folded for comparison: camelCase split into words, lowercase, single-spaced, without a
 * trailing "entity".
 *
 * @param {string} value
 * @returns {string}
 */
export const folded = ((value) => String(value ?? '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s+entity$/, '')
    .trim());

/**
 * A folded name with a plural ending taken off its last word.
 *
 * @param {string} value - Already folded
 * @returns {string}
 */
export function stem(value) {
    if (value.length <= 3) return value;
    if (/ies$/.test(value)) return value.replace(/ies$/, 'y');
    if (/(s|x|z|ch|sh)es$/.test(value)) return value.replace(/es$/, '');
    if (/[^s]s$/.test(value)) return value.slice(0, -1);
    return value;
}

/**
 * Edit distance between two strings, or `limit + 1` once it is certain to exceed `limit`.
 *
 * @param {string} a
 * @param {string} b
 * @param {number} limit
 * @returns {number}
 */
export function boundedDistance(a, b, limit) {
    if (Math.abs(a.length - b.length) > limit) return limit + 1;
    let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i += 1) {
        const current = [i];
        let best = i;
        for (let j = 1; j <= b.length; j += 1) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
            best = Math.min(best, current[j]);
        }
        if (best > limit) return limit + 1;
        previous = current;
    }
    return previous[b.length];
}

/**
 * How two names match, or null.
 *
 * @param {string} a
 * @param {string} b
 * @returns {'same'|'variant'|'close'|null} `same` once folded; `variant` once a plural ending is
 *   taken off; `close` within the edit distance
 */
export function nameMatch(a, b) {
    const fa = folded(a);
    const fb = folded(b);
    if (!fa || !fb) return null;
    if (fa === fb) return 'same';
    if (stem(fa) === stem(fb)) return 'variant';
    if (fa.length >= FUZZY_MIN_LENGTH && fb.length >= FUZZY_MIN_LENGTH
        && boundedDistance(fa, fb, FUZZY_MAX_EDITS) <= FUZZY_MAX_EDITS) return 'close';
    return null;
}

/**
 * The names of a term that are compared.
 *
 * @param {object} term
 * @returns {string[]}
 */
export const comparedNames = ((term) => [...new Set((term?.label ?? [])
    .filter((label) => COMPARED.has(label.labelType) && label.value)
    .map((label) => label.value))]);

/**
 * Whether two terms are recorded as distinct.
 *
 * @param {object} a
 * @param {object} b
 * @returns {boolean}
 */
export const markedDistinct = ((a, b) => [[a, b], [b, a]].some(([one, other]) => (one?.link ?? [])
    .some((link) => link.linkType === 'distinctFrom' && link.term === other?._id)));

/**
 * Whether a pair is already settled: recorded as distinct, one replaced by the other, or either one
 * deprecated.
 *
 * @param {object} a
 * @param {object} b
 * @returns {boolean}
 */
export const settled = ((a, b) => markedDistinct(a, b)
    || a?.status === 'deprecated' || b?.status === 'deprecated'
    || [[a, b], [b, a]].some(([one, other]) => (one?.link ?? [])
        .some((link) => link.linkType === 'replacedBy' && link.term === other?._id)));

/**
 * @typedef {object} Similar
 * @property {string} id - The other term
 * @property {string} label - Its name that matched
 * @property {string} name - The name it was compared with
 * @property {'same'|'variant'|'close'} how
 */

/**
 * Terms whose names match any of these names.
 *
 * @param {string[]} names
 * @param {Array<object>} terms - Every term
 * @param {object} [options]
 * @param {object} [options.self] - The term being named, left out along with any it is distinct from
 * @returns {Array<Similar>} One entry per matching term, closest kind of match first
 */
export function similarTo(names, terms, { self = null } = {}) {
    const rank = { same: 0, variant: 1, close: 2 };
    const found = new Map();
    terms.forEach((term) => {
        if (self && (term._id === self._id || markedDistinct(self, term))) return;
        comparedNames(term).forEach((label) => names.forEach((name) => {
            const how = nameMatch(name, label);
            if (!how) return;
            const held = found.get(term._id);
            if (!held || rank[how] < rank[held.how]) found.set(term._id, { id: term._id, label, name, how });
        }));
    });
    return [...found.values()].sort((a, b) => rank[a.how] - rank[b.how] || a.label.localeCompare(b.label));
}

/**
 * Every pair of terms whose names match and is not yet settled, for the duplicates report.
 *
 * Names are bucketed by length so edit distance is computed only where it can succeed.
 *
 * @param {Array<object>} terms
 * @returns {Array<{a: string, b: string, aLabel: string, bLabel: string, how: string}>}
 */
export function duplicatePairs(terms) {
    const entries = terms.flatMap((term) => comparedNames(term).map((name) => ({ term, name, key: folded(name) })))
        .filter((entry) => entry.key);
    const byLength = new Map();
    entries.forEach((entry) => {
        const list = byLength.get(entry.key.length) ?? [];
        list.push(entry);
        byLength.set(entry.key.length, list);
    });
    const byStem = new Map();
    entries.forEach((entry) => {
        const list = byStem.get(stem(entry.key)) ?? [];
        list.push(entry);
        byStem.set(stem(entry.key), list);
    });

    const rank = { same: 0, variant: 1, close: 2 };
    const pairs = new Map();
    const note = ((x, y, how) => {
        if (x.term._id === y.term._id || settled(x.term, y.term)) return;
        const [first, second] = x.term._id < y.term._id ? [x, y] : [y, x];
        const key = `${first.term._id}|${second.term._id}`;
        const held = pairs.get(key);
        if (held && rank[held.how] <= rank[how]) return;
        pairs.set(key, {
            a: first.term._id, b: second.term._id, aLabel: first.name, bLabel: second.name, how,
        });
    });

    byStem.forEach((list) => list.forEach((x, i) => list.slice(i + 1)
        .forEach((y) => note(x, y, x.key === y.key ? 'same' : 'variant'))));

    entries.forEach((x) => {
        if (x.key.length < FUZZY_MIN_LENGTH) return;
        for (let length = x.key.length; length <= x.key.length + FUZZY_MAX_EDITS; length += 1) {
            (byLength.get(length) ?? []).forEach((y) => {
                if (y.key.length < FUZZY_MIN_LENGTH || x.key === y.key) return;
                if (length === x.key.length && y.key <= x.key) return;
                if (stem(x.key) === stem(y.key)) return;
                if (boundedDistance(x.key, y.key, FUZZY_MAX_EDITS) <= FUZZY_MAX_EDITS) note(x, y, 'close');
            });
        }
    });

    return [...pairs.values()].sort((p, q) => rank[p.how] - rank[q.how] || p.aLabel.localeCompare(q.aLabel));
}
