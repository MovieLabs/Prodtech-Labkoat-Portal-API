import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { fsContext, getPipeline, runPipeline } from '../../catalog/index.js';
import {
    assertSound, indexByIdentity, inputsFromDir, needsFixtures, wdoat,
} from '../harness.js';

const PIPELINE_ID = 'script-e';
const SOURCE_ROOT = path.join(wdoat, 'sourceData/Script-E');
const GOLDEN_DIR = path.join(wdoat, 'omc');
const GOLDEN_FILES = [
    'productionScene', 'realization', 'slate', 'narrativeScene', 'asset', 'assetStructure', 'provenance',
];

/**
 * Two properties legitimately differ between the golden bundle and a pipeline run, and both
 * are facts about the run rather than about the delivery:
 *
 * - `AssetStructure.assetStructureProperties.fileDetails.filePath` — where the file lives. The
 *   golden bundle records a repository-relative path; a service records a storage URL.
 * - `Asset.customData[].value.shootDay` — the golden bundle is four per-day CLI runs, each of
 *   which knew its day from the directory it read. One run over all four days does not, so a
 *   file that does not state its own shoot day has none. Pinned by its own test below.
 *
 * Everything else must match exactly.
 *
 * @param {OmcEntity} entity - The entity to normalize
 * @returns {string} A comparable form
 */
function comparable(entity) {
    const copy = structuredClone(entity);
    delete copy.assetStructureProperties?.fileDetails?.filePath;
    for (const custom of copy.customData ?? []) delete custom.value?.shootDay;
    return JSON.stringify(copy);
}

/**
 * Every filming day's files, as one run's inputs, their refs relative to the source root. The
 * golden bundle is the days run together: a production scene shot over three days is one scene.
 *
 * @param {DataPipeline.PipelineDefinition} definition - The pipeline
 * @returns {Promise<Array<DataPipeline.PipelineInput>>} The inputs
 */
async function allDayInputs(definition) {
    const days = (await readdir(SOURCE_ROOT, { withFileTypes: true }))
        .filter((e) => e.isDirectory() && /^Filming Day \d+$/.test(e.name))
        .map((e) => e.name)
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    return (await Promise.all(days.map((day) => inputsFromDir(definition, path.join(SOURCE_ROOT, day), `${day}/`)))).flat();
}

/**
 * The committed bundle, flattened.
 *
 * @returns {Promise<Array<OmcEntity>>} Every golden entity
 */
async function goldenEntities() {
    const bundles = await Promise.all(GOLDEN_FILES
        .map(async (f) => JSON.parse(await readFile(path.join(GOLDEN_DIR, `${f}.json`), 'utf8'))));
    return bundles.flat();
}

test('script-e builds the committed bundle from the committed sources', needsFixtures, async (t) => {
    const definition = getPipeline(PIPELINE_ID);
    const progress = [];
    const context = fsContext({
        baseDir: SOURCE_ROOT,
        onProgress: (p) => progress.push(p.stage),
    });
    const result = await runPipeline({ pipelineId: PIPELINE_ID, inputs: await allDayInputs(definition) }, context);

    await t.test('every entity validates and every edge resolves', () => assertSound(result.report));

    await t.test('progress is reported for each stage', () => {
        assert.deepEqual(progress, ['check', 'extract', 'extract', 'extract', 'extract', 'classify', 'build', 'validate']);
    });

    const built = indexByIdentity(result.omc);
    const expected = indexByIdentity(await goldenEntities());

    await t.test('the same entities are built, identifier for identifier', () => {
        assert.deepEqual([...expected.keys()].filter((k) => !built.has(k)), [], 'no golden entity is missing');
        assert.deepEqual([...built.keys()].filter((k) => !expected.has(k)), [], 'no entity is built that the golden bundle lacks');
    });

    await t.test('each entity matches the golden bundle', () => {
        const differing = [...built].filter(([key, entity]) => expected.has(key) && comparable(entity) !== comparable(expected.get(key)));
        assert.deepEqual(differing.map(([key]) => key), []);
    });
});

test('the fallback shoot day is taken from the SIM export, not the request', needsFixtures, async (t) => {
    const dir = path.join(SOURCE_ROOT, 'Filming Day 2');
    const inputs = await inputsFromDir(getPipeline(PIPELINE_ID), dir);

    /** The shoot days recorded on a run's Assets, whatever their source. */
    const shootDaysOf = (async (options) => {
        const result = await runPipeline({ pipelineId: PIPELINE_ID, inputs, options }, fsContext({ baseDir: dir }));
        return [...new Set(result.omc
            .filter((e) => e.entityType === 'Asset')
            .flatMap((e) => (e.customData ?? []).map((c) => c.value?.shootDay))
            .filter((d) => d !== undefined))];
    });

    await t.test('a single-day run reads the day off the SIM export', async () => {
        assert.deepEqual(await shootDaysOf(), ['2'], 'every asset on a day-2 delivery is stamped day 2, whether or not it says so itself');
    });

    await t.test('the caller cannot override what the SIM export states', async () => {
        assert.deepEqual(await shootDaysOf({ day: '99' }), ['2'], 'the delivery outranks the request');
    });
});
