/**
 * A vocabulary term as model.json carries it.
 *
 * @module model/terms
 */

import { prefLabel, tokenFromName } from '../vocabulary/store/read.js';

const STATUS = { published: 'published', deprecated: 'deprecated' };

/**
 * The term's authored token, or one derived from its preferred label.
 *
 * @param {object} term - A vocabulary term
 * @returns {string|null}
 */
export const tokenOf = ((term) => (term
    ? ((term.label ?? []).find((entry) => entry.labelType === 'omcToken')?.value ?? tokenFromName(prefLabel(term)))
    : null));

/**
 * `{label, definition, omcToken, status}` for a vocabulary term. A status other than Published or
 * Deprecated is Draft.
 *
 * @param {object} term - A vocabulary term
 * @returns {{label: string, definition: string, omcToken: string|null, status: string}}
 */
export const termEntry = ((term) => ({
    label: prefLabel(term),
    definition: term.definition?.en ?? '',
    omcToken: tokenOf(term),
    status: STATUS[term.status] ?? 'draft',
}));
