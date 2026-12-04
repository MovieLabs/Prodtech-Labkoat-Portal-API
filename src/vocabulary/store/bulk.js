/**
 * One change applied to many terms: add or remove a tag, set a status, or take terms out of a
 * Dictionary. Every write shares one history batch.
 *
 * A dry run answers what the change would do, so the editor can show the count before applying it.
 *
 * @module vocabulary/store/bulk
 */

import { ValidationError, basedOn, stamped } from '../../concurrency.js';
import {
    dictionaryMap, membershipOf, tagPairsOf, withDictionaryInvariants, withoutDictionary,
} from '../dictionaries.js';

import { VOCAB_TERMS, vocabCollection } from './collections.js';
import { inBatch, recordHistory } from './history.js';
import { shownByDictionary } from './membership.js';
import { listFacets } from './read.js';
import { allowedFacetValues } from './validate.js';

export const BULK_OPS = ['addTag', 'removeTag', 'setStatus', 'removeFromDictionary'];

/**
 * @typedef {object} BulkRequest
 * @property {string[]} ids - The terms
 * @property {'addTag'|'removeTag'|'setStatus'|'removeFromDictionary'} op
 * @property {string} [dictionary] - For the tag ops and removeFromDictionary
 * @property {string} [tag] - For the tag ops
 * @property {string} [status] - For setStatus
 * @property {boolean} [confirmPublished] - Required to move published terms to another status
 * @property {boolean} [dryRun] - Report without writing
 */

/**
 * @typedef {object} BulkOutcome
 * @property {number} count - Terms asked about that exist
 * @property {number} changed - Terms the change alters
 * @property {string[]} alsoElsewhere - Changed terms that are also in another Dictionary
 * @property {string[]} published - For setStatus: changed terms now published, which it moves out
 * @property {string[]} skipped - For removeFromDictionary: terms a view of the Dictionary still shows
 * @property {string[]} missing - Ids with no term
 * @property {string[]} [conflicts] - When applied: terms changed by someone else meanwhile, left alone
 * @property {boolean} applied
 */

/**
 * Check a request against the Dictionary list and the controlled sets.
 *
 * @param {BulkRequest} request
 * @param {Map<string, object>} dictionaries
 * @param {Map<string, Set<string>>} allowed
 * @returns {string[]} Errors
 */
function requestErrors({ ids, op, dictionary, tag, status }, dictionaries, allowed) {
    const errors = [];
    if (!Array.isArray(ids) || !ids.length || ids.some((id) => typeof id !== 'string')) {
        errors.push('ids must be a list of term ids');
    }
    if (!BULK_OPS.includes(op)) errors.push(`op must be one of ${BULK_OPS.join(', ')}`);
    if (['addTag', 'removeTag', 'removeFromDictionary'].includes(op) && !dictionaries.has(dictionary)) {
        errors.push(`"${dictionary}" is not a Dictionary`);
    }
    if (op === 'addTag' && dictionaries.has(dictionary) && !dictionaries.get(dictionary).tags.has(tag)) {
        errors.push(`"${tag}" is not one of the ${dictionary} Dictionary's tags`);
    }
    if (op === 'removeTag' && !tag) errors.push('removeTag needs a tag');
    if (op === 'setStatus') {
        if (status === 'deprecated') {
            errors.push('Deprecating is done term by term, each pointing at what replaces it');
        } else if (!allowed.get('status')?.has(status)) {
            errors.push(`"${status}" is not a status`);
        }
    }
    return errors;
}

/**
 * The term as the op would leave it.
 *
 * @param {object} term
 * @param {BulkRequest} request
 * @returns {object}
 */
function applied(term, { op, dictionary, tag, status }) {
    switch (op) {
        case 'addTag':
            return { ...term, tag: [...(term.tag ?? []), { dictionary, tag }] };
        case 'removeTag':
            return {
                ...term,
                tag: (term.tag ?? []).filter((entry) => {
                    const [pair] = tagPairsOf({ tag: [entry] });
                    return !(pair?.dictionary === dictionary && pair?.tag === tag);
                }),
            };
        case 'setStatus':
            return { ...term, status };
        case 'removeFromDictionary':
            return withoutDictionary(term, dictionary);
        default:
            return term;
    }
}

/**
 * Apply one change to many terms, or report what it would do.
 *
 * @param {BulkRequest} request
 * @param {string} [actor]
 * @returns {Promise<BulkOutcome>}
 * @throws {ValidationError}
 */
export async function bulkUpdate(request, actor) {
    const allowed = await allowedFacetValues();
    const dictionaries = dictionaryMap(await listFacets());
    const errors = requestErrors(request, dictionaries, allowed);
    if (errors.length) throw new ValidationError(errors);

    const { ids, op, dictionary } = request;
    const terms = await vocabCollection(VOCAB_TERMS).find({ _id: { $in: ids } }).toArray();
    const found = new Set(terms.map((term) => term._id));
    const knownTags = allowed.get('tag') ?? new Set();

    const stillShown = op === 'removeFromDictionary'
        ? ((await shownByDictionary()).get(dictionary) ?? new Set())
        : new Set();

    const changes = terms
        .filter((term) => !stillShown.has(term._id))
        .map((term) => ({ was: term, next: withDictionaryInvariants(applied(term, request), dictionaries, knownTags) }))
        .filter(({ was, next }) => JSON.stringify([was.tag ?? [], was.status, membershipOf(was)])
            !== JSON.stringify([next.tag ?? [], next.status, membershipOf(next)]));

    const outcome = {
        count: terms.length,
        changed: changes.length,
        // A status belongs to the term in every Dictionary, so for it any second Dictionary counts.
        alsoElsewhere: changes
            .filter(({ was }) => (op === 'setStatus'
                ? membershipOf(was).length > 1
                : membershipOf(was).some((key) => key !== dictionary)))
            .map(({ was }) => was._id),
        published: op === 'setStatus' && request.status !== 'published'
            ? changes.filter(({ was }) => was.status === 'published').map(({ was }) => was._id)
            : [],
        skipped: terms.filter((term) => stillShown.has(term._id)).map((term) => term._id),
        missing: ids.filter((id) => !found.has(id)),
        applied: false,
    };

    if (request.dryRun) return outcome;
    if (outcome.published.length && !request.confirmPublished) {
        throw new ValidationError([
            `${outcome.published.length} of these terms are published, and this would take them out `
            + 'of every view that publishes only published terms. Confirm to go ahead.',
        ]);
    }

    // Each write is conditional on the term being as read, so one changed meanwhile is left alone
    // and reported rather than overwritten.
    const conflicts = [];
    await inBatch(async () => {
        for (const { was, next } of changes) {
            const stored = stamped(next, actor);
            const written = await vocabCollection(VOCAB_TERMS).replaceOne(basedOn(was._id, was.modified), stored);
            if (written.matchedCount) {
                await recordHistory(VOCAB_TERMS, was, stored, actor);
            } else {
                conflicts.push(was._id);
            }
        }
    });
    return { ...outcome, changed: changes.length - conflicts.length, conflicts, applied: true };
}
