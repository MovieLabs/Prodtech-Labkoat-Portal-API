/**
 * Replace one term with another everywhere, then delete it or keep it deprecated.
 *
 * Every row placing the dropped term — in a term's default arrangement, in its forks, in a view —
 * is pointed at the kept term, keeping its mid and its parent, so whatever was arranged under it
 * stays where it is. Links that pointed at the dropped term point at the kept term. The dropped
 * term's names can be copied onto the kept term as alternate labels, and the kept term joins the
 * dropped term's Dictionaries. Then the dropped term is deleted, or kept, deprecated, with
 * `replacedBy`.
 *
 * Refused where the dropped term carries an arrangement of its own (combining two arrangements is a
 * decision, not a substitution) or where the kept term places the dropped one (it would contain
 * itself). A dry run says what would move. It is one unit of work, so it lands whole or not at all.
 *
 * @module vocabulary/store/replaceWith
 */

import { ValidationError } from '../../concurrency.js';
import { resolveView } from '../resolve.js';

import { VOCAB_TERMS, vocabCollection } from './collections.js';
import { listViews, prefLabel, termUsage } from './read.js';
import { vocabularyWrite } from './vocabularyWrite.js';
import { removeTerm } from './write.js';

export const REMOVE_MODES = ['delete', 'deprecate'];

/**
 * A member list with the dropped term's rows pointed at the kept term.
 *
 * `arrangement` names one of the dropped term's arrangements, which do not exist, so it goes.
 *
 * @param {Array<object>} members
 * @param {string} fromId
 * @param {string} intoId
 * @returns {Array<object>}
 */
const repointed = ((members, fromId, intoId) => (members ?? []).map((row) => {
    if (row.term !== fromId) return row;
    const { arrangement: _gone, ...kept } = row;
    return { ...kept, term: intoId };
}));

/**
 * Whether a member list holds both terms, so the kept term would sit there twice.
 *
 * @param {Array<object>} members
 * @param {string} fromId
 * @param {string} intoId
 * @returns {boolean}
 */
const holdsBoth = ((members, fromId, intoId) => (members ?? []).some((row) => row.term === fromId)
    && (members ?? []).some((row) => row.term === intoId));

/**
 * The views that show a term, by id.
 *
 * @param {string} termId
 * @returns {Promise<string[]>}
 */
async function viewsShowing(termId) {
    const found = [];
    for (const view of await listViews()) {
        const resolution = await resolveView({ viewId: view._id });
        if (resolution.terms.has(termId)) found.push(view._id);
    }
    return found;
}

/**
 * @typedef {object} ReplaceOutcome
 * @property {number} placements - Rows that move to the kept term
 * @property {Array<{id: string, label: string, kind: 'term'|'view'}>} containers - Where they sit
 * @property {string[]} views - The views showing the dropped term
 * @property {string[]} doubled - Containers where the kept term would then sit twice
 * @property {number} links - Terms whose links move to the kept term
 * @property {string[]} linkedBy - Those terms
 * @property {string[]} labels - Names copied onto the kept term
 * @property {'delete'|'deprecate'} remove
 * @property {boolean} applied
 */

/**
 * Replace `fromId` with `intoId` everywhere.
 *
 * @param {string} fromId - The term that goes
 * @param {string} intoId - The term that stays
 * @param {string} [actor]
 * @param {object} [options]
 * @param {boolean} [options.copyLabels=true]
 * @param {'delete'|'deprecate'} [options.remove='delete']
 * @param {boolean} [options.dryRun=false]
 * @returns {Promise<ReplaceOutcome>}
 * @throws {ValidationError|ConflictError}
 */
export async function replaceWith(fromId, intoId, actor, { copyLabels = true, remove = 'delete', dryRun = false } = {}) {
    if (!REMOVE_MODES.includes(remove)) throw new ValidationError([`remove must be one of ${REMOVE_MODES.join(', ')}`]);
    if (!intoId || fromId === intoId) throw new ValidationError(['Choose a different term to replace it with']);
    const work = vocabularyWrite(actor);
    const from = await work.read('term', fromId);
    const into = await work.read('term', intoId);
    if (!from || !into) throw new ValidationError([`No such term: ${!from ? fromId : intoId}`]);
    if ((from.member ?? []).length || (from.fork ?? []).length) {
        throw new ValidationError([
            `${prefLabel(from)} carries an arrangement of its own. Move or remove what it arranges `
            + 'first: combining two arrangements is not something a replacement can decide.',
        ]);
    }

    const usage = await termUsage(fromId);
    if (usage.collections.some((doc) => doc._id === intoId)) {
        throw new ValidationError([`${prefLabel(into)} places ${prefLabel(from)}, so it would contain itself.`]);
    }

    const listsOf = ((doc) => [doc.member, ...(doc.fork ?? []).map((fork) => fork.member)]);
    const containers = [
        ...usage.collections.map((doc) => ({ doc, kind: 'term' })),
        ...usage.views.map((doc) => ({ doc, kind: 'view' })),
    ];
    const linkers = await vocabCollection(VOCAB_TERMS)
        .find({ 'link.term': fromId, '_id': { $ne: fromId } }, { projection: { _id: 1 } })
        .toArray();
    const held = new Set((into.label ?? []).map((label) => label.value.toLowerCase()));
    const copied = copyLabels
        ? (from.label ?? []).filter((label) => label.labelType !== 'omcToken' && !held.has(label.value.toLowerCase()))
        : [];

    const outcome = {
        placements: containers.reduce((sum, { doc }) => sum + listsOf(doc)
            .reduce((n, list) => n + (list ?? []).filter((row) => row.term === fromId).length, 0), 0),
        containers: containers.map(({ doc, kind }) => ({
            id: doc._id,
            kind,
            label: kind === 'view'
                ? (doc.label ?? []).find((label) => label.labelType === 'pref')?.value ?? doc._id
                : prefLabel(doc),
        })),
        views: await viewsShowing(fromId),
        doubled: containers.filter(({ doc }) => listsOf(doc).some((list) => holdsBoth(list, fromId, intoId)))
            .map(({ doc }) => doc._id),
        links: linkers.length,
        linkedBy: linkers.map((one) => one._id),
        labels: copied.map((label) => label.value),
        remove,
        applied: false,
    };
    if (dryRun) return outcome;

    for (const { doc, kind } of containers) {
        await work.change(kind, doc._id, (was) => ({
            ...was,
            member: repointed(was.member, fromId, intoId),
            ...(Array.isArray(was.fork)
                ? { fork: was.fork.map((fork) => ({ ...fork, member: repointed(fork.member, fromId, intoId) })) }
                : {}),
        }));
    }

    for (const { _id: id } of linkers) {
        await work.change('term', id, (was) => {
            const seen = new Set();
            const link = (was.link ?? [])
                .map((one) => (one.term === fromId ? { ...one, term: intoId } : one))
                .filter((one) => {
                    const key = `${one.linkType} ${one.term}`;
                    if (one.term === id || seen.has(key)) return false;
                    seen.add(key);
                    return true;
                });
            return { ...was, link };
        });
    }

    await work.change('term', intoId, (kept) => {
        const membership = [...new Set([...(kept.dictionary ?? []), ...(from.dictionary ?? [])])];
        return {
            ...kept,
            label: [...(kept.label ?? []), ...copied.map((label) => ({
                value: label.value, language: label.language ?? 'en', labelType: 'alternate',
            }))],
            ...(membership.length ? { dictionary: membership } : {}),
            // A link the dropped term made to the kept one means nothing once it is gone.
            link: (kept.link ?? []).filter((one) => one.term !== fromId),
        };
    });

    if (remove === 'delete') {
        await removeTerm(work, fromId, true);
    } else {
        await work.change('term', fromId, (was) => ({
            ...was,
            status: 'deprecated',
            link: [...(was.link ?? []).filter((one) => one.term !== intoId), { linkType: 'replacedBy', term: intoId }],
        }));
    }

    await work.commit();
    return { ...outcome, applied: true };
}
