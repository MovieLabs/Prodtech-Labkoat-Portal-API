/**
 * Resolve a view into a flat list of placements every generator can read.
 *
 * ## What a placement is, and why the shape is flat
 *
 * A term can sit in several places — that is the point of the model — so the unit of output is not
 * a term but a **placement**: one appearance of one term, carrying the full chain of ancestors that
 * led to it. Every question a generator asks turns out to be a question about that chain:
 *
 * | Question | Answered from the path |
 * |---|---|
 * | What is this term's dotted name? | every entry, joined |
 * | What is it broader than? | the nearest entry above it that is not a scheme |
 * | Which schemes is it in? | every entry marked `scheme` |
 * | Is it a top concept? | is there no other term between it and that scheme |
 *
 * A nested tree would answer the first two and make the last two awkward. A flat list with the path
 * attached answers all four by inspection, which is why nothing downstream has to walk anything.
 *
 * ## Every path entry is a term, and one of them may be a scheme
 *
 * An arrangement belongs to a term rather than being a record of its own, so there is one kind of
 * thing in a path. What varies is the part a term plays: **a term the view attaches directly, which
 * carries an arrangement, is a `skos:ConceptScheme`** — the vocabulary those concepts belong to
 * rather than a concept that could be broader than them. So `broaderOf` steps over it, which is
 * exactly what makes the terms below it top concepts.
 *
 * That is a fact about *where the term sits in this view*, not about the term, which is why it is
 * marked on the path entry and nowhere else. The same term is a scheme in the view that heads a
 * vocabulary with it and an ordinary concept in a view that reaches it three levels down.
 *
 * ## An arrangement travels with its term
 *
 * The walk descends into a term's own `member` list wherever the term appears. That is the reuse the
 * model exists for — one Audio, arranged once, coming out in full everywhere Audio is placed — and
 * it is the one thing that makes a view publish more than the rows it names. A view that wants less
 * hides the headings it does not want.
 *
 * ## Filtering promotes rather than strands
 *
 * When a term is filtered out by status, its children attach to the nearest surviving ancestor
 * instead of disappearing with it. A published term under a proposed one is
 * content somebody wants; dropping it because of its parent loses it, and keeping it with a
 * `broader` pointing at something that is not in the output produces SKOS that does not resolve.
 * Promotion is also the correct reading: if B is broader than C and B is gone, C's broader is
 * whatever was broader than B.
 *
 * The number promoted is reported rather than assumed — see `problems`.
 *
 * **A filtered term's own arrangement is not walked**, deliberately: what a term arranges is not
 * exported until the term itself is. Rows parented to it in the container are promoted as above.
 * Dictionary membership does not follow this, since a term belongs to a Dictionary whatever the
 * status of what arranges it (`arrangement.js`).
 *
 * ## A term can be a heading, and a heading is not published
 *
 * A term may exist to sub-categorise the ones beneath it — useful to somebody reading the thesaurus,
 * and not a value a schema should carry. `view.arrange.hide` names those placements, and they are
 * left out with their children promoted into their place, exactly as a filtered term is.
 *
 * **A term carrying an arrangement is no exception**, and it is worth saying because the two ways a
 * term can have children look nothing alike in the store: rows parented to it in this container, and
 * its own `member[]`. Both are promoted. Hiding a heading is a statement about that heading, never
 * about what it groups — to remove a branch, hide everything in it.
 *
 * **It happens during the walk, which is what makes the names come out right.** `displayName` runs
 * afterwards over whatever path survived, so a term under a hidden heading is named
 * `assetFunction.witnessCamera` rather than `assetFunction.captureGrouping.witnessCamera` without
 * anything having to shorten it.
 *
 * Hidden placements are **returned** in `suppressed` rather than discarded. An editor has to draw
 * what a view is leaving out, or there is no way to put it back. Generators read `placements` and
 * are unaffected — a flag on the one list would need all five of them to remember to skip it.
 *
 * @module vocabulary/resolve
 */

import { arrangementOf } from './arrangement.js';
import { ARRANGEMENT_NONE, arrangementContainer, schemeIdFor } from './store/ids.js';
import {
    DEFAULT_LANGUAGE, getTerms, getView, hasLabelOfType, labelOfType, listViews,
} from './store/read.js';
import { viewTagsOf } from './tags.js';

/**
 * @typedef {object} PathEntry
 * @property {string} id - A term id. Every entry is a term; there is nothing else to be.
 * @property {boolean} [scheme] - Set where this view attaches the term directly and it carries an
 *   arrangement, which is what makes it a `skos:ConceptScheme`
 * @property {string} [schemeId] - The identifier that scheme takes, minted here because it is
 *   scoped to the view and a placement does not carry one
 * @property {boolean} [dotFrom] - Set where this view starts its dotted names below this term
 *
 * @typedef {object} Placement
 * @property {string} termId
 * @property {string} mid - The member this came from, in `collectionId`
 * @property {string} collectionId - What declares the member: a term's arrangement, or the view
 * @property {PathEntry[]} path - Ancestors, outermost first; excludes the term itself
 * @property {string} display - The term's name as this view renders it
 */

/**
 * The key a view's `arrange` names a placement by.
 *
 * The **member row**, not the term: a term sits in many places and only one of them is the heading.
 * Both halves are already on every `Placement`, and a mid is stable within the arrangement that
 * declares it — `nextMid` continues from the highest ever used, and re-parenting only rewrites
 * `parent`.
 *
 * The one ambiguity, documented rather than solved: an arrangement reached twice in one view yields
 * two placements from one member row, so a key reaches both. Hiding the heading in both is the
 * defensible reading, and the case is rare.
 *
 * @param {string} collectionId
 * @param {string} mid
 * @returns {string}
 */
export const placementKey = ((collectionId, mid) => `${collectionId}/${mid}`);

/**
 * What hangs from each placement, keyed by the row it hangs from.
 *
 * Exported because saying *which* placements disagree needs the same grouping the check below does,
 * and computing it twice is two chances to group differently.
 *
 * @param {Array<object>} placements
 * @returns {Map<string, Set<string>>}
 */
export function childrenByPlacement(placements) {
    const beneath = new Map();
    placements.forEach((placement) => {
        if (!placement.under) return;
        if (!beneath.has(placement.under)) beneath.set(placement.under, new Set());
        beneath.get(placement.under).add(placement.termId);
    });
    return beneath;
}

/**
 * Terms this view publishes with more than one set of children.
 *
 * **A term is one concept.** `skos:narrower` belongs to the concept rather than to where it was
 * placed, so a view in which Lens has two different sets of children says something SKOS has no way
 * to write down. What it publishes is the union of the sets Lens has as a concept — more children
 * than any one branch shows — plus, separately, the top concepts of any scheme it heads.
 *
 * That is a limitation of the format rather than a fault in the vocabulary, so it is **reported and
 * never refused**: the model holds a term whose children depend on where it sits, which is the
 * reason it exists. `GET /views/:id/problems` says which terms and where.
 *
 * Asked of the **resolved children** rather than of what each row asked for, because the two are not
 * the same question. A placement that declines the arrangement and is given local rows can diverge
 * from an ordinary one without either naming anything unusual, and comparing what the rows *say*
 * would see two rows that agree.
 *
 * @param {Array<object>} placements
 * @returns {Array<{termId: string, sets: string[][]}>} One entry per term that disagrees with itself
 */
function divergentChildren(placements) {
    const beneath = childrenByPlacement(placements);

    const setsFor = new Map();
    placements.forEach((placement) => {
        const mine = beneath.get(placementKey(placement.collectionId, placement.mid)) ?? new Set();
        const signature = [...mine].sort().join(',');
        if (!setsFor.has(placement.termId)) setsFor.set(placement.termId, new Map());
        setsFor.get(placement.termId).set(signature, [...mine].sort());
    });

    const found = [];
    setsFor.forEach((variants, termId) => {
        if (variants.size > 1) found.push({ termId, sets: [...variants.values()] });
    });
    return found;
}

/**
 * Load every term a view reaches, one level of nesting at a time.
 *
 * Breadth-first rather than one query per term: the vocabulary nests three or four deep, so this is
 * a handful of round trips regardless of how many terms are involved. A term is followed for its
 * arrangements, which are the only thing that reaches further.
 *
 * **Every arrangement, not just the term's own.** Which fork a placement wants is decided in the
 * walk below, long after the documents have to be in hand, so a term only a fork reaches has to be
 * loaded too — unloaded, it is reported as a missing term and left out of the output. The cost is a
 * few term documents this view may not use.
 *
 * @param {string[]} startIds - The terms a view attaches directly
 * @returns {Promise<Map<string, object>>}
 */
async function loadReachable(startIds) {
    const terms = new Map();
    let frontier = [...new Set(startIds)];

    while (frontier.length) {
        const loaded = await getTerms(frontier);

        const next = [];
        loaded.forEach((doc, id) => {
            terms.set(id, doc);
            const rows = [
                ...(doc.member ?? []),
                ...(doc.fork ?? []).flatMap((fork) => fork.member ?? []),
            ];
            rows.forEach((member) => {
                if (member.term && !terms.has(member.term)) next.push(member.term);
            });
        });
        // Deduplicate: two arrangements may both reach a third term, and it need only load once.
        frontier = [...new Set(next)].filter((id) => !terms.has(id));
    }

    return terms;
}

/**
 * Walk one member list, emitting a placement per surviving term.
 *
 * @param {object} params
 * @param {string} params.containerId - What declares these rows: a term's arrangement, or the view
 * @param {Array<object>} params.members
 * @param {PathEntry[]} params.path - Ancestors, outermost first. Empty for the view's own members:
 *   a view is the root and contributes no node, so nothing above the first attached thing exists.
 * @param {object} params.ctx - Shared state: terms, keep predicate, output, problems
 * @param {Set<string>} params.chain - Term ids currently being expanded, for cycle detection
 */
function walkMembers({
    containerId, members, path, ctx, chain, under = null,
}) {
    const here = path;

    /**
     * The path a member's children inherit, given where the member itself landed.
     *
     * Keyed by member id. A member that survives adds itself to the path; a member that is filtered
     * out passes its own inherited path straight through, which is what promotes its children.
     */
    const childPath = new Map();

    /**
     * The placement a member's children hang from, given where the member itself landed.
     *
     * **Runs beside `childPath` and is not the same thing.** A path names entities, so two
     * placements of one term under one parent share a path and cannot be told apart by it; this
     * names the row, which is unique. Promotion applies to both: a member that is filtered out or
     * hidden passes its own inherited value through, so its children hang from whatever it hung
     * from.
     */
    const childUnder = new Map();

    /** Members in an order where a parent is always seen before its children. */
    // A key for rows with no parent, which cannot collide with a `mid` because no string a caller
    // supplies can contain a NUL.
    //
    // **Written as the escape, not as the byte.** The literal control character this used to carry
    // produced the same string at runtime and made the module read as binary: grep skipped it, and
    // an editor that decided to clean it up would have changed the key silently.
    const ROOT_KEY = '\u0000root';

    const ordered = [];
    const byParent = new Map();
    members.forEach((member) => {
        const key = member.parent ?? ROOT_KEY;
        if (!byParent.has(key)) byParent.set(key, []);
        byParent.get(key).push(member);
    });
    const pushLevel = ((parentKey) => {
        (byParent.get(parentKey) ?? []).forEach((member) => {
            ordered.push(member);
            pushLevel(member.mid);
        });
    });
    pushLevel(ROOT_KEY);

    ordered.forEach((member) => {
        const inherited = member.parent ? childPath.get(member.parent) ?? here : here;
        const inheritedUnder = member.parent ? childUnder.get(member.parent) ?? under : under;

        if (!member.term) return;

        const term = ctx.terms.get(member.term);
        if (!term) {
            ctx.problems.missingTerms.push({ collection: containerId, mid: member.mid, term: member.term });
            childPath.set(member.mid, inherited);
            childUnder.set(member.mid, inheritedUnder);
            return;
        }
        ctx.reached.add(member.term);

        /**
         * Walk the term's own arrangement, wherever the term appears. **This is the reuse the model
         * is for**: one Audio, arranged once, coming out in full everywhere Audio is placed.
         *
         * `to` is what the arrangement's contents attach to, and it is the only thing that differs
         * between a published placement and a hidden one — `below` for the first, the inherited path
         * for the second, which is what promotes them into the hidden heading's place.
         *
         * @param {PathEntry[]} to
         */
        const descend = ((to, beneath) => {
            // **This placement wants none of it.** The term keeps its arrangements and every other
            // placement still brings one; this one takes its children from the container it sits in,
            // through the `parent` rows the walk above already handles. Asked here rather than at
            // the call sites so a hidden placement answers it the same way.
            if (member.arrangement === ARRANGEMENT_NONE) return;

            // Which of the term's arrangements this row asks for: the default, or a named fork.
            const forkId = member.arrangement ?? null;
            const intoId = arrangementContainer(member.term, forkId);
            const rows = arrangementOf(term, forkId);
            if (rows === null) {
                // **Absent means two different things, and only one of them is wrong.** For the
                // default it means a plain term, which is most terms and has nothing to descend
                // into. For a named fork it means the row points at one the term does not have —
                // deleted, or a typo that reached the store — and that is reported rather than
                // quietly resolved as the default, because publishing the wrong hierarchy is worse
                // than publishing none.
                if (forkId) {
                    ctx.problems.missingArrangements.push({
                        collection: containerId,
                        mid: member.mid,
                        term: member.term,
                        arrangement: forkId,
                    });
                }
                return;
            }
            if (!rows.length) return;

            // **Cycle detection is per arrangement, not per term.** Two forks of one term are two
            // different hierarchies, and one reaching the other is not a loop.
            if (chain.has(intoId)) {
                // An arrangement that reaches itself would recurse for ever. Stop, record it, and
                // carry on with the rest — one bad reference must not take the whole view down.
                ctx.problems.cycles.push({ collection: intoId, via: [...chain] });
                return;
            }
            walkMembers({
                containerId: intoId,
                members: rows,
                path: to,
                ctx,
                chain: new Set(chain).add(intoId),
                under: beneath,
            });
        });

        // A heading this view does not publish. Asked before the status filter because it is a
        // decision about this view rather than a consequence of one, and an editor drawing what was
        // left out has to be able to say which of the two happened.
        if (ctx.hidden.has(placementKey(containerId, member.mid))) {
            childPath.set(member.mid, inherited);
            childUnder.set(member.mid, inheritedUnder);
            ctx.suppressed.push({
                termId: member.term, mid: member.mid, collectionId: containerId, path: inherited,
            });
            ctx.problems.hidden += 1;
            // **The heading goes, its contents stay.** A heading is hidden so that what it groups
            // reads one level up, and that has to hold however the grouping is stored: the rows
            // parented to this one are promoted by `childPath` above, and the term's own
            // arrangement by descending onto the same inherited path. Removing a branch outright is
            // hiding everything in it, which is a different gesture and still available.
            descend(inherited, inheritedUnder);
            return;
        }

        if (!ctx.keep(term)) {
            // Filtered out by status. Children inherit this member's *own* inherited path, so they
            // attach to the nearest surviving ancestor rather than vanishing.
            childPath.set(member.mid, inherited);
            childUnder.set(member.mid, inheritedUnder);
            ctx.problems.filtered += 1;
            if ((byParent.get(member.mid) ?? []).length) ctx.problems.promoted += 1;
            return;
        }

        ctx.placements.push({
            termId: member.term,
            mid: member.mid,
            collectionId: containerId,
            path: inherited,
            // The placement this one hangs from, by row rather than by path. What `divergentChildren`
            // groups on, and the only thing that tells two placements of one term apart when they
            // sit under the same parent.
            under: inheritedUnder,
            // Which of the term's arrangements this placement named — `null` for the term's own,
            // `'none'` for one that declined them all. The row's word, because the resolution below
            // looks the same either way and only this says whether a hierarchy came with it.
            arrangement: member.arrangement ?? null,
        });

        // A term the view attaches directly, which carries an arrangement, is what a SKOS consumer
        // receives as a `skos:ConceptScheme`. Nothing declares that — it is where the term sits.
        const entry = { id: member.term };
        const brings = member.arrangement === ARRANGEMENT_NONE
            ? null
            : arrangementOf(term, member.arrangement ?? null);
        if (containerId === ctx.viewId && brings?.length) {
            entry.scheme = true;
            // Minted here and carried on the entry, because the identifier is scoped to the view and
            // the readers below are given a placement, which knows nothing about which view it
            // belongs to.
            entry.schemeId = schemeIdFor(member.term, ctx.viewId);
        }
        // Where this view starts counting a dotted name from. Marked on the entry rather than
        // handled here, because the name is built afterwards over whatever path survived — the same
        // reason hiding a heading shortens the names below it without anything shortening them.
        if (ctx.dotFrom.has(placementKey(containerId, member.mid))) entry.dotFrom = true;

        const below = [...inherited, entry];
        childPath.set(member.mid, below);
        const own = placementKey(containerId, member.mid);
        childUnder.set(member.mid, own);

        descend(below, own);
    });
}

/**
 * The name a view gives a term at a placement.
 *
 * `dotted` joins the preferred labels of every term in the path with the term's own — which is how
 * `capture.audio.wild` is built, and the same walk `omcTable.js` does over `hasSubValue` today.
 *
 * **The consequence worth stating:** with `dotted`, the rendered name depends on the arrangement, so
 * renaming an ancestor changes every name beneath it. Where that name is a controlled value in a
 * schema, an export must be diffed against the previous one before it is handed on.
 *
 * ## Where the dots start
 *
 * A dotted name spells out the whole path, and the top of it is often the thing the reader already
 * knows: a schema holding asset-function values does not want `assetFunction.` in front of every
 * one of them. `view.arrange.dotFrom` names the placements a name should be counted from — the term
 * itself and everything above it drop out, and what is below it is dotted as before.
 *
 * The **deepest** marked ancestor wins, so marking a term inside an already-marked branch narrows
 * the name further rather than fighting with the outer one.
 *
 * ## Which of a term's names is used
 *
 * `view.labelType` decides, and it defaults to the preferred one. A view publishing OMC's controlled
 * values needs the token OMC uses — `audio`, not `Audio` — and that token is a label on the term
 * like any other, typed `omcToken`. Every segment of a dotted name is resolved the same way, so a
 * path through a term that has no token of that kind falls back to its preferred name rather than
 * breaking the chain.
 *
 * @param {Placement} placement
 * @param {Map<string, object>} terms
 * @param {string} labelStyle
 * @param {string} labelType
 * @param {string} language
 * @returns {string}
 */
export function displayName(placement, terms, labelStyle, labelType, language) {
    const own = labelOfType(terms.get(placement.termId), labelType, language);
    if (labelStyle !== 'dotted') return own;
    // Everything below the deepest origin, or the whole path when this view names none.
    const from = placement.path.reduce((at, entry, index) => (entry.dotFrom ? index : at), -1);
    const ancestors = placement.path
        .slice(from + 1)
        .map((entry) => labelOfType(terms.get(entry.id), labelType, language));
    return [...ancestors, own].join('.');
}

/**
 * Resolve a view.
 *
 * @param {object} params
 * @param {string} params.viewId
 * @param {string[]} [params.status] - Overrides the view's own `publish.status`
 * @param {string} [params.language]
 * @returns {Promise<object>} The resolution every generator reads
 * @throws {Error} When the view does not exist
 */
export async function resolveView({ viewId, status = null, language = DEFAULT_LANGUAGE }) {
    const view = await getView(viewId);
    if (!view) throw new Error(`No such view: ${viewId}`);

    const attached = view.member ?? [];
    // Every term the view reaches, loaded before the walk because the walk needs a term's status to
    // decide whether to keep it, and its `member` array to decide whether to descend.
    const terms = await loadReachable(attached.map((member) => member.term).filter(Boolean));

    // The requested statuses, the view's default, or everything. An explicit empty array means
    // "no filter" rather than "nothing", because a caller asking for no filter should not get an
    // empty document.
    const effectiveStatus = status?.length ? status : (view.publish?.status ?? null);
    const keep = effectiveStatus
        ? ((term) => effectiveStatus.includes(term.status))
        : (() => true);

    const ctx = {
        terms,
        keep,
        // What the walk compares `containerId` against to know a term is attached to the view
        // itself, which is what makes it a scheme.
        viewId: view._id,
        hidden: new Set(view.arrange?.hide ?? []),
        dotFrom: new Set(view.arrange?.dotFrom ?? []),
        placements: [],
        suppressed: [],
        reached: new Set(),
        problems: {
            cycles: [],
            missingTerms: [],
            filtered: 0,
            promoted: 0,
            // Headings left out by `arrange.hide`. Counted apart from `filtered` because the two
            // are different facts, and deliberately not added to `promoted`: promotion is what
            // hiding is *for*, so counting it there would bury the surprises that number reports.
            hidden: 0,
            // Terms carrying no label of the kind the view asked for, whose name was therefore
            // derived or substituted. Reported rather than silent: for a view whose names *are* the
            // artifact — controlled values in a schema — a name that was worked out is a guess, and
            // it looks identical to one somebody decided.
            untyped: [],
            // Terms this view publishes with more than one set of children. See `divergentChildren`.
            divergent: [],
            // Rows naming an arrangement their term does not have.
            missingArrangements: [],
        },
    };

    walkMembers({
        containerId: view._id, members: view.member ?? [], path: [], ctx, chain: new Set(),
    });

    ctx.problems.divergent = divergentChildren(ctx.placements);

    const labelStyle = view.labelStyle ?? 'plain';
    const labelType = view.labelType ?? 'pref';
    const substituted = new Set();
    ctx.placements.forEach((placement) => {
        placement.display = displayName(placement, terms, labelStyle, labelType, language);
        if (labelType !== 'pref' && !hasLabelOfType(terms.get(placement.termId), labelType)) {
            substituted.add(placement.termId);
        }
    });
    ctx.problems.untyped = [...substituted];

    // Named as well, so an editor can draw them. Not checked for a substituted name: a heading is
    // not published, so the kind of label it carries cannot reach an artifact.
    ctx.suppressed.forEach((placement) => {
        placement.display = displayName(placement, terms, labelStyle, labelType, language);
    });

    return {
        view,
        language,
        status: effectiveStatus,
        terms,
        placements: ctx.placements,
        // What `arrange.hide` left out, so an editor can draw it greyed rather than absent.
        // Generators read `placements` and never see these.
        suppressed: ctx.suppressed,
        // Every term the walk placed, hid or filtered out by status. `terms` holds more: every
        // arrangement of a reached term is loaded, including forks this view never asks for.
        reached: ctx.reached,
        problems: ctx.problems,
        // What this view is composed of, for a target that can say so. Empty unless the view
        // gathers other published vocabularies.
        imports: await importsOf(view),
    };
}

/**
 * The vocabularies a view gathers, as ontology URIs.
 *
 * A union view is not a structure — it is a **publication**. SKOS has no scheme-of-schemes and needs
 * none: the union of two vocabularies is the union of their triples, every scheme keeping its own
 * identity and type. What is missing from that picture is a name for the whole, and the place for it
 * is the ontology, not the concept vocabulary.
 *
 * So a view that includes another view's root declares that composition with `owl:imports`. Derived
 * rather than stored, because a stored list is a second copy of the arrangement and would be wrong
 * the moment somebody dragged a collection.
 *
 * Only what a view attaches *directly* counts. A vocabulary reached three levels down was included
 * by something else, and it is that something else this view gathers.
 *
 * @param {object} view
 * @returns {Promise<string[]>}
 */
async function importsOf(view) {
    if (!view.ontology) return [];

    const direct = (view.member ?? []).map((member) => member.term).filter(Boolean);
    if (!direct.length) return [];

    const others = await listViews();
    // What another view attaches, against what this one does. A vocabulary is recognised by the
    // term at its head, which is the same thing in both.
    const byAttachment = new Map(others
        .filter((other) => other._id !== view._id && other.ontology)
        .flatMap((other) => (other.member ?? [])
            .map((member) => member.term)
            .filter(Boolean)
            .map((id) => [id, other.ontology])));

    return [...new Set(direct.map((id) => byAttachment.get(id)).filter(Boolean))];
}

// ---------------------------------------------------------------------------
// Reading a resolution. Every generator asks these rather than walking paths itself.
// ---------------------------------------------------------------------------

/**
 * The nearest term above this placement, or null.
 *
 * **Skips a scheme entry.** A term published as a `skos:ConceptScheme` is the vocabulary those
 * concepts belong to, not a concept that could be broader than them — so the terms directly under
 * it have no broader, which is what makes them top concepts.
 *
 * @param {Placement} placement
 * @returns {string|null}
 */
export function broaderOf(placement) {
    for (let i = placement.path.length - 1; i >= 0; i -= 1) {
        if (!placement.path[i].scheme) return placement.path[i].id;
    }
    return null;
}

/**
 * Every scheme enclosing this placement, at any depth, as the scheme identifier.
 *
 * @param {Placement} placement
 * @returns {string[]}
 */
export const schemesOf = ((placement) => placement.path
    .filter((entry) => entry.scheme)
    .map((entry) => entry.schemeId));

/**
 * The schemes this placement is a **top concept** of.
 *
 * A term is a top concept of scheme S when no other term lies between it and S.
 *
 * @param {Placement} placement
 * @returns {string[]}
 */
export function topConceptOf(placement) {
    const tops = [];
    placement.path.forEach((entry, index) => {
        if (!entry.scheme) return;
        const termBelow = placement.path.slice(index + 1).some((later) => !later.scheme);
        if (!termBelow) tops.push(entry.schemeId);
    });
    return tops;
}

/**
 * The terms this view publishes as schemes, with the scheme identifier each takes.
 *
 * Derived from the resolution rather than asked of the store, so it says what *this* view does —
 * the same term is a scheme where a view attaches it and an ordinary concept where another view
 * reaches it three levels down.
 *
 * @param {object} resolution
 * @returns {Map<string, string>} Term id to scheme id
 */
export function schemeHeads(resolution) {
    const heads = new Map();
    resolution.placements.forEach((placement) => {
        placement.path.forEach((entry) => {
            if (entry.scheme) heads.set(entry.id, entry.schemeId);
        });
        // A head is normally found in its children's paths, but one whose children were all filtered
        // out by status appears in none — and it is still the vocabulary the view attached. Read off
        // the placement instead: an empty path means the view attached it, and an arrangement is
        // what makes it a scheme rather than a concept.
        if (placement.path.length) return;
        const term = resolution.terms.get(placement.termId);
        if (term?.member?.length) {
            heads.set(placement.termId, schemeIdFor(placement.termId, resolution.view?._id));
        }
    });
    return heads;
}

/**
 * Placements grouped by term, since a term may appear several times.
 *
 * @param {object} resolution
 * @returns {Map<string, Placement[]>}
 */
export function placementsByTerm(resolution) {
    const byTerm = new Map();
    resolution.placements.forEach((placement) => {
        if (!byTerm.has(placement.termId)) byTerm.set(placement.termId, []);
        byTerm.get(placement.termId).push(placement);
    });
    return byTerm;
}

/**
 * A term's tags in this view: those it carries that the view offers, as keys.
 *
 * @param {object} resolution
 * @param {string} termId
 * @returns {string[]}
 */
export const tagsFor = ((resolution, termId) => viewTagsOf(resolution.terms.get(termId), resolution.view));

