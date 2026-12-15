/**
 * The slice the model's checks start from (`slice.model.json`): a model.json of a few v3.0 classes
 * with their rows, vocabularies, datatypes, edges and verbs. Each call gives a fresh copy, so a
 * check can change its own without reaching another's.
 */

import { readFileSync } from 'node:fs';

const text = readFileSync(new URL('./slice.model.json', import.meta.url), 'utf8');

/** A fresh copy of the slice. */
export const slice = (() => JSON.parse(text));

/** A fresh copy of the slice, changed by `change`. */
export const changed = ((change) => {
    const copy = slice();
    change(copy);
    return copy;
});

/** Every class row naming a property, in a model.json. */
export const rowsNaming = ((m, propertyId) => Object.values(m.classes).flatMap((c) => c.properties.filter((row) => row.property === propertyId)));
