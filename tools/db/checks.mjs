/**
 * Assertions for a check script (`*.db-check.mjs`), which throws on the first failure and prints
 * how many passed.
 *
 * ```js
 * const { is, thrown, passed } = checks('write.db-check');
 * is('a term is stored', await term(id) !== null, true);
 * passed();
 * ```
 *
 * @param {string} name - Printed with the count
 * @returns {{is: function(string, *, *): void, thrown: function(function(): Promise<*>): Promise<Error|null>,
 *   passed: function(): void}}
 */
export function checks(name) {
    let checked = 0;
    return {
        /** Throw unless `got` and `wanted` are the same as JSON. */
        is(what, got, wanted) {
            if (JSON.stringify(got) !== JSON.stringify(wanted)) {
                throw new Error(`${what}\n  got:    ${JSON.stringify(got)}\n  wanted: ${JSON.stringify(wanted)}`);
            }
            checked += 1;
        },
        /** What `fn` threw, or null. */
        async thrown(fn) {
            try {
                await fn();
                return null;
            } catch (err) {
                return err;
            }
        },
        passed() {
            console.log(`${name}: ${checked} checks passed`);
        },
    };
}
