/**
 * The rules over a Controlled Vocabulary's hierarchy, stated once for the check and every
 * serialization. A value is `{term, broader}`, and its broader term counts only where it is one of
 * the vocabulary's: a value whose broader term is missing sits at the top.
 *
 * Labkoat-Portal mirrors these, function by function, in
 * `src/Components/Vocabulary/services/vocabularyRules.js`; `vocabularyRules.verify.mjs` in each repo
 * holds the same cases, so a change here is made there too.
 *
 * Pure, and importing nothing.
 *
 * @module model/vocabularyRules
 */

/**
 * The value a value's broader term names, where it is one of the vocabulary's.
 *
 * @param {Array<{term: string, broader?: string|null}>} values - The vocabulary's
 * @param {{term: string, broader?: string|null}} value
 * @returns {object|undefined}
 */
export const broaderOf = ((values, value) => (value.broader ? values.find((one) => one.term === value.broader) : undefined));

/** The values at the top: those whose broader term is not one of the vocabulary's. */
export const topValues = ((values) => values.filter((one) => !broaderOf(values, one)));

/** The values with none beneath them. */
export const narrowestValues = ((values) => values.filter((one) => !values.some((other) => other.broader === one.term)));

/**
 * The values a vocabulary lists, in order, as its `listed` says: every one (absent), the top ones,
 * or the narrowest.
 *
 * @param {Array<object>} values
 * @param {'top'|'narrowest'} [listed]
 * @returns {Array<object>}
 */
export const listedOf = ((values, listed) => {
    if (listed === 'top') return topValues(values);
    if (listed === 'narrowest') return narrowestValues(values);
    return values;
});

/** Whether a vocabulary has a hierarchy: some value's broader term is one of its own. */
export const isHierarchical = ((values) => values.some((one) => broaderOf(values, one)));

/**
 * A value and the values broader than it, from the top down to it; a loop is walked once.
 *
 * @param {Array<object>} values
 * @param {object} value
 * @returns {Array<object>}
 */
export const pathTo = ((values, value) => {
    const path = [value];
    for (let next = broaderOf(values, value); next && !path.includes(next); next = broaderOf(values, next)) path.unshift(next);
    return path;
});

/**
 * Whether a term sits at or beneath another in its vocabulary.
 *
 * @param {Array<object>} values
 * @param {string} term
 * @param {string} other
 * @returns {boolean}
 */
export const isBeneath = ((values, term, other) => {
    const value = values.find((one) => one.term === term);
    return value ? pathTo(values, value).some((one) => one.term === other) : term === other;
});
