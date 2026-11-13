/**
 * A vocabulary term as model.json carries it.
 *
 * @module model/terms
 */

import { prefLabel } from '../vocabulary/store/read.js';

/**
 * `{label, definition, status}` for a vocabulary term: its preferred label is the model name, and its
 * status is the vocabulary's, as the vocabulary's status set names it.
 *
 * @param {object} term - A vocabulary term
 * @returns {{label: string, definition: string, status: string}}
 */
export const termEntry = ((term) => ({
    label: prefLabel(term),
    definition: term.definition?.en ?? '',
    status: term.status,
}));
