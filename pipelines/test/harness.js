import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import path from 'node:path';

import { fsContext, getPipeline, runPipeline } from '../catalog/index.js';
import { fixturesRoot } from '../lib/paths.js';

/**
 * The WDOAT production, under `PIPELINE_FIXTURES`. Its sources and golden bundle are production
 * data and live outside every repository. When the variable is unset this names a directory that
 * does not exist, so a test refused before reading anything still runs; one that reads is skipped.
 */
export const wdoat = path.join(fixturesRoot ?? path.resolve('PIPELINE_FIXTURES-unset'), 'WDOAT');

/** Test options for a test that reads the fixtures: skipped, saying why, when they are absent. */
export const needsFixtures = fixturesRoot ? {} : { skip: 'PIPELINE_FIXTURES is not set' };

/**
 * Assign every file in a directory to a role, using the pipeline's own `match` patterns.
 *
 * The same pre-assignment a UI does before letting the user correct it, so a test exercises
 * the roles a real run would arrive with rather than a hand-written ideal.
 *
 * @param {DataPipeline.PipelineDefinition} definition - The pipeline
 * @param {string} dir - Directory to read
 * @param {string} [refPrefix] - Put before each file name to make its ref
 * @returns {Promise<Array<DataPipeline.PipelineInput>>} The inputs, sorted by file name
 */
export async function inputsFromDir(definition, dir, refPrefix = '') {
    const { roles } = definition.inputs;
    const fallback = roles.find((r) => !r.match)?.role ?? roles[0].role;
    const names = (await readdir(dir, { withFileTypes: true }))
        .filter((e) => e.isFile())
        .map((e) => e.name)
        .sort((a, b) => a.localeCompare(b));

    return names.map((fileName) => ({
        role: roles.find((r) => r.match && new RegExp(r.match, 'i').test(fileName))?.role ?? fallback,
        fileName,
        ref: refPrefix + fileName,
    }));
}

/**
 * Run a pipeline over a fixture directory.
 *
 * @param {Object} params
 * @param {string} params.pipelineId - The pipeline to run
 * @param {string} params.dir - Fixture directory, relative to the fixtures root
 * @param {DataPipeline.OmcOptions} [params.omcOptions] - Scope, schema version and namespace
 * @returns {Promise<DataPipeline.PipelineRunResult>} The run result
 */
export async function runFixture({ pipelineId, dir, omcOptions = {} }) {
    const definition = getPipeline(pipelineId);
    if (!definition) throw new Error(`Unknown pipeline "${pipelineId}"`);

    const full = path.resolve(fixturesRoot ?? '', dir);
    const inputs = await inputsFromDir(definition, full);
    const context = fsContext({ baseDir: full, options: omcOptions });

    return runPipeline({ pipelineId, inputs, omcOptions }, context);
}

/**
 * Index a set of entities by type and identifier, for comparison against a golden bundle.
 *
 * Identifiers are deterministic hashes of the source data, so the same delivery always
 * produces the same keys — which is what makes a golden comparison exact rather than
 * approximate.
 *
 * @param {Array<OmcEntity>} entities - The entities to index
 * @returns {Map<string, OmcEntity>} Entities by `entityType|identifierValue`
 */
export function indexByIdentity(entities) {
    return new Map(entities.map((e) => [`${e.entityType}|${e.identifier[0].identifierValue}`, e]));
}

/**
 * Assert that a run's bundle validates and that no edge in it dangles or is malformed.
 *
 * @param {DataPipeline.PipelineRunReport} report - The run's report
 */
export function assertSound(report) {
    assert.deepStrictEqual(
        [report.validation.failures.slice(0, 3), report.edgeCheck.dangling, report.edgeCheck.malformed],
        [[], [], []],
    );
}
