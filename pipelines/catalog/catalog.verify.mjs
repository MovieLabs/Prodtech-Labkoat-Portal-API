/**
 * What the catalog refuses for every pipeline, before a source reads anything (ADR-0006, type 2).
 * A refusal a source decides itself, such as a missing project setting, is checked with its source.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { omcTemplate } from 'omc-util';

import { createContext, fsContext } from './context.js';
import { pipelines, runPipeline } from './registry.js';

const run = ((request) => () => runPipeline(request));
const unbuilt = ((pipeline) => omcTemplate.versions().find((version) => !pipeline.schemaVersions.includes(version)));
/** One file for each role a pipeline requires, so a request is wrong only in what a row changes. */
const requiredInputs = ((pipeline) => pipeline.inputs.roles.filter((role) => role.required).map(({ role }) => ({ role, fileName: 'a.xml', ref: 'a.xml' })));
const listed = pipelines.map((pipeline) => pipeline.pipelineId).join(', ');

const REFUSALS = [
    ['an unknown pipeline, naming the ones that exist', run({ pipelineId: 'no-such-source', inputs: [] }), new RegExp(`Unknown pipeline "no-such-source"\\. Available: ${listed}$`)],
    ['a run missing its required role', run({ pipelineId: 'script-e', inputs: [{ role: 'delivery', fileName: 'notes.pdf', ref: 'notes.pdf' }] }), /missingRequiredRole/],
    ['a role the pipeline does not have', run({
        pipelineId: 'script-e', inputs: [{ role: 'sim', fileName: 'a.xml', ref: 'a.xml' }, { role: 'invented', fileName: 'b.pdf', ref: 'b.pdf' }],
    }), /unknownRole/],
    ...pipelines.map((pipeline) => [`a schema version ${pipeline.pipelineId} does not build`, run({
        pipelineId: pipeline.pipelineId, inputs: requiredInputs(pipeline), omcOptions: { schemaVersion: unbuilt(pipeline) },
    }), /: Cannot run [\w-]+:\n {2}schemaVersionNotSupported: [^\n]*$/]),
    ['a credential not supplied, naming it', async () => createContext({ secrets: {} }).secret('frameio'), /No secret named "frameio" was supplied to this run/],
    ['an input resolving outside the base directory', async () => fsContext({ baseDir: '.' }).read({ ref: '../../../package.json' }), /resolves outside/],
];
for (const [name, refused, why] of REFUSALS) test(`refused: ${name}`, () => assert.rejects(refused(), why));
