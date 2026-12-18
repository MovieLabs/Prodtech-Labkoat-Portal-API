/**
 * `/api/model/v1` — the meta-model's Versions and their records.
 *
 * A record is addressed `/versions/:version/records/:kind/:key`, its kind one of `version`, `class`,
 * `property`, `vocabulary`, `datatype`, `edge` or `term` (a frozen Version's copy of a vocabulary term, or
 * a local term, read or deleted, never written). A write names the modified time it
 * read in `If-Match` (the record's `modified`); a stale one is answered 409 with the record as it stands, a
 * refused one 422 with every reason. A save answers with the model-check findings it introduced and
 * resolved. Readable with a machine token, as the vocabulary is; written only by a person.
 *
 * @module routes/model-v1-router
 */

import express from 'express';

import { editingFormat, formatSchema } from '../model/format.js';
import { openModel } from '../model/openModel.js';
import { SERIALIZATIONS } from '../model/serializations/index.js';
import { mongoModelStore } from '../model/store/collections.js';
import { toZip } from '../vocabulary/generators/zip.js';

import {
    actorOf, authenticated, basedOnOf, writeFailed,
} from './vocabGuards.js';

const router = express.Router();
const store = mongoModelStore();

/** model.json's shape, each serialization's blocks included, so an editor offers the kinds, types and values it allows. */
router.get('/format', authenticated, (req, res) => {
    res.json(formatSchema());
});

/** What an editor needs of model.json's shape without knowing its layout: `{blocks: {[serialization]: {[kind]: schema}}, choices}`. */
router.get('/format/editing', authenticated, (req, res) => {
    res.json(editingFormat());
});

/**
 * The serializations a Version is written in: `[{name, label, settingsTitle, namesEntityTypes}]`.
 * `settingsTitle` where one titles its settings otherwise than `<label> Settings`; `namesEntityTypes`
 * on the one whose class names are OMC entity types.
 */
router.get('/serializations', authenticated, (req, res) => {
    res.json(SERIALIZATIONS.map(({
        name, label, settingsTitle, namesEntityTypes,
    }) => ({
        name, label, settingsTitle, namesEntityTypes,
    })));
});

/** Every name a serialization gives a Version's classes, properties, vocabularies and values. */
router.get('/versions/:version/serializations/:name', authenticated, async (req, res, next) => {
    try {
        res.json(await store.serialization(req.params.version, req.params.name));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** One record as a serialization writes it: `{facts, derived, values?, snippet}`. */
router.get('/versions/:version/serializations/:name/:kind/:key', authenticated, async (req, res, next) => {
    try {
        res.json(await store.serialization(req.params.version, req.params.name, req.params.kind, req.params.key));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** The Table a document's `{{view=key}}` draws: `{caption, markdown}`, or a 422 saying why the Version has none. */
router.get('/versions/:version/tables/:view/:key', authenticated, async (req, res, next) => {
    try {
        res.json(await store.table(req.params.version, req.params.view, req.params.key));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** The ids of the terms a Version's documents may cite, as its Build's docs tables carry them: `{terms}`. */
router.get('/versions/:version/docs/terms', authenticated, async (req, res, next) => {
    try {
        res.json({ terms: await store.docTerms(req.params.version) });
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** Every Version, in id order, the one a reader takes when it names none marked `default: true`. */
router.get('/versions', authenticated, async (req, res, next) => {
    try {
        res.json(await store.listVersions());
    } catch (err) {
        next(err);
    }
});

/**
 * Create a Version: `{id, label, forkedFrom}` copies every record of a Version; `{id, label, settings}` is an
 * empty Version, `settings` being its Version record's body (its root Entity and each serialization's block).
 */
router.post('/versions', authenticated, async (req, res, next) => {
    try {
        res.status(201).json(await store.createVersion(req.body ?? {}, await actorOf(req)));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** A Version's records; `?kind=class` for one kind. */
router.get('/versions/:version/records', authenticated, async (req, res, next) => {
    try {
        res.json(await store.listRecords(req.params.version, typeof req.query.kind === 'string' ? req.query.kind : undefined));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** One record, with its modified time as the ETag. */
router.get('/versions/:version/records/:kind/:key', authenticated, async (req, res, next) => {
    try {
        const found = await store.getRecord(req.params.version, req.params.kind, req.params.key);
        if (!found) {
            res.status(404).json({ message: `No ${req.params.kind} ${req.params.key} in Version ${req.params.version}` });
            return;
        }
        res.set('ETag', `"${found.modified}"`).json(found);
    } catch (err) {
        next(err);
    }
});

/** Create or replace a record; the body is the record's body. */
router.put('/versions/:version/records/:kind/:key', authenticated, async (req, res, next) => {
    try {
        const { version, kind, key } = req.params;
        res.json(await store.saveRecord(version, kind, key, req.body, await actorOf(req), basedOnOf(req)));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** Delete a record; `If-Match` names the modified time read. A Version's own record is not deleted this way. */
router.delete('/versions/:version/records/:kind/:key', authenticated, async (req, res, next) => {
    try {
        const { version, kind, key } = req.params;
        res.json(await store.deleteRecord(version, kind, key, basedOnOf(req)));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/**
 * Put a vocabulary term in place of one record's term, and wherever a record names that one: `{from, to, kind}`.
 */
router.post('/versions/:version/reidentify', authenticated, async (req, res, next) => {
    try {
        const { from, to, kind } = req.body ?? {};
        res.json(await store.reidentifyTerm(req.params.version, String(from ?? ''), String(to ?? ''), String(kind ?? ''), await actorOf(req)));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** model.json, assembled now; terms the records name that nothing holds come back as `missing`. */
router.get('/versions/:version/model', authenticated, async (req, res, next) => {
    try {
        res.json(await store.modelJson(req.params.version));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** The Version's model check: `{findings, missing}`. */
router.get('/versions/:version/check', authenticated, async (req, res, next) => {
    try {
        res.json(await store.check(req.params.version));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** What a Build of the Version would write and where, and why it could not publish: `?kind=test|publication`. */
router.get('/versions/:version/build/plan', authenticated, async (req, res, next) => {
    try {
        res.json(await store.buildPlan(req.params.version, String(req.query.kind ?? 'test')));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/**
 * A Build of the Version, as a zip to unpack at the root of the model repository: `?kind=test|publication`,
 * and `&only=<id>,<id>` for some of its outputs. One output with `&file=true` comes as the file itself.
 * A publication Build that is refused answers 422 with the reasons.
 */
router.get('/versions/:version/build', authenticated, async (req, res, next) => {
    try {
        const kind = String(req.query.kind ?? 'test');
        const only = typeof req.query.only === 'string' && req.query.only ? req.query.only.split(',') : null;
        const { files, refusals } = await store.build(req.params.version, { kind, only });
        if (kind === 'publication' && refusals.length) {
            res.status(422).json({ message: 'The Version cannot be built for publication', errors: refusals });
            return;
        }
        if (req.query.file === 'true' && files.length === 1) {
            const [one] = files;
            res.set('Content-Disposition', `attachment; filename="${one.name.split('/').pop()}"`);
            res.type(one.name.split('.').pop());
            res.send(one.body);
            return;
        }
        res.set('Content-Disposition', `attachment; filename="${req.params.version}-${kind}-build.zip"`);
        res.type('application/zip');
        res.send(await toZip(files));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** The terms a Version holds copies of that the vocabulary now words otherwise: `[{id, held, vocabulary}]`. */
router.get('/versions/:version/terms/drift', authenticated, async (req, res, next) => {
    try {
        res.json(await store.termDrift(req.params.version));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** Take the vocabulary's wording of some terms into the Version's copies: `{ids}`. */
router.post('/versions/:version/terms/take', authenticated, async (req, res, next) => {
    try {
        res.json(await store.takeTerms(req.params.version, Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [], await actorOf(req)));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** What merging the fork into its parent would do: `{fork, into, taken, kept, conflicts}`. */
router.get('/versions/:version/merge', authenticated, async (req, res, next) => {
    try {
        res.json(await store.mergePlan(req.params.version));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** Merge the fork into its parent: `{choices: {'kind|key': 'fork'|'parent'}}`, one for each conflict. */
router.post('/versions/:version/merge', authenticated, async (req, res, next) => {
    try {
        res.json(await store.merge(req.params.version, req.body?.choices ?? {}, await actorOf(req)));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** The Version as snapshot files: `{files: {name: contents}}`, for the Portal to write into the repo. */
router.get('/versions/:version/snapshot', authenticated, async (req, res, next) => {
    try {
        res.json({ files: await store.snapshot(req.params.version) });
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** Load a Version from snapshot files: `{files}`; `?replace=true` to overwrite a Version that exists. */
router.post('/snapshot', authenticated, async (req, res, next) => {
    try {
        res.json(await store.loadSnapshot(req.body?.files ?? {}, { replace: req.query.replace === 'true' }, await actorOf(req)));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** What the edge rules give, for a client that does not hold them: `openModel`'s `edgeFacts`. */
router.get('/versions/:version/edges/facts', authenticated, async (req, res, next) => {
    try {
        res.json(openModel((await store.modelJson(req.params.version)).raw).edgeFacts());
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** What a row path from a class may take at each step, for `?path=` the property ids taken so far, comma-separated: `{choices, ends}`. */
router.get('/versions/:version/classes/:key/path-choices', authenticated, async (req, res, next) => {
    try {
        const path = String(req.query.path ?? '').split(',').filter(Boolean);
        res.json(openModel((await store.modelJson(req.params.version)).raw).pathChoices(req.params.key, path));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** Create an edge, the service giving its key: the body is the edge's; the answer is the save's, with `key`. */
router.post('/versions/:version/edges', authenticated, async (req, res, next) => {
    try {
        res.status(201).json(await store.createEdge(req.params.version, req.body, await actorOf(req)));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** What differs from one Version to another, record by record. */
router.get('/diff/:from/:to', authenticated, async (req, res, next) => {
    try {
        res.json(await store.diff(req.params.from, req.params.to));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

export default router;
