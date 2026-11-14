/**
 * The Controlled Vocabularies a Vocabulary Editor view holds, for a Version that imports them: each
 * term the view places that carries an arrangement is one, and the terms its arrangement reaches are
 * its values, in the view's order, each with the nearest term between it and the vocabulary as its
 * broader value (none for a term directly under it, whatever the view places above the vocabulary).
 * Every status the vocabulary's status set names is read, so the release cut, not the view, says
 * which are not settled.
 *
 * @module model/store/viewVocabularies
 */

import { resolveView, schemeHeads } from '../../vocabulary/resolve.js';
import { listFacets } from '../../vocabulary/store/read.js';

/**
 * The vocabularies a resolved view holds. Pure.
 *
 * @param {object} resolution - From `resolveView`
 * @returns {Object<string, Array<{term: string, broader: string|null}>>} Values by vocabulary id
 */
export function vocabulariesIn(resolution) {
    const vocabularies = new Map([...schemeHeads(resolution).keys()].map((id) => [id, []]));
    resolution.placements.forEach((placement) => {
        placement.path.forEach((entry, at) => {
            const values = entry.scheme ? vocabularies.get(entry.id) : null;
            if (!values || values.some((one) => one.term === placement.termId)) return;
            const between = placement.path.slice(at + 1).filter((one) => !one.scheme);
            values.push({ term: placement.termId, broader: between.length ? between[between.length - 1].id : null });
        });
    });
    return Object.fromEntries(vocabularies);
}

/**
 * @param {string} viewId
 * @returns {Promise<Object<string, Array<{term: string, broader: string|null}>>>} Values by vocabulary id
 * @throws {Error} When the view cannot be read
 */
export async function viewVocabularies(viewId) {
    const statuses = (await listFacets()).find((one) => one.key === 'status')?.values.map((one) => one.status) ?? null;
    return vocabulariesIn(await resolveView({ viewId, status: statuses }));
}
