/**
 * Migration 0004: give every stored definition its final full stop, as `normaliseTerm` now does on
 * each save (`definitionText`), trimming the whitespace at its ends as a save does. Only a language
 * whose definition the rule changes is rewritten; a
 * definition it leaves alone (one already ended, or ending in a comma, colon or dash, or in a script
 * with its own endings) stays as it is, so run again it changes nothing.
 *
 * Compatible: the code deployed reads a definition with or without its stop.
 *
 * @module vocabulary/migrations/0004-definition-full-stops
 */

import { definitionText } from '../store/normalise.js';

/**
 * A definition with each language ended, or null where none changes.
 *
 * @param {object} definition - e.g. `{ en: '...' }`
 * @returns {object|null}
 */
const ended = ((definition) => {
    const next = Object.fromEntries(Object.entries(definition).map(([language, text]) => [language, definitionText(text)]));
    return Object.keys(next).some((language) => next[language] !== definition[language]) ? next : null;
});

export default {
    id: '0004-definition-full-stops',
    title: 'Give every definition its final full stop',
    compatible: true,
    async up({ work }) {
        const terms = await work.find('term', { definition: { $type: 'object' } });
        const changed = [];
        for (const term of terms) {
            const definition = ended(term.definition);
            if (!definition) continue;
            await work.change('term', term._id, (doc) => ({ ...doc, definition }));
            changed.push(term._id);
        }
        return { definitionsEnded: changed.length, terms: changed };
    },
};
