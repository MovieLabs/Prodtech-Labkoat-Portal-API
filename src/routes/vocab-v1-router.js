/**
 * `/api/vocab/v1` — reading and writing the vocabulary, and publishing a view.
 *
 * ## Two kinds of caller, both legitimate
 *
 * A build script in another repository fetches a view with a service token. The Portal is a consumer
 * too, and it holds a user token. Requiring one would lock out the browser; requiring the other
 * would lock out the build.
 *
 * So a request is accepted if **either** validates. That is not a weakening: each still verifies its
 * own issuer and signature, and a token from neither is refused. What the two may *do* differs —
 * see `machineReadOnly` below.
 *
 * @module routes/vocab-v1-router
 */

import express from 'express';

import { driftReport } from '../vocabulary/driftReport.js';
import { profileFor, profileKindOf } from '../vocabulary/exportProfiles.js';
import { fieldCatalogue } from '../vocabulary/fields.js';
import {
    generate, generateDictionary, generatorDescriptors, isGenerator,
} from '../vocabulary/generators/index.js';
import { describeProblems } from '../vocabulary/problems.js';
import { childrenByPlacement, placementKey, resolveView } from '../vocabulary/resolve.js';
import { duplicatePairs, similarTo } from '../vocabulary/similar.js';
import { hasDefinition, termSnippet } from '../vocabulary/snippet.js';
import { bulkUpdate } from '../vocabulary/store/bulk.js';
import { historyOf } from '../vocabulary/store/history.js';
import { missingMembership, viewsByTerm } from '../vocabulary/store/membership.js';
import {
    allTerms,
    getTerm,
    getTerms,
    getView,
    labelOfType,
    listCollections,
    listFacets,
    listViews,
    searchTerms,
    termUsage,
    unplacedTerms,
} from '../vocabulary/store/read.js';
import { replaceWith } from '../vocabulary/store/replaceWith.js';
import { SKOS_PREDICATES } from '../vocabulary/store/validate.js';
import {
    arrangeSubtree,
    createFork,
    deleteFork,
    createTerms,
    movePlacement,
    deleteTerm,
    replaceTerm,
    renameArrangement,
    unarrangeSubtree,
    saveFacet,
    createView,
    deleteExportProfile,
    deleteTableConfig,
    deleteView,
    saveExportProfile,
    saveTableConfig,
    saveView,
} from '../vocabulary/store/write.js';
import { tableFor } from '../vocabulary/tableConfig.js';

import {
    actorOf, authenticated, basedOnOf, statusFrom, writeFailed,
} from './vocabGuards.js';

const router = express.Router();

/**
 * What this service can produce, and what it holds. Useful enough to be discoverable.
 *
 * Each entry carries what a client needs to offer a download for a format it has never heard of —
 * its name, what to call it, and what it arrives as — so a generator added here reaches every
 * consumer without a change in any of them.
 */
router.get('/formats', authenticated, (req, res) => {
    res.json({ formats: generatorDescriptors() });
});

/**
 * What a tabular export column may hold, and what a SKOS type may project to.
 *
 * Half of this is not knowable in advance: `label:acronym` exists because somebody added *acronym*
 * to the label set, and adding *trade name* tomorrow has to make `label:tradeName` selectable with
 * no deploy of anything. So it is derived from the controlled sets and served, rather than restated
 * in every client that offers a column picker.
 */
router.get('/export/fields', authenticated, async (req, res, next) => {
    try {
        const facets = await listFacets();
        res.json({ fields: fieldCatalogue(facets), predicates: SKOS_PREDICATES });
    } catch (err) {
        next(err);
    }
});

/** Every view. */
router.get('/views', authenticated, async (req, res, next) => {
    try {
        res.json(await listViews());
    } catch (err) {
        next(err);
    }
});

/**
 * One view, resolved and rendered.
 *
 * `?format=` selects a generator and defaults to `json` — the shaped document, not the internal
 * shape, so a consumer is never accidentally coupled to how resolution works.
 *
 * Problems are returned in a header rather than mixed into the body: a Turtle document has nowhere
 * to put them, and a caller piping the response to a file should still be able to see that a
 * hundred terms were dropped.
 *
 * **The header carries counts, never the entries.** A header has to stay small — a proxy refuses a
 * response whose headers outgrow its buffer — and the entries grow with the vocabulary, so any cut
 * leaves invalid JSON and the caller with nothing it can read. Counts are a few dozen bytes. What
 * each problem *is* comes from `GET /views/:id/problems`, in words.
 */
router.get('/views/:id', authenticated, async (req, res, next) => {
    try {
        const artifact = await generate({
            viewId: req.params.id,
            format: req.query.format ?? 'json',
            status: statusFrom(req.query),
            language: req.query.language,
        });

        const counts = Object.entries(artifact.problems ?? {})
            .map(([name, value]) => [name, Array.isArray(value) ? value.length : value])
            .filter(([, count]) => count);
        if (counts.length) res.set('X-Vocab-Problems', JSON.stringify(Object.fromEntries(counts)));

        // The generator names the file, because the extension is its decision and not the caller's:
        // a format that splits its output ships a zip whatever was asked for. A browser download
        // reads this, so the client needs to know nothing about splitting.
        res.set('Content-Disposition', `attachment; filename="${artifact.filename}"`);
        res.type(artifact.contentType);

        // **A Buffer goes out untouched.** `JSON.stringify` on one produces `{"type":"Buffer",…}`,
        // which is a valid JSON document and a corrupt spreadsheet — the failure then arrives when
        // somebody opens the file rather than when the request is served.
        if (Buffer.isBuffer(artifact.body)) res.send(artifact.body);
        else res.send(typeof artifact.body === 'string' ? artifact.body : JSON.stringify(artifact.body));
    } catch (err) {
        if (err.message?.startsWith('No such')) {
            res.status(404).json({ message: err.message });
            return;
        }
        // A refusal that names its own status is one the caller can act on — a format that cannot
        // express the state this view is in. It is answered with the reason; anything without a
        // status is ours and goes to the handler.
        if (err.status) {
            res.status(err.status).json({ message: err.message });
            return;
        }
        next(err);
    }
});

/**
 * What is wrong with this view, in words a person can act on.
 *
 * The same resolution an export runs, reported rather than rendered. `problems` alone names counts
 * and identifiers; `divergent` is expanded here into the placements that disagree, each with the
 * path the view reaches it by and the children it has there — which is the only form of the answer
 * anybody can do anything with, and needs a resolution to produce. `details` says every other
 * problem that names something, one sentence each.
 *
 * `?format=` runs that format's generator as well, because some problems are the format's: a label
 * type the controlled sets no longer have is only found when SKOS tries to project it. Without it,
 * the resolution alone is checked.
 */
router.get('/views/:id/problems', authenticated, async (req, res, next) => {
    try {
        const params = {
            viewId: req.params.id,
            status: statusFrom(req.query),
            language: req.query.language,
        };
        const format = isGenerator(req.query.format) ? req.query.format : null;
        const { resolution, problems } = format
            ? await generate({ ...params, format })
            : await resolveView(params).then((resolved) => ({ resolution: resolved, problems: resolved.problems }));

        const labelType = resolution.view?.labelType ?? 'pref';
        const nameOf = ((id) => labelOfType(resolution.terms.get(id), labelType, req.query.language)
            || id);
        const beneath = childrenByPlacement(resolution.placements ?? []);

        const divergent = (problems?.divergent ?? []).map(({ termId }) => ({
            termId,
            label: nameOf(termId),
            placements: (resolution.placements ?? [])
                .filter((placement) => placement.termId === termId)
                .map((placement) => ({
                    // Outermost first and named, so the reader is told where to look rather than
                    // handed a container id they have no way to find on the graph.
                    path: placement.path.map((entry) => nameOf(entry.id)),
                    container: placement.collectionId,
                    mid: placement.mid,
                    children: [...(beneath.get(placementKey(placement.collectionId, placement.mid))
                        ?? [])].map(nameOf).sort(),
                })),
        }));

        res.json({
            problems: problems ?? {},
            divergent,
            details: describeProblems({ resolution, problems: problems ?? {} }),
        });
    } catch (err) {
        if (err.message?.startsWith('No such')) {
            res.status(404).json({ message: err.message });
            return;
        }
        next(err);
    }
});

/** One view's stored record, unresolved — what the editor needs to show its settings. */
router.get('/views/:id/record', authenticated, async (req, res, next) => {
    try {
        const view = await getView(req.params.id);
        if (!view) {
            res.status(404).json({ message: `No such view: ${req.params.id}` });
            return;
        }
        res.json(view);
    } catch (err) {
        next(err);
    }
});

/**
 * Every term that carries an arrangement, without its members.
 *
 * For the composition palette: which arrangements exist, and how big each is. The members
 * themselves are the bulk of these documents and a picker has no use for them.
 */
router.get('/collections', authenticated, async (req, res, next) => {
    try {
        res.json(await listCollections());
    } catch (err) {
        next(err);
    }
});

/** One arrangement, unresolved. It is a term, so this is the term with its members. */
router.get('/collections/:id', authenticated, async (req, res, next) => {
    try {
        const term = await getTerm(req.params.id);
        if (!term) {
            res.status(404).json({ message: `No such term: ${req.params.id}` });
            return;
        }
        res.json(term);
    } catch (err) {
        next(err);
    }
});

/**
 * Where a term is used.
 *
 * This is what the change-everywhere / separate-copy prompt is built on: before an edit, the editor
 * asks this and shows the answer, because both outcomes are legitimate and the user is the one who
 * decides which applies.
 */
router.get('/terms/:id/usage', authenticated, async (req, res, next) => {
    try {
        res.json(await termUsage(req.params.id));
    } catch (err) {
        next(err);
    }
});

/**
 * A term, view or controlled set's history, newest first: each entry has when, who, the fields that
 * changed, and the record before and after. Read-only.
 */
router.get('/history/:id', authenticated, async (req, res, next) => {
    try {
        res.json(await historyOf(req.params.id));
    } catch (err) {
        next(err);
    }
});

/**
 * Terms whose names are close to these: `?label=` once per name, and `?self=` for the term being
 * named, left out along with any it is recorded as distinct from. Compared across every term.
 */
router.get('/similar', authenticated, async (req, res, next) => {
    try {
        const names = [req.query.label ?? []].flat().map(String).filter((name) => name.trim());
        if (!names.length) {
            res.json([]);
            return;
        }
        const terms = await allTerms();
        const self = req.query.self ? terms.find((term) => term._id === req.query.self) ?? null : null;
        res.json(similarTo(names, terms, { self }));
    } catch (err) {
        next(err);
    }
});

/** Every pair of terms whose names match, leaving out pairs recorded as distinct. */
router.get('/duplicates', authenticated, async (req, res, next) => {
    try {
        const terms = await allTerms();
        const pairs = duplicatePairs(terms);
        if (req.query.usage !== 'true') {
            res.json(pairs);
            return;
        }
        // How each term is used, so a reader can see which of a pair to keep.
        const byId = new Map(terms.map((term) => [term._id, term]));
        const shown = await viewsByTerm();
        const ids = [...new Set(pairs.flatMap((pair) => [pair.a, pair.b]))];
        const usage = new Map(await Promise.all(ids.map(async (id) => {
            const { collections, views } = await termUsage(id);
            const term = byId.get(id);
            return [id, {
                status: term?.status ?? null,
                placements: collections.length + views.length,
                views: shown.get(id) ?? [],
                dictionaries: term?.dictionary ?? [],
            }];
        })));
        res.json(pairs.map((pair) => ({ ...pair, aUsage: usage.get(pair.a), bUsage: usage.get(pair.b) })));
    } catch (err) {
        next(err);
    }
});

/**
 * Replace this term with `into` everywhere: its placements and the links to it move to `into`,
 * its names can be copied across, and it is then deleted or kept deprecated. `dryRun` says what
 * would move. One history batch.
 */
router.post('/terms/:id/replace', authenticated, async (req, res, next) => {
    try {
        const {
            into, copyLabels = true, remove = 'delete', dryRun = false,
        } = req.body ?? {};
        res.json(await replaceWith(req.params.id, into, await actorOf(req), { copyLabels, remove, dryRun }));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** Terms a Dictionary's views show that are not stored as its members, by Dictionary. */
router.get('/dictionaries/missing', authenticated, async (req, res, next) => {
    try {
        res.json(await missingMembership());
    } catch (err) {
        next(err);
    }
});

/**
 * One Dictionary as SKOS: `?format=skos-ttl` (the default) or `skos-jsonld`, and `?status=` to
 * publish only terms with those statuses. Problems are counted in `X-Vocab-Problems`, as for a view.
 */
router.get('/dictionaries/:key/export', authenticated, async (req, res, next) => {
    try {
        const artifact = await generateDictionary({
            dictionary: req.params.key,
            format: req.query.format ?? 'skos-ttl',
            status: statusFrom(req.query),
            language: req.query.language,
        });
        const counts = Object.entries(artifact.problems ?? {})
            .map(([name, value]) => [name, Array.isArray(value) ? value.length : value])
            .filter(([, count]) => count);
        if (counts.length) res.set('X-Vocab-Problems', JSON.stringify(Object.fromEntries(counts)));
        res.set('Content-Disposition', `attachment; filename="${artifact.filename}"`);
        res.type(artifact.contentType);
        res.send(typeof artifact.body === 'string' ? artifact.body : JSON.stringify(artifact.body));
    } catch (err) {
        if (err.message?.startsWith('No such')) {
            res.status(404).json({ message: err.message });
            return;
        }
        next(err);
    }
});

/**
 * One change to many terms: add or remove a tag, set a status, or take terms out of a Dictionary.
 * `dryRun: true` reports what it would do without writing.
 */
router.post('/bulk', authenticated, async (req, res, next) => {
    try {
        res.json(await bulkUpdate(req.body ?? {}, await actorOf(req)));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/**
 * Where an arrangement is used.
 *
 * The same route as a term's usage, because it is the same question: including an arrangement is
 * placing the term that carries it. Kept as its own path so a client asking about a collection does
 * not have to know that.
 */
router.get('/collections/:id/usage', authenticated, async (req, res, next) => {
    try {
        res.json(await termUsage(req.params.id));
    } catch (err) {
        next(err);
    }
});

/**
 * Drift between a view and a JSON Schema, in both directions.
 *
 * **A POST because the schema is the input.** This service does not hold the schema and must not
 * depend on the library that does — the dependency points the other way, from a build step that
 * consumes a view. So the caller sends the document and gets back what the two disagree about.
 *
 * Body: `{ schema, viewId?, status? }`. The schema is a parsed JSON Schema document; anything with
 * `x-controlledValues` arrays in it will be read, whatever else it is.
 */
router.post('/drift', authenticated, async (req, res, next) => {
    try {
        const { schema, viewId = 'view:omc-controlled-vocabularies', status = null } = req.body ?? {};
        if (!schema || typeof schema !== 'object') {
            res.status(422).json({
                message: 'A schema document is required',
                errors: ['Send the parsed JSON Schema as `schema` in the body'],
            });
            return;
        }
        res.json(await driftReport({ viewId, schema, status }));
    } catch (err) {
        if (err.message?.startsWith('No such')) {
            res.status(404).json({ message: err.message });
            return;
        }
        next(err);
    }
});

/** The controlled sets, for the editor and for anything projecting to SKOS itself. */
router.get('/facets', authenticated, async (req, res, next) => {
    try {
        res.json(await listFacets());
    } catch (err) {
        next(err);
    }
});

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

/**
 * Search terms by name.
 *
 * Registered before `/terms/:id` would match it — Express takes the first route whose path matches,
 * and `/terms` is not `/terms/:id`, so the two do not collide. `?q=` empty returns the first page,
 * which is what an editor opening the picker before typing anything should see.
 */
router.get('/terms', authenticated, async (req, res, next) => {
    try {
        // `?all=true` is for an editor rather than a picker: the table lists every term so the ones
        // in no collection are reachable — 96 of them, invisible in any view because a view
        // publishes a collection. The search cap does not apply, deliberately; this is one request
        // returning the store, the way the SKOS editor loads its whole dictionary.
        if (req.query.all === 'true') {
            res.json(await allTerms());
            return;
        }

        // `?unplaced=true` — terms no collection places. Computed rather than read off a
        // collection, so placing one takes it off the list immediately.
        if (req.query.unplaced === 'true') {
            res.json(await unplacedTerms());
            return;
        }

        // `?ids=` is the other question this route answers: the membership editor holds a member
        // list of term ids and has to render names for all of them. One lookup rather than one
        // request per row — a collection here holds 312 members.
        if (typeof req.query.ids === 'string') {
            const ids = req.query.ids.split(',').map((id) => id.trim()).filter(Boolean);
            const found = await getTerms(ids);
            res.json([...found.values()]);
            return;
        }
        const limit = Math.min(Number(req.query.limit) || 25, 200);
        res.json(await searchTerms(req.query.q ?? '', limit));
    } catch (err) {
        next(err);
    }
});

/**
 * One term as a line of markdown, for a build script to paste into a document.
 *
 * `text/markdown` rather than JSON: the caller is substituting this into a document, and a body it
 * has to unwrap first is a body it has to know the shape of. **404 on an unknown identifier**, so a
 * stale citation fails the build that produced it rather than shipping an empty line.
 */
router.get('/terms/:id/markdown', authenticated, async (req, res, next) => {
    try {
        const found = await getTerms([req.params.id]);
        const term = found.get(req.params.id);
        if (!term) {
            res.status(404).json({ message: `No such term: ${req.params.id}` });
            return;
        }
        res.type('text/markdown').send(termSnippet(term));
    } catch (err) {
        next(err);
    }
});

/**
 * Many terms at once, for a document citing more than one.
 *
 * A build resolving a hundred markers one request at a time is a hundred round trips, so the whole
 * set goes in one body. The reply separates three outcomes a caller may want to treat differently:
 *
 * - `terms` — rendered, keyed by identifier
 * - `missing` — no such term. A citation nobody can satisfy; usually a build failure
 * - `withoutDefinition` — the term exists and has none. Rendered as the label alone, and reported
 *   because a line reading `**Asset**:` is a gap the document will show but the caller cannot
 *   detect from the string
 *
 * Missing ids are **not** an error status: a batch is partly useful, and refusing the whole reply
 * would make the caller ask again one at a time to find out which.
 */
router.post('/terms/markdown', authenticated, async (req, res, next) => {
    try {
        const ids = Array.isArray(req.body?.ids) ? req.body.ids : null;
        if (!ids) {
            res.status(422).json({ errors: ['Send { ids: [...] }'] });
            return;
        }

        const wanted = [...new Set(ids.filter((id) => typeof id === 'string' && id))];
        const found = await getTerms(wanted);

        const terms = {};
        const missing = [];
        const withoutDefinition = [];

        wanted.forEach((id) => {
            const term = found.get(id);
            if (!term) {
                missing.push(id);
                return;
            }
            terms[id] = termSnippet(term);
            if (!hasDefinition(term)) withoutDefinition.push(id);
        });

        res.json({ terms, missing, withoutDefinition });
    } catch (err) {
        next(err);
    }
});

/** One term, for the editor to load before changing it. */
router.get('/terms/:id', authenticated, async (req, res, next) => {
    try {
        const found = await getTerms([req.params.id]);
        const term = found.get(req.params.id);
        if (!term) {
            res.status(404).json({ message: `No such term: ${req.params.id}` });
            return;
        }
        res.json(term);
    } catch (err) {
        next(err);
    }
});

/**
 * Create terms. Takes one or an array.
 *
 * An array is minted as one block, which is what lets a spreadsheet import run in a single pass
 * rather than one write per row waiting on the last -- the constraint that shapes the old CSV
 * import and made a failure halfway through leave the client's ids guessing.
 */
router.post('/terms', authenticated, async (req, res, next) => {
    try {
        const incoming = Array.isArray(req.body) ? req.body : [req.body];
        const { terms, warnings } = await createTerms(incoming, await actorOf(req));
        res.status(201).json({ terms, warnings });
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** Replace a term. A full replace, so a label or note can actually be removed. */
router.put('/terms/:id', authenticated, async (req, res, next) => {
    try {
        const { term, warnings } = await replaceTerm(
            req.params.id, req.body, await actorOf(req), basedOnOf(req),
        );
        res.json({ term, warnings });
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** Delete a term and every placement of it. Refused while in use unless `?force=true`. */
router.delete('/terms/:id', authenticated, async (req, res, next) => {
    try {
        const outcome = await deleteTerm(req.params.id, req.query.force === 'true', await actorOf(req));
        res.json(outcome);
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** Create a view, its identifier minted from its name. */
router.post('/views', authenticated, async (req, res, next) => {
    try {
        res.status(201).json(await createView(req.body, await actorOf(req)));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** Create or replace a view. */
router.put('/views/:id', authenticated, async (req, res, next) => {
    try {
        res.json(await saveView(req.params.id, req.body, await actorOf(req), basedOnOf(req)));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/**
 * What a view publishes a format as, whether or not it has been configured.
 *
 * **The effective profile, not the stored one.** A view that has never been configured still
 * publishes something — the service's default — and an editor that opened on a blank form, or on its
 * own guess at that default, would write a narrower profile the moment somebody pressed Save. So the
 * answer is what will actually be produced, and `configured` says whether any of it was chosen.
 */
router.get('/views/:id/export/:format', authenticated, async (req, res, next) => {
    try {
        const view = await getView(req.params.id);
        if (!view) {
            res.status(404).json({ message: `No such view: ${req.params.id}` });
            return;
        }
        const kind = profileKindOf(req.params.format);
        // The sets, because a table's default columns are the vocabulary's own types.
        const facets = await listFacets();
        res.json({
            profile: profileFor(view, req.params.format, facets),
            configured: Boolean(view.export?.[kind]),
            kind,
        });
    } catch (err) {
        next(err);
    }
});

/**
 * Write one format's export profile onto a view.
 *
 * Its own route rather than a field on `PUT /views/:id`, which replaces the whole document. Every
 * caller of that has to load the record and spread it first, and the tag map and the `arrange` lists
 * have each had to be rescued from a body built from a form's fields alone. This sets one key.
 */
/**
 * What a view's on-screen table shows, whether or not it has been configured.
 *
 * **The effective configuration, not the stored one**, for the reason an export profile is served
 * the same way: a view nobody has configured still shows something, and a client opening on its own
 * guess writes a narrower list the moment somebody presses Save.
 *
 * Columns are named by the same `source` an export column uses, so both are chosen from the one
 * catalogue `GET /export/fields` serves.
 */
router.get('/views/:id/table', authenticated, async (req, res, next) => {
    try {
        const view = await getView(req.params.id);
        if (!view) {
            res.status(404).json({ message: `No such view: ${req.params.id}` });
            return;
        }
        res.json({ table: tableFor(view), configured: Boolean(view.table) });
    } catch (err) {
        next(err);
    }
});

/** Write what a view's table shows. Sets one key rather than replacing the document. */
router.put('/views/:id/table', authenticated, async (req, res, next) => {
    try {
        res.json(await saveTableConfig(req.params.id, req.body, await actorOf(req)));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** Put a view's table back to the default columns. */
router.delete('/views/:id/table', authenticated, async (req, res, next) => {
    try {
        res.json(await deleteTableConfig(req.params.id, await actorOf(req)));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

router.put('/views/:id/export/:format', authenticated, async (req, res, next) => {
    try {
        res.json(await saveExportProfile(
            req.params.id, req.params.format, req.body, await actorOf(req),
        ));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** Take a format's profile off a view, so it publishes the default again. */
router.delete('/views/:id/export/:format', authenticated, async (req, res, next) => {
    try {
        res.json(await deleteExportProfile(req.params.id, req.params.format, await actorOf(req)));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** Delete a view. The collection it publishes, and everything in it, are untouched. */
router.delete('/views/:id', authenticated, async (req, res, next) => {
    try {
        res.json(await deleteView(req.params.id, await actorOf(req)));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** Create or replace a facet -- the controlled set behind a kind of label, note, example or tag. */
router.put('/facets/:id', authenticated, async (req, res, next) => {
    try {
        const { facet, warnings } = await saveFacet(
            req.params.id, req.body, await actorOf(req), req.query.force === 'true', basedOnOf(req),
        );
        res.json({ facet, warnings });
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/**
 * Give a term another arrangement of its own.
 *
 * **One term, one identifier — several hierarchies.** A fork varies how the term is arranged
 * beneath, never what the term is, which is the difference between this and copying it.
 *
 * `empty` for a fork with no members; otherwise it copies an existing arrangement — `copyOf` names
 * a fork id, or is omitted for the term's default.
 */
router.post('/terms/:id/forks', authenticated, async (req, res, next) => {
    try {
        const { name, copyOf = null, empty = false } = req.body ?? {};
        if (!name) {
            res.status(422).json({ message: 'name is required', errors: ['A fork needs a name'] });
            return;
        }
        res.status(201).json(await createFork(req.params.id, { name, copyOf, empty }, await actorOf(req)));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/**
 * Name an arrangement. Nothing published moves — rows point at a fork's id, which never changes,
 * and the default is never pointed at by name at all.
 *
 * `:forkId` is `default` for the term's own arrangement, which has no id of its own.
 */
router.put('/terms/:id/forks/:forkId', authenticated, async (req, res, next) => {
    try {
        const { name } = req.body ?? {};
        if (!name) {
            res.status(422).json({ message: 'name is required', errors: ['An arrangement needs a name'] });
            return;
        }
        const forkId = req.params.forkId === 'default' ? null : req.params.forkId;
        res.json(await renameArrangement(req.params.id, forkId, name, await actorOf(req)));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/**
 * Delete a fork.
 *
 * Refused while anything still brings it, unless `?force=true`. The rows inside it are placements,
 * so the terms they arranged are untouched either way.
 */
router.delete('/terms/:id/forks/:forkId', authenticated, async (req, res, next) => {
    try {
        res.json(await deleteFork(
            req.params.id, req.params.forkId, req.query.force === 'true', await actorOf(req),
        ));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/**
 * Move a term's subtree onto the term, so it can be reused wherever the term is placed.
 *
 * The term's row does not move, so what this container publishes does not change — see
 * `arrangeSubtree` for why. `name` names the arrangement, and is **required where the term carries
 * one already**: the rows become a fork, and a fork is told from its siblings by its name.
 */
router.post('/containers/:id/arrange', authenticated, async (req, res, next) => {
    try {
        const { mid, name } = req.body ?? {};
        if (!mid) {
            res.status(422).json({ message: 'mid is required', errors: ['Say which member to arrange'] });
            return;
        }
        res.status(201).json(await arrangeSubtree(req.params.id, mid, await actorOf(req), { name }));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/**
 * Move a placement, and everything beneath it, to another parent.
 *
 * One request rather than a remove and an add, so a subtree is no harder to move than a leaf and the
 * rows are never in neither place.
 */
router.post('/containers/:id/move', authenticated, async (req, res, next) => {
    try {
        const { mid, toId, toParent = null } = req.body ?? {};
        if (!mid || !toId) {
            res.status(422).json({
                message: 'mid and toId are required',
                errors: ['Say which member to move, and where it is going'],
            });
            return;
        }
        res.json(await movePlacement({
            fromId: req.params.id, mid, toId, toParent,
        }, await actorOf(req)));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/**
 * Give a term's arrangement back to this container, and stop sharing it.
 *
 * The inverse of arranging, and the reason making something reusable is not a one-way door. Every
 * other placement of the term loses what was under it, so this warns unless `force` is set.
 */
router.post('/containers/:id/unarrange', authenticated, async (req, res, next) => {
    try {
        const { mid } = req.body ?? {};
        if (!mid) {
            res.status(422).json({ message: 'mid is required', errors: ['Say which member to revert'] });
            return;
        }
        res.json(await unarrangeSubtree(req.params.id, mid, await actorOf(req), req.query.force === 'true'));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

export default router;
