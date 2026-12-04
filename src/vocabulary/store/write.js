/**
 * Creating, changing and removing terms, arrangements, views and facets.
 *
 * Each function here decides what an edit means and makes it through one unit of work
 * (`vocabularyWrite.js`), which owns the rules every write shares: validation, the Dictionary
 * invariants, stamps, stale-write refusal, one transaction, history and the membership sync. So none
 * of those appears below.
 *
 * **Ids are minted here, atomically.** `mintTermIds` reserves a block with `$inc`, so a batch is one
 * round trip and no two callers can collide.
 *
 * **A term owns its labels.** A label is a field of the term, so there is no edge to dangle and no
 * second write to get wrong.
 *
 * @module vocabulary/store/write
 */

import { ConflictError, ValidationError } from '../../concurrency.js';
import { prepareDictionaryValues } from '../dictionaries.js';
import { PROFILE_KINDS, profileKindOf } from '../exportProfiles.js';
import { markedDistinct } from '../similar.js';
import { validateTableConfig } from '../tableConfig.js';
import { knownOnly, prepareTagValues } from '../tags.js';

import { VOCAB_TERMS, VOCAB_VIEWS, vocabCollection } from './collections.js';
import {
    ARRANGEMENT_NONE, arrangementContainer, mintTermIds, nextForkId, readArrangementContainer, viewId as viewId_,
} from './ids.js';
import { normaliseFacet, normaliseTerm, normaliseView } from './normalise.js';
import { arrangementOf, listFacets, termUsage } from './read.js';
import {
    allowedFacetValues,
    checkArrangementRemoval,
    checkTermDeletion,
    validateExportProfile,
} from './validate.js';
import { vocabularyWrite } from './vocabularyWrite.js';

export { ConflictError, ValidationError };

/** What one record is as stored once `commit` has answered: as written, or as it already was. */
const storedAs = (async (work, outcome, kind, id) => outcome.written.find((doc) => doc._id === id)
    ?? work.read(kind, id));

// ---------------------------------------------------------------------------
// Terms
// ---------------------------------------------------------------------------

/**
 * Create terms.
 *
 * Takes an array and mints the whole block in one reservation, because that is what makes a
 * spreadsheet import a single pass instead of one write per row waiting on the last.
 *
 * @param {Array<object>} terms - Without `_id`; one is minted for each
 * @param {string} [actor]
 * @returns {Promise<{terms: Array<object>, warnings: string[]}>}
 * @throws {ValidationError}
 */
export async function createTerms(terms, actor) {
    if (!terms.length) return { terms: [], warnings: [] };

    const ids = await mintTermIds(terms.length);
    const work = vocabularyWrite(actor);
    const prepared = terms.map((term, index) => work.create('term', normaliseTerm({
        status: 'proposed', // A new term is a proposal until somebody says otherwise
        label: [],
        note: [],
        example: [],
        definition: {},
        ...term,
        _id: ids[index],
    }), { as: `Row ${index + 1}` }));

    // A label that already names a different term. Not refused, since two things can legitimately
    // share a name, but the caller is told, because usually it means a duplicate.
    const warnings = await duplicateLabelWarnings(prepared);
    const { written } = await work.commit();
    return { terms: written, warnings };
}

/**
 * Labels in these terms that already name something else.
 *
 * The message says "duplicate term" in those words, says the write went through, and leaves the
 * judgement to the reader: `Costume` the garment and `Costume` the department are both wanted.
 *
 * @param {Array<object>} terms
 * @returns {Promise<string[]>}
 */
async function duplicateLabelWarnings(terms) {
    const values = terms.flatMap((term) => (term.label ?? []).map((label) => label.value));
    if (!values.length) return [];

    const existing = await vocabCollection(VOCAB_TERMS)
        .find({ 'label.value': { $in: values } })
        .toArray();

    const ours = new Set(terms.map((term) => term._id));
    // A pair recorded as distinct has been judged already.
    return existing
        .filter((term) => !ours.has(term._id) && !terms.some((one) => markedDistinct(one, term)))
        .flatMap((term) => (term.label ?? [])
            .filter((label) => values.includes(label.value))
            .map((label) => `Duplicate term: "${label.value}" is already the name of ${term._id}. `
                + 'Saved anyway, since two terms may share a name deliberately — delete this one if '
                + 'that was not what you meant.'));
}

/**
 * Replace a term.
 *
 * A full replace rather than a patch: the editor holds the whole term and sends it back entire, and
 * it is the only way to *remove* a label or a note.
 *
 * @param {string} id
 * @param {object} term
 * @param {string} [actor]
 * @param {string} [expected] - The `modified` the editor read. Given, the write is refused if
 *   somebody else has changed the term since
 * @returns {Promise<{term: object, warnings: string[]}>}
 * @throws {ValidationError|ConflictError}
 */
export async function replaceTerm(id, term, actor, expected) {
    // **An empty default arrangement is not an arrangement.** The palette leaves out a term carrying
    // `member: []`, and `unarrangeSubtree` refuses it, so it is dropped: taking the last row out of
    // the default arrangement is the same act as reverting it. An empty fork is kept, since
    // `createFork` makes one to be filled; only an empty `fork` list is dropped.
    const tidied = normaliseTerm({ ...term, _id: id });
    if (Array.isArray(tidied.member) && !tidied.member.length) delete tidied.member;
    if (Array.isArray(tidied.fork) && !tidied.fork.length) delete tidied.fork;

    const work = vocabularyWrite(actor);
    await work.expect('term', id, expected);
    await work.change('term', id, (existing) => {
        // `migrated` marks a document a migration may replace; once a person has changed it, it is
        // theirs. Membership is only added here, since the editor's copy may predate a membership
        // the views have since written; leaving a Dictionary is `bulk.js`'s job.
        const { migrated: _migrated, ...keep } = existing;
        const membership = [...new Set([...(existing.dictionary ?? []), ...(tidied.dictionary ?? [])])];
        return { ...keep, ...tidied, ...(membership.length ? { dictionary: membership } : {}) };
    });

    const warnings = await duplicateLabelWarnings([tidied]);
    const outcome = await work.commit();
    return { term: await storedAs(work, outcome, 'term', id), warnings };
}

/**
 * Delete a term, and remove every placement of it and every link to it.
 *
 * The placements go too, rather than being left to dangle: a member naming a term that no longer
 * exists renders as a hole in every view that reaches it.
 *
 * @param {string} id
 * @param {boolean} [force=false] - Proceed although the term is in use
 * @param {string} [actor]
 * @returns {Promise<{deleted: boolean, warnings: string[], removedFrom: string[]}>}
 * @throws {ValidationError} When the term is in use and `force` is not set
 */
export async function deleteTerm(id, force = false, actor) {
    const work = vocabularyWrite(actor);
    const outcome = await removeTerm(work, id, force);
    await work.commit();
    return outcome;
}

/**
 * Remove a term within a unit of work: its rows from every container, wherever in it they sit, its
 * links from every term, and then the term.
 *
 * @param {object} work - A unit of work from `vocabularyWrite`
 * @param {string} id
 * @param {boolean} force
 * @returns {Promise<{deleted: boolean, warnings: string[], removedFrom: string[]}>}
 * @throws {ValidationError} When the term is in use and `force` is not set
 */
export async function removeTerm(work, id, force) {
    const usage = await termUsage(id);
    const check = checkTermDeletion(usage);
    if (check.warnings.length && !force) {
        throw new ValidationError([...check.warnings, 'Pass force=true to delete it anyway.']);
    }

    const drop = ((rows) => promoteOrphans((rows ?? []).filter((row) => row.term !== id)));
    const containers = [
        ...usage.collections.map((doc) => ['term', doc._id]),
        ...usage.views.map((doc) => ['view', doc._id]),
    ].filter(([kind, one]) => !(kind === 'term' && one === id));
    for (const [kind, one] of containers) {
        await work.change(kind, one, (doc) => ({
            ...doc,
            member: drop(doc.member),
            ...(Array.isArray(doc.fork) ? { fork: doc.fork.map((fork) => ({ ...fork, member: drop(fork.member) })) } : {}),
        }));
    }

    // A link to a term that does not exist would refuse each linking term's next save.
    for (const linker of await work.find('term', { 'link.term': id, '_id': { $ne: id } })) {
        await work.change('term', linker._id, (doc) => ({ ...doc, link: (doc.link ?? []).filter((link) => link.term !== id) }));
    }

    const deleted = await work.remove('term', id);
    return { deleted, warnings: check.warnings, removedFrom: containers.map(([, one]) => one) };
}

/**
 * Rows whose parent is not in the list, moved to the top: the parent is gone, so the chain above it
 * cannot be known from this list alone.
 *
 * @param {Array<object>} rows
 * @returns {Array<object>}
 */
function promoteOrphans(rows) {
    const mids = new Set(rows.map((row) => row.mid));
    return rows.map((row) => (row.parent && !mids.has(row.parent) ? { ...row, parent: null } : row));
}

// ---------------------------------------------------------------------------
// Arrangements
// ---------------------------------------------------------------------------

/**
 * A container, as a unit of work has it: a view's own rows, a term's default arrangement, or one of
 * its forks. **Asked rather than read off the id**, except for the fork suffix, which every
 * container id of a fork carries because a term's forks are all inside the one document.
 *
 * `withMembers` is what lets a caller edit rows without knowing which of the three it has; reaching
 * for `doc.member` silently edits the wrong list for a fork.
 *
 * @param {object} work
 * @param {string} id
 * @returns {Promise<{kind: 'term'|'view', id: string, members: Array<object>,
 *   withMembers: function(object, Array<object>): object}|null>}
 */
async function containerOf(work, id) {
    const { termId, forkId } = readArrangementContainer(id);

    if (!forkId) {
        const view = await work.read('view', id);
        if (view) {
            return {
                kind: 'view', id, members: view.member ?? [], withMembers: ((doc, next) => ({ ...doc, member: next })),
            };
        }
    }

    const term = await work.read('term', termId);
    if (!term) return null;
    if (!forkId) {
        return {
            kind: 'term', id: termId, members: term.member ?? [], withMembers: ((doc, next) => ({ ...doc, member: next })),
        };
    }

    const fork = (term.fork ?? []).find((one) => one.id === forkId);
    if (!fork) return null;
    return {
        kind: 'term',
        id: termId,
        members: fork.member ?? [],
        withMembers: ((doc, next) => ({
            ...doc,
            fork: doc.fork.map((one) => (one.id === forkId ? { ...one, member: next } : one)),
        })),
    };
}

/** Write a container's rows through the unit of work. */
const setMembers = ((work, container, next) => work.change(container.kind, container.id, (doc) => container.withMembers(doc, next)));

/**
 * A member id none of these rows is using.
 *
 * Continues from the highest ever issued rather than filling gaps, because a placement key is
 * `containerId/mid` and reusing a mid would point an old `arrange.hide` entry at a different row.
 *
 * @param {Array<{mid: string}>} members
 * @returns {string}
 */
function nextMid(members) {
    const highest = members.reduce((top, member) => {
        const number = Number(String(member.mid ?? '').replace(/^m/, ''));
        return Number.isFinite(number) && number > top ? number : top;
    }, 0);
    return `m${highest + 1}`;
}

/**
 * New mids for the incoming rows that collide with one already in the container.
 *
 * Every mid either side holds is counted as used, so a reminted row cannot land on the mid an
 * incoming row keeps.
 *
 * @param {Array<object>} existing - The rows already in the container
 * @param {Array<object>} incoming - The rows arriving
 * @returns {Map<string, string>} Old mid → new mid
 */
function remint(existing, incoming) {
    const used = [...existing, ...incoming].map((row) => ({ mid: row.mid }));
    const rename = new Map();
    incoming.forEach((row) => {
        if (!existing.some((one) => one.mid === row.mid)) return;
        const fresh = nextMid(used);
        rename.set(row.mid, fresh);
        used.push({ mid: fresh });
    });
    return rename;
}

/**
 * Every row below one, at any depth.
 *
 * @param {Array<object>} members
 * @param {string} mid
 * @returns {Set<string>}
 */
function descendantsOf(members, mid) {
    const found = new Set();
    let frontier = [mid];
    while (frontier.length) {
        const next = [];
        members.forEach((member) => {
            if (frontier.includes(member.parent) && !found.has(member.mid)) {
                found.add(member.mid);
                next.push(member.mid);
            }
        });
        frontier = next;
    }
    return found;
}

/**
 * Splice rows in as the last children of a parent.
 *
 * **Array order is sibling order**, so the rows go after the parent's whole subtree rather than
 * straight after the parent, or they would be drawn above their new siblings' descendants.
 *
 * @param {Array<object>} members - Without the rows being placed
 * @param {Array<object>} rows - In order, the first being the top of the branch
 * @param {string|null} parentMid - Null for the top level, which is the end of the list
 * @returns {Array<object>}
 */
function insertUnder(members, rows, parentMid) {
    if (!parentMid) return [...members, ...rows];

    const below = descendantsOf(members, parentMid);
    let after = members.findIndex((member) => member.mid === parentMid);
    if (after < 0) return [...members, ...rows];
    members.forEach((member, index) => {
        if (below.has(member.mid) && index > after) after = index;
    });
    return [...members.slice(0, after + 1), ...rows, ...members.slice(after + 1)];
}

/**
 * Make a term's subtree its own arrangement, so it can be reused.
 *
 * The term's row **stays exactly where it is**: only its children move, from the container onto the
 * term. The resolver walks a term's own arrangement wherever the term appears, so the published
 * output does not move. Mids are kept, and every `view.arrange` entry naming a moved row is
 * repointed at the term, or a hidden heading would quietly come back.
 *
 * A term that is arranged already gets a **fork**, and this placement is repointed at it. The fork
 * has to be named, since the name is the only thing telling one arrangement of a term from another.
 *
 * @param {string} containerId - The term or view holding the subtree
 * @param {string} mid - The member row of the term to arrange
 * @param {string} [actor]
 * @param {object} [options]
 * @param {string} [options.name] - Names the arrangement; required where the term already carries one
 * @returns {Promise<{term: object, source: object, moved: number, repointed: number,
 *   fork: object|null}>}
 * @throws {ValidationError}
 */
export async function arrangeSubtree(containerId, mid, actor, { name = null } = {}) {
    const work = vocabularyWrite(actor);
    const container = await containerOf(work, containerId);
    if (!container) throw new ValidationError([`No such container: ${containerId}`]);

    const { members } = container;
    const row = members.find((member) => member.mid === mid);
    if (!row) throw new ValidationError([`No member "${mid}" in ${containerId}`]);
    if (!row.term) throw new ValidationError([`Member "${mid}" names no term`]);

    const term = await work.read('term', row.term);
    if (!term) throw new ValidationError([`No such term: ${row.term}`]);

    const forking = Boolean(term.member?.length);
    const wanted = name === null ? null : String(name).trim();
    if (forking && !wanted) {
        throw new ValidationError([`"${row.term}" carries an arrangement already, so this is a second one — name it`]);
    }
    if (wanted && (term.arrangementName === wanted || (term.fork ?? []).some((fork) => fork.name === wanted))) {
        throw new ValidationError([`"${row.term}" already has an arrangement called "${wanted}"`]);
    }

    const moved = descendantsOf(members, mid);
    if (!moved.size) throw new ValidationError(['A term with nothing under it has no arrangement to make']);

    // Those directly under the term lose their parent, being the top of its arrangement now; the
    // rest keep theirs, which point inside the set.
    const taken = members
        .filter((member) => moved.has(member.mid))
        .map((member) => {
            if (member.parent !== mid) return { ...member };
            const { parent: _wasTheTerm, ...top } = member;
            return top;
        });

    const fork = forking ? { id: nextForkId(term.fork ?? []), name: wanted, member: taken } : null;
    await work.change('term', term._id, (doc) => (fork
        ? { ...doc, fork: [...(doc.fork ?? []), fork] }
        : { ...doc, member: taken, ...(wanted ? { arrangementName: wanted } : {}) }));

    // A fork is reached only by naming it, so the row is pointed at the one just made.
    const remaining = members
        .filter((member) => !moved.has(member.mid))
        .map((member) => {
            if (member.mid !== mid) return member;
            const { arrangement: _replaced, ...rest } = member;
            return fork ? { ...rest, arrangement: fork.id } : rest;
        });
    await setMembers(work, container, remaining);

    const repointed = await repointArrange(work, containerId, arrangementContainer(term._id, fork?.id ?? null), moved);
    const outcome = await work.commit();
    return {
        term: await storedAs(work, outcome, 'term', term._id),
        source: await storedAs(work, outcome, container.kind, container.id),
        moved: taken.length,
        repointed,
        fork,
    };
}

/**
 * Give a term's arrangement back to one container, and stop sharing it.
 *
 * The inverse of `arrangeSubtree`. The rows come back as local structure under the term's row in
 * this container, so **every other placement of the term loses them**. A mid that already names a
 * row here is reminted, with the rows pointing at it.
 *
 * @param {string} containerId - The term or view to give the rows back to
 * @param {string} mid - The member row of the arranged term
 * @param {string} [actor]
 * @param {boolean} [force=false] - Proceed although other placements will lose the arrangement
 * @returns {Promise<{term: object, source: object, moved: number, repointed: number,
 *   warnings: string[]}>}
 * @throws {ValidationError}
 */
export async function unarrangeSubtree(containerId, mid, actor, force = false) {
    const work = vocabularyWrite(actor);
    const container = await containerOf(work, containerId);
    if (!container) throw new ValidationError([`No such container: ${containerId}`]);

    const { members } = container;
    const at = members.findIndex((member) => member.mid === mid);
    if (at < 0) throw new ValidationError([`No member "${mid}" in ${containerId}`]);

    const row = members[at];
    const term = row.term ? await work.read('term', row.term) : null;
    if (!term) throw new ValidationError([`Member "${mid}" names no term that exists`]);
    if (!term.member?.length) throw new ValidationError([`"${row.term}" carries no arrangement`]);

    const check = checkArrangementRemoval(await termUsage(term._id), containerId);
    if (check.warnings.length && !force) {
        throw new ValidationError([...check.warnings, 'Pass force=true to revert it anyway.']);
    }

    const rename = remint(members, term.member);
    // A row at the top of the arrangement hangs off the term's own row here; the rest keep the
    // parent they had, under its new mid where it was reminted.
    const taken = term.member.map((member) => ({
        ...member,
        mid: rename.get(member.mid) ?? member.mid,
        parent: member.parent ? (rename.get(member.parent) ?? member.parent) : mid,
    }));

    // Straight after the term's row, so the subtree stays beside what it belongs to.
    const remaining = [...members];
    remaining.splice(at + 1, 0, ...taken);
    await setMembers(work, container, remaining);
    await work.change('term', term._id, (doc) => {
        const { member: _wasArranged, ...plain } = doc;
        return plain;
    });

    const repointed = await repointArrange(work, term._id, containerId, new Set(term.member.map((one) => one.mid)), rename);
    const outcome = await work.commit();
    return {
        term: await storedAs(work, outcome, 'term', term._id),
        source: await storedAs(work, outcome, container.kind, container.id),
        moved: taken.length,
        repointed,
        warnings: check.warnings,
    };
}

/**
 * Move a placement, and everything arranged beneath it, to another parent.
 *
 * One operation rather than a detach and a drop, so the rows never exist in neither place and a
 * subtree is no harder than a leaf. Within one container only the top row's parent changes. Across
 * containers a colliding mid is reminted with the rows pointing at it, and every `view.arrange`
 * entry naming a moved row is repointed, or a hidden heading quietly comes back.
 *
 * @param {object} params
 * @param {string} params.fromId - The container the rows are in
 * @param {string} params.mid - The row at the top of what moves
 * @param {string} params.toId - The container they are going to
 * @param {string|null} [params.toParent] - The row they become children of, or null for the top
 * @param {string} [actor]
 * @returns {Promise<{moved: number, repointed: number, mid: string}>}
 * @throws {ValidationError}
 */
export async function movePlacement({ fromId, mid, toId, toParent = null }, actor) {
    const work = vocabularyWrite(actor);
    const from = await containerOf(work, fromId);
    if (!from) throw new ValidationError([`No such container: ${fromId}`]);

    const source = from.members;
    const row = source.find((member) => member.mid === mid);
    if (!row) throw new ValidationError([`No member "${mid}" in ${fromId}`]);

    const moving = new Set([mid, ...descendantsOf(source, mid)]);

    if (fromId === toId) {
        if (toParent && moving.has(toParent)) throw new ValidationError(['That would move it inside itself']);
        if ((row.parent ?? null) === toParent) return { moved: 0, repointed: 0, mid };
        // **The rows still move in the array**, to the end of the new parent's children, so sibling
        // order agrees with the graph, which draws the branch as the newest child.
        const taken = source.filter((member) => moving.has(member.mid)).map((member) => {
            if (member.mid !== mid) return { ...member };
            const { parent: _wasParented, ...rest } = member;
            return toParent ? { ...rest, parent: toParent } : rest;
        });
        await setMembers(work, from, insertUnder(source.filter((member) => !moving.has(member.mid)), taken, toParent));
        await work.commit();
        return { moved: taken.length, repointed: 0, mid };
    }

    const to = await containerOf(work, toId);
    if (!to) throw new ValidationError([`No such container: ${toId}`]);

    const branch = source.filter((member) => moving.has(member.mid));
    const rename = remint(to.members, branch);
    const taken = branch.map((member) => {
        const moved = { ...member, mid: rename.get(member.mid) ?? member.mid };
        if (member.mid === mid) {
            // The top of the branch takes its new parent; everything else keeps the one it had.
            if (toParent) moved.parent = toParent;
            else delete moved.parent;
        } else if (member.parent) {
            moved.parent = rename.get(member.parent) ?? member.parent;
        }
        return moved;
    });

    // Two containers can be one document (a term's default arrangement and its fork); the unit of
    // work composes the two changes, so neither overwrites the other.
    await setMembers(work, from, source.filter((member) => !moving.has(member.mid)));
    await setMembers(work, to, insertUnder(to.members, taken, toParent));

    const repointed = await repointArrange(work, fromId, toId, moving, rename);
    await work.commit();
    return { moved: taken.length, repointed, mid: rename.get(mid) ?? mid };
}

/**
 * Move every `view.arrange` entry naming one of the moved rows onto its new container.
 *
 * A placement key is `containerId/mid`, so a subtree changing hands invalidates every key naming it,
 * in each list that names a placement.
 *
 * @param {object} work
 * @param {string} fromId
 * @param {string} toId
 * @param {Set<string>} mids - The rows that moved
 * @param {Map<string, string>} [rename] - New mids, where moving forced a row to be reminted
 * @returns {Promise<number>} How many views change
 */
async function repointArrange(work, fromId, toId, mids, rename = new Map()) {
    const swap = ((key) => {
        if (typeof key !== 'string') return key;
        const cut = key.indexOf('/');
        if (cut < 0) return key;
        if (key.slice(0, cut) !== fromId || !mids.has(key.slice(cut + 1))) return key;
        const one = key.slice(cut + 1);
        return `${toId}/${rename.get(one) ?? one}`;
    });

    let changed = 0;
    for (const view of await work.find('view', { arrange: { $exists: true } })) {
        const arrange = { ...view.arrange };
        if (view.arrange.hide) arrange.hide = view.arrange.hide.map(swap);
        if (view.arrange.dotFrom) arrange.dotFrom = view.arrange.dotFrom.map(swap);
        if (JSON.stringify(arrange) === JSON.stringify(view.arrange)) continue;
        await work.change('view', view._id, (doc) => ({ ...doc, arrange }));
        changed += 1;
    }
    return changed;
}

/**
 * Give a term another arrangement of its own.
 *
 * **One term, one identifier, one definition, several hierarchies.** A placement chooses which
 * arrangement it brings by naming the fork on its row; naming none brings the default.
 *
 * A fork starts empty or as a copy of another arrangement. A copy takes the rows as they are, mids
 * and all: mids are scoped to their container and a fork is a new container, so nothing collides.
 *
 * @param {string} termId
 * @param {object} params
 * @param {string} params.name - What the palette will call it
 * @param {string|null} [params.copyOf] - A fork id, or `null` for the default arrangement
 * @param {boolean} [params.empty] - True for a fork with no members
 * @param {string} [actor]
 * @returns {Promise<{term: object, fork: object}>}
 * @throws {ValidationError}
 */
export async function createFork(termId, { name, copyOf = null, empty = false }, actor) {
    const work = vocabularyWrite(actor);
    const term = await work.read('term', termId);
    if (!term) throw new ValidationError([`No such term: ${termId}`]);
    if (!name || !String(name).trim()) throw new ValidationError(['A fork needs a name']);

    const wanted = String(name).trim();
    if (term.arrangementName === wanted || (term.fork ?? []).some((fork) => fork.name === wanted)) {
        throw new ValidationError([`"${termId}" already has an arrangement called "${wanted}"`]);
    }

    let member = [];
    if (!empty) {
        const source = arrangementOf(term, copyOf);
        if (source === null) throw new ValidationError([`No such arrangement to copy: ${copyOf ?? 'the default'}`]);
        member = source.map((row) => ({ ...row }));
    }

    const fork = { id: nextForkId(term.fork ?? []), name: wanted, member };
    await work.change('term', termId, (doc) => ({ ...doc, fork: [...(doc.fork ?? []), fork] }));
    const outcome = await work.commit();
    return { term: await storedAs(work, outcome, 'term', termId), fork };
}

/**
 * Rename an arrangement: the term's default when `forkId` is null, otherwise one of its forks.
 *
 * **Nothing published moves.** Rows point at the fork's id, which is minted once and never reused.
 *
 * @param {string} termId
 * @param {string|null} forkId
 * @param {string} name
 * @param {string} [actor]
 * @returns {Promise<{term: object}>}
 * @throws {ValidationError}
 */
export async function renameArrangement(termId, forkId, name, actor) {
    const work = vocabularyWrite(actor);
    const term = await work.read('term', termId);
    if (!term) throw new ValidationError([`No such term: ${termId}`]);
    if (!name || !String(name).trim()) throw new ValidationError(['An arrangement needs a name']);

    const wanted = String(name).trim();
    const named = [
        ...(term.arrangementName ? [{ id: null, name: term.arrangementName }] : []),
        ...(term.fork ?? []),
    ];
    if (named.some((one) => one.id !== forkId && one.name === wanted)) {
        throw new ValidationError([`"${termId}" already has an arrangement called "${wanted}"`]);
    }

    if (!forkId) {
        if (!term.member?.length) throw new ValidationError([`"${termId}" carries no arrangement to name`]);
        await work.change('term', termId, (doc) => ({ ...doc, arrangementName: wanted }));
    } else {
        if (!(term.fork ?? []).some((fork) => fork.id === forkId)) {
            throw new ValidationError([`"${termId}" has no fork "${forkId}"`]);
        }
        await work.change('term', termId, (doc) => ({
            ...doc,
            fork: doc.fork.map((fork) => (fork.id === forkId ? { ...fork, name: wanted } : fork)),
        }));
    }
    const outcome = await work.commit();
    return { term: await storedAs(work, outcome, 'term', termId) };
}

/**
 * Delete a fork.
 *
 * **Refused while anything still places it**, unless forced. Forced, each row that brought it says
 * `'none'`, which publishes nothing beneath the term, rather than naming a fork that is gone; where
 * the term has no default arrangement to decline, the row names no arrangement, which publishes the
 * same. The rows *inside* the fork are placements, not terms: no term is deleted.
 *
 * @param {string} termId
 * @param {string} forkId
 * @param {boolean} [force]
 * @param {string} [actor]
 * @returns {Promise<{term: object, placements: number}>}
 * @throws {ValidationError}
 */
export async function deleteFork(termId, forkId, force = false, actor) {
    const work = vocabularyWrite(actor);
    const term = await work.read('term', termId);
    if (!term) throw new ValidationError([`No such term: ${termId}`]);
    if (!(term.fork ?? []).some((fork) => fork.id === forkId)) {
        throw new ValidationError([`"${termId}" has no fork "${forkId}"`]);
    }

    // A row bringing this fork can sit in a view's own list, a term's default arrangement, or a fork.
    const brings = { $elemMatch: { term: termId, arrangement: forkId } };
    const [terms, views] = await Promise.all([
        work.find('term', { $or: [{ member: brings }, { fork: { $elemMatch: { member: brings } } }] }),
        work.find('view', { member: brings }),
    ]);
    const placements = terms.length + views.length;
    if (placements && !force) {
        throw new ValidationError([
            `${placements} placement(s) still bring this fork. Point them at another arrangement `
            + 'first, or delete it anyway and they will publish nothing beneath them.',
        ]);
    }

    await work.change('term', termId, (doc) => ({ ...doc, fork: doc.fork.filter((fork) => fork.id !== forkId) }));

    const declined = ((rows) => (rows ?? []).map((row) => {
        if (row.term !== termId || row.arrangement !== forkId) return row;
        if (term.member?.length) return { ...row, arrangement: ARRANGEMENT_NONE };
        const { arrangement: _gone, ...rest } = row;
        return rest;
    }));
    for (const [kind, docs] of [['term', terms], ['view', views]]) {
        for (const doc of docs) {
            await work.change(kind, doc._id, (current) => ({
                ...current,
                member: declined(current.member),
                ...(Array.isArray(current.fork)
                    ? { fork: current.fork.map((fork) => ({ ...fork, member: declined(fork.member) })) }
                    : {}),
            }));
        }
    }

    const outcome = await work.commit();
    return { term: await storedAs(work, outcome, 'term', termId), placements };
}

// ---------------------------------------------------------------------------
// Views and facets
// ---------------------------------------------------------------------------

/**
 * Create a view, minting its identifier from its name.
 *
 * The id reaches an export and a URL, so it is derived once and then fixed: **a rename changes the
 * label and keeps the id**.
 *
 * @param {object} view - Without `_id`
 * @param {string} [actor]
 * @returns {Promise<object>}
 * @throws {ValidationError}
 */
export async function createView(view, actor) {
    const name = (view.label ?? []).find((label) => label.labelType === 'pref')?.value;
    if (!name) throw new ValidationError(['A view must have a preferred label']);

    const id = viewId_(name);
    const clash = await vocabCollection(VOCAB_VIEWS).findOne({ _id: id }, { projection: { _id: 1 } });
    if (clash) throw new ValidationError([`A view named "${name}" already exists (${id})`]);

    return saveView(id, view, actor);
}

/**
 * Create or replace a view.
 *
 * @param {string} id
 * @param {object} view
 * @param {string} [actor]
 * @param {string} [expected] - The `modified` the editor read; given, the view must exist at it
 * @returns {Promise<object>} The view as stored
 * @throws {ValidationError|ConflictError}
 */
export async function saveView(id, view, actor, expected) {
    const normalised = normaliseView({ labelStyle: 'plain', member: [], ...view, _id: id });
    // A view with a Dictionary offers that Dictionary's tags, set when it is read, so none are
    // stored on it. One without keeps its own, filtered to tags the list still holds.
    if (normalised.dictionary) {
        delete normalised.tags;
    } else if (normalised.tags !== undefined) {
        normalised.tags = knownOnly(normalised.tags, (await allowedFacetValues()).get('tag') ?? new Set());
    }

    const work = vocabularyWrite(actor);
    await work.expect('view', id, expected);
    await work.put('view', normalised);
    const outcome = await work.commit();
    return storedAs(work, outcome, 'view', id);
}

/**
 * Delete a view.
 *
 * **Nothing else goes with it.** A view says how to publish what it attaches; the terms and their
 * arrangements are untouched, and another view attaching them carries on unaffected.
 *
 * @param {string} id
 * @param {string} [actor]
 * @returns {Promise<{deleted: boolean, attached: number}>}
 */
export async function deleteView(id, actor) {
    const work = vocabularyWrite(actor);
    const view = await work.read('view', id);
    if (!view) return { deleted: false, attached: 0 };
    await work.remove('view', id);
    await work.commit();
    return { deleted: true, attached: (view.member ?? []).length };
}

/**
 * Create or replace a facet: the controlled set behind a kind of label, note, example, tag or
 * Dictionary.
 *
 * **Removing a value terms still carry is refused** unless forced, since the terms keep it: the
 * export reports it as unknown, and the value no longer validates. To stop a type reaching an export,
 * give it `skos: null` instead. The tag and Dictionary lists are the exception, cleaned up lazily
 * when each term is next saved; a Dictionary a view belongs to cannot be removed.
 *
 * @param {string} id
 * @param {object} facet
 * @param {string} [actor]
 * @param {boolean} [force=false] - Remove a value terms still carry
 * @param {string} [expected] - The `modified` the editor read
 * @returns {Promise<{facet: object, warnings: string[]}>}
 * @throws {ValidationError|ConflictError}
 */
export async function saveFacet(id, facet, actor, force = false, expected) {
    if (!facet?.appliesTo || !facet?.key) {
        throw new ValidationError(['A facet must say what it applies to and which key its values carry']);
    }

    const prepared = normaliseFacet({ ...facet, _id: id });
    const warnings = [];

    // A word per value, and a key minted for each new one.
    const isTagList = prepared.appliesTo === 'tag';
    if (isTagList) {
        const { values, errors } = prepareTagValues(prepared.values ?? []);
        if (errors.length) throw new ValidationError(errors);
        prepared.values = values;
    }
    const isDictionaryList = prepared.appliesTo === 'dictionary';
    if (isDictionaryList) {
        const { values, errors } = prepareDictionaryValues(prepared.values ?? [], (await allowedFacetValues()).get('tag'));
        if (errors.length) throw new ValidationError(errors);
        prepared.values = values;
    }

    const work = vocabularyWrite(actor);
    await work.expect('facet', id, expected);
    const previous = await work.read('facet', id);
    if (previous && isDictionaryList) {
        const keys = new Set(prepared.values.map((value) => value.dictionary));
        const removed = (previous.values ?? []).map((value) => value.dictionary).filter((key) => !keys.has(key));
        const inUse = removed.length
            ? await vocabCollection(VOCAB_VIEWS).find({ dictionary: { $in: removed } }, { projection: { _id: 1, dictionary: 1 } }).toArray()
            : [];
        if (inUse.length) {
            throw new ValidationError(inUse.map((view) => `View ${view._id} belongs to the Dictionary "${view.dictionary}". `
                + 'Move it to another Dictionary before removing this one.'));
        }
    }
    if (previous && !isTagList && !isDictionaryList) {
        const after = new Set((prepared.values ?? []).map((value) => value[prepared.key]));
        const removed = (previous.values ?? []).map((value) => value[previous.key]).filter((value) => !after.has(value));
        const inUse = removed.length
            ? await vocabCollection(VOCAB_TERMS).countDocuments({ [`${prepared.appliesTo}.${prepared.key}`]: { $in: removed } })
            : 0;
        if (inUse && !force) {
            throw new ValidationError([
                `${inUse} term(s) still use ${removed.join(', ')}, and would keep a value this `
                + 'set no longer admits — the export would report it as unknown, and editing any '
                + 'of those terms would be refused.',
                'To stop a type being exported while leaving the terms alone, set its SKOS '
                + 'projection to none rather than removing it.',
                'Pass force=true to remove it anyway.',
            ]);
        }
        if (inUse) {
            warnings.push(
                `${inUse} term(s) still use ${removed.join(', ')}. They keep the value, it is `
                + 'reported as unknown on export, and editing one is refused until it is changed.',
            );
        }
    }

    await work.put('facet', prepared);
    const outcome = await work.commit();
    return { facet: await storedAs(work, outcome, 'facet', id), warnings };
}

/**
 * Change one part of a view and nothing else, so a caller never rebuilds the whole document from a
 * form's fields and drops what the form does not show.
 *
 * @param {string} id
 * @param {string} actor
 * @param {function(object): object} change
 * @returns {Promise<object>} The view as stored
 * @throws {ValidationError} On an unknown view
 */
async function changeView(id, actor, change) {
    const work = vocabularyWrite(actor);
    await work.change('view', id, change);
    const outcome = await work.commit();
    return storedAs(work, outcome, 'view', id);
}

/**
 * Write one format's export profile onto a view, at `export.<kind>`.
 *
 * @param {string} id - The view
 * @param {string} format
 * @param {object} profile
 * @param {string} [actor]
 * @returns {Promise<object>} The view as stored
 * @throws {ValidationError} On an unknown view, format, or an unpublishable column
 */
export async function saveExportProfile(id, format, profile, actor) {
    const check = validateExportProfile(profile, format, await listFacets());
    if (!check.ok) throw new ValidationError(check.errors);
    const kind = profileKindOf(format);
    return changeView(id, actor, (view) => ({ ...view, export: { ...(view.export ?? {}), [kind]: profile } }));
}

/**
 * Take a format's profile off a view, so it publishes the default again.
 *
 * @param {string} id
 * @param {string} format
 * @param {string} [actor]
 * @returns {Promise<object>} The view as stored
 * @throws {ValidationError} On an unknown view or format
 */
export async function deleteExportProfile(id, format, actor) {
    const kind = profileKindOf(format);
    if (!PROFILE_KINDS.includes(kind)) {
        throw new ValidationError([`"${format}" is not a format a profile can be written for`]);
    }
    return changeView(id, actor, (view) => {
        const { [kind]: _gone, ...rest } = view.export ?? {};
        return { ...view, export: rest };
    });
}

/**
 * Write what a view's on-screen table shows.
 *
 * @param {string} id
 * @param {object} config - `{columns}`
 * @param {string} actor
 * @returns {Promise<object>} The view as stored
 * @throws {ValidationError}
 */
export async function saveTableConfig(id, config, actor) {
    const check = validateTableConfig(config, await listFacets());
    if (!check.ok) throw new ValidationError(check.errors);
    return changeView(id, actor, (view) => ({ ...view, table: config }));
}

/**
 * Put a view's table back to the default set of columns.
 *
 * @param {string} id
 * @param {string} actor
 * @returns {Promise<object>} The view as stored
 * @throws {ValidationError} On an unknown view
 */
export async function deleteTableConfig(id, actor) {
    return changeView(id, actor, (view) => {
        const { table: _gone, ...rest } = view;
        return rest;
    });
}
