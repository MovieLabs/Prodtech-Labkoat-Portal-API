/**
 * How a serialization's check gathers its findings.
 *
 * @module model/serializations/findings
 */

/**
 * An empty list of findings, with how to add one and how to report names given to two things.
 *
 * @returns {{findings: Array<{severity: string, where: string, message: string}>,
 *   add: function(string, string, string): void, clash: function(Array<[string, string]>, string): void}}
 */
export const findingsList = (() => {
    const findings = [];
    const add = ((severity, where, message) => findings.push({ severity, where, message }));
    /** Each name given to two different things, as an error: `names` is `[name, what it names]` pairs. */
    const clash = ((names, where) => {
        const seen = new Map();
        names.forEach(([name, id]) => {
            if (seen.has(name) && seen.get(name) !== id) add('error', where, `${name} names both ${seen.get(name)} and ${id}`);
            seen.set(name, id);
        });
    });
    return { findings, add, clash };
});
