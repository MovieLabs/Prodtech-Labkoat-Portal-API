/**
 * Turning a model name, written in words ("Asset Structure", "LUT UID"), into the names a
 * serialization writes. Each serialization's names module decides which of these it uses where.
 *
 * @module model/serializations/casing
 */

/** The words of a name: its runs of letters and digits, an apostrophe joining its word (`Person's` is `Persons`). */
export const words = ((name) => String(name ?? '').replace(/['’]/g, '').split(/[^A-Za-z0-9]+/).filter(Boolean));

export const upperFirst = ((s) => (s ? s[0].toUpperCase() + s.slice(1) : ''));
export const lowerFirst = ((s) => (s ? s[0].toLowerCase() + s.slice(1) : ''));

/** Each word's first letter raised, the rest as written: `LUT UID` → `LUTUID`, `Asset Name` → `AssetName`. */
export const pascal = ((name) => words(name).map(upperFirst).join(''));

/**
 * The first word lowered (wholly, when it is all capitals), each later word's first letter raised
 * and the rest as written: `LUT UID` → `lutUID`, `URL` → `url`, `Asset Name` → `assetName`.
 */
export const camel = ((name) => words(name).map((word, at) => {
    if (at) return upperFirst(word);
    return word === word.toUpperCase() ? word.toLowerCase() : lowerFirst(word);
}).join(''));

/** A name a token was made from: `lastUpdateOn` → `Last Update On`, `lutUID` → `Lut UID`. */
export const wordsOf = ((token) => String(token)
    .split(/[^A-Za-z0-9]+|(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/)
    .filter(Boolean).map(upperFirst).join(' '));

/** Whether a name is written in words: it starts with a capital or a digit and runs no two words together. */
export const isWords = ((name) => /^[A-Z0-9]/.test(String(name)) && !/[a-z][A-Z]/.test(String(name)));
