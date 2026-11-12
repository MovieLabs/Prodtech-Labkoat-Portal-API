/**
 * `/api/model/v1` — the meta-model's Lines and their records.
 *
 * A record is addressed `/lines/:line/records/:kind/:key`, its kind one of `line`, `class`,
 * `property`, `vocabulary`, `edge` or `term` (a proposed term). A write names the version it read in
 * `If-Match` (the record's `modified`); a stale one is answered 409 with the record as it stands, a
 * refused one 422 with every reason. A save answers with the model-check findings it introduced and
 * resolved. Readable with a machine token, as the vocabulary is; written only by a person.
 *
 * @module routes/model-v1-router
 */

import { readFileSync } from 'node:fs';

import express from 'express';

import { mongoModelStore } from '../model/store/collections.js';

import {
    actorOf, authenticated, basedOnOf, writeFailed,
} from './vocabGuards.js';

const router = express.Router();
const store = mongoModelStore();
const format = JSON.parse(readFileSync(new URL('../model/format.schema.json', import.meta.url), 'utf8'));

/** model.json's own shape, so an editor offers the kinds, types and values it allows. */
router.get('/format', authenticated, (req, res) => {
    res.json(format);
});

/** Every Line. */
router.get('/lines', authenticated, async (req, res, next) => {
    try {
        res.json(await store.listLines());
    } catch (err) {
        next(err);
    }
});

/** Create a Line: `{id, label, forkedFrom?}`. A fork copies every record of its Line. */
router.post('/lines', authenticated, async (req, res, next) => {
    try {
        res.status(201).json(await store.createLine(req.body ?? {}, await actorOf(req)));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** A Line's records; `?kind=class` for one kind. */
router.get('/lines/:line/records', authenticated, async (req, res, next) => {
    try {
        res.json(await store.listRecords(req.params.line, typeof req.query.kind === 'string' ? req.query.kind : undefined));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** One record, with its version as the ETag. */
router.get('/lines/:line/records/:kind/:key', authenticated, async (req, res, next) => {
    try {
        const found = await store.getRecord(req.params.line, req.params.kind, req.params.key);
        if (!found) {
            res.status(404).json({ message: `No ${req.params.kind} ${req.params.key} in Line ${req.params.line}` });
            return;
        }
        res.set('ETag', `"${found.modified}"`).json(found);
    } catch (err) {
        next(err);
    }
});

/** Create or replace a record; the body is the record's body. */
router.put('/lines/:line/records/:kind/:key', authenticated, async (req, res, next) => {
    try {
        const { line, kind, key } = req.params;
        res.json(await store.saveRecord(line, kind, key, req.body, await actorOf(req), basedOnOf(req)));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

router.delete('/lines/:line/records/:kind/:key', authenticated, async (req, res, next) => {
    try {
        const { line, kind, key } = req.params;
        res.json(await store.deleteRecord(line, kind, key, basedOnOf(req)));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** Replace a proposed term with the vocabulary term made from it: `{from, to}`. */
router.post('/lines/:line/reidentify', authenticated, async (req, res, next) => {
    try {
        const { from, to } = req.body ?? {};
        res.json(await store.reidentifyTerm(req.params.line, String(from ?? ''), String(to ?? ''), await actorOf(req)));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** model.json, assembled now; terms the records name that nothing holds come back as `missing`. */
router.get('/lines/:line/model', authenticated, async (req, res, next) => {
    try {
        res.json(await store.modelJson(req.params.line));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** The Line's model check: `{findings, missing}`. */
router.get('/lines/:line/check', authenticated, async (req, res, next) => {
    try {
        res.json(await store.check(req.params.line));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** The Line as snapshot files: `{files: {name: contents}}`, for the Portal to write into the repo. */
router.get('/lines/:line/snapshot', authenticated, async (req, res, next) => {
    try {
        res.json({ files: await store.snapshot(req.params.line) });
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** Load a Line from snapshot files: `{files}`; `?replace=true` to overwrite a Line that exists. */
router.post('/snapshot', authenticated, async (req, res, next) => {
    try {
        res.json(await store.loadSnapshot(req.body?.files ?? {}, { replace: req.query.replace === 'true' }, await actorOf(req)));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

/** What differs from one Line to another, record by record. */
router.get('/diff/:from/:to', authenticated, async (req, res, next) => {
    try {
        res.json(await store.diff(req.params.from, req.params.to));
    } catch (err) {
        writeFailed(err, res, next);
    }
});

export default router;
