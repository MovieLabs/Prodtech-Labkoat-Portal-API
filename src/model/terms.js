/**
 * A vocabulary term as model.json carries it.
 *
 * @module model/terms
 */

import { prefLabel } from '../vocabulary/store/read.js';

const STATUS = { published: 'published', deprecated: 'deprecated' };

/**
 * `{label, definition, status}` for a vocabulary term: its preferred label is the model name. A
 * status other than Published or Deprecated is Draft.
 *
 * @param {object} term - A vocabulary term
 * @returns {{label: string, definition: string, status: string}}
 */
export const termEntry = ((term) => ({
    label: prefLabel(term),
    definition: term.definition?.en ?? '',
    status: STATUS[term.status] ?? 'draft',
}));
