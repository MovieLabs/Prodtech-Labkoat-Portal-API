/**
 * Terms as model.json carries them. A term is the vocabulary's, read from it each time a Version's
 * model.json is assembled, or one the Version holds as a record: a local term (`local:…`), complete
 * as it is, which the vocabulary may take in later, or a copy of a vocabulary term made when the
 * Version was frozen. An edge is the Edge Editor's, or a local edge, the same way.
 *
 * @module model/terms
 */

import { readFileSync } from 'node:fs';

import { DEFAULT_LANGUAGE, localised, prefLabel } from '../vocabulary/store/read.js';

const FORMAT = JSON.parse(readFileSync(new URL('./format.schema.json', import.meta.url), 'utf8'));

/** A term id, as model.json's format defines one. */
export const TERM_ID = new RegExp(FORMAT.$defs.termId.pattern);

const LOCAL = 'local:';

/** The id a Version gives a local term, from a token. */
export const localId = ((token) => `${LOCAL}${token}`);

/** Whether a term or an edge is local: the Version holds it, and the vocabulary or the Edge Editor does not. */
export const isLocal = ((id) => id.startsWith(LOCAL));

/** Whether a status, as the vocabulary or the Edge Editor names it, is one a release may carry. */
export const isSettled = ((status) => status === 'published' || status === 'deprecated');

/**
 * `{label, definition, status}` for a vocabulary term: its preferred label is the model name, and its
 * status is the vocabulary's, as the vocabulary's status set names it.
 *
 * @param {object} term - A vocabulary term
 * @returns {{label: string, definition: string, status: string}}
 */
export const termEntry = ((term) => ({
    label: prefLabel(term),
    definition: localised(term.definition),
    status: term.status,
}));

/**
 * A vocabulary term standing in for a model.json term entry, for reading a model.json without the
 * vocabulary: `termEntry` gives the entry back.
 *
 * @param {string} id
 * @param {{label: string, definition: string, status?: string}} entry
 * @returns {object}
 */
export const vocabTermOf = ((id, entry) => ({
    _id: id,
    label: [{ value: entry.label, language: DEFAULT_LANGUAGE, labelType: 'pref' }],
    definition: { [DEFAULT_LANGUAGE]: entry.definition },
    status: entry.status,
}));
