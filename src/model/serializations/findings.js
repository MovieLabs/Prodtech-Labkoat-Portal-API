/**
 * How a check gathers its findings. Each finding is `{severity, where, about, message}`: `where` the
 * words a reader sees, and `about` the records it is about, where it is fixed, as `{kind, key}`
 * (`{kind: 'version'}` for the Version's own settings). A finding is always about one record or more.
 *
 * @module model/serializations/findings
 */

/** One record a finding is about. */
const recordOf = ((kind, key) => (kind === 'version' ? { kind } : { kind, key }));

/**
 * Where a finding is: about one record, in the words `kind key` unless others are given.
 *
 * @param {string} kind - `version`, `class`, `property`, `vocabulary`, `datatype`, `verb`, `edge` or `term`
 * @param {string} [key] - None for the Version
 * @param {string} [words] - What a reader sees, where `kind key` would not say it
 * @returns {{where: string, about: Array<{kind: string, key?: string}>}}
 */
export const on = ((kind, key, words = kind === 'version' ? 'version' : `${kind} ${key}`) => ({ where: words, about: [recordOf(kind, key)] }));

/**
 * Where a finding about no single record is, in words; the records come with it as it is raised,
 * as a clash's do.
 *
 * @param {string} words
 * @returns {{where: string, about: Array<object>}}
 */
export const across = ((words) => ({ where: words, about: [] }));

/**
 * A thing a name is given to, for `clash`: a record, said as its key unless other words are given.
 *
 * @param {string} kind
 * @param {string} key
 * @param {string} [said]
 * @returns {{said: string, kind: string, key: string}}
 */
export const named = ((kind, key, said = key) => ({ said, kind, key }));

/** The same records once each, in order. */
const once = ((records) => records.filter((one, index) => records.findIndex((other) => other.kind === one.kind && other.key === one.key) === index));

/**
 * An empty list of findings, with how to add one and how to report names given to two things.
 *
 * @param {object} [extra] - Fields every finding carries, such as its `layer`
 * @returns {{findings: Array<{severity: string, where: string, about: Array<object>, message: string}>,
 *   add: function(string, {where: string, about: Array<object>}, string): void,
 *   clash: function(Array<[string, {said: string, kind?: string, key?: string}]>, {where: string, about: Array<object>}): void}}
 */
export const findingsList = ((extra = {}) => {
    const findings = [];
    const add = ((severity, place, message) => findings.push({
        severity, where: place.where, about: place.about, message, ...extra,
    }));
    /**
     * Each name given to two different things, as an error about both and about the place's own
     * records. `names` is `[name, thing]` pairs, a thing being what the message calls it (`said`)
     * and, where it is a record, its `kind` and `key` (`named`).
     */
    const clash = ((names, place) => {
        const seen = new Map();
        names.forEach(([name, thing]) => {
            const first = seen.get(name);
            if (first && first.said !== thing.said) {
                const records = [first, thing].filter((one) => one.kind).map((one) => recordOf(one.kind, one.key));
                add('error', { where: place.where, about: once([...place.about, ...records]) }, `${name} names both ${first.said} and ${thing.said}`);
            }
            seen.set(name, thing);
        });
    });
    return { findings, add, clash };
});
