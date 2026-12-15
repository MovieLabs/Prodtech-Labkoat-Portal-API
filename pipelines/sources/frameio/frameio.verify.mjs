/**
 * The Frame.io pipeline against a stubbed API (ADR-0006, type 10: runs against stubs).
 *
 * The stub is the point: it exercises the whole pipeline — account resolution, pagination, the
 * folder walk, version stacks, throttling, the OMC mapping and schema validation — with no
 * credential and no network. What it cannot check is whether the real API matches the OpenAPI
 * document it was written from; only a run against Frame.io does that.
 *
 * One ordinary run, made before the tests, is what most of them read.
 */

import assert from 'node:assert/strict';
import { before, test } from 'node:test';

import { omcIdentifier, omcTemplate } from 'omc-util';

import { createContext } from '../../catalog/context.js';
import { getPipeline, runPipeline } from '../../catalog/registry.js';

import { backoffFor } from './client.js';

const ACCOUNT = 'acc-1';
const PROJECT = 'proj-1';
const [BUILT] = getPipeline('frameio').schemaVersions;
const UNBUILT = omcTemplate.versions().find((version) => !getPipeline('frameio').schemaVersions.includes(version));

/* ------------------------------------------------------------------ the stubbed Frame.io API */

/**
 * Metadata as `include=metadata` delivers it: name/value pairs, not fixed fields.
 *
 * `mutable` separates Frame.io's own inspection of the media from what a person typed, and that is
 * the split the default mapping uses to decide what describes the bytes and what describes the take.
 *
 * @param {Array<[string, *, boolean]>} entries - name, value, mutable
 * @returns {Array<Object>} A metadata array
 */
const metadata = (entries) => entries.map(([name, value, mutable]) => ({
    field_definition_name: name,
    field_type: typeof value === 'number' ? 'number' : 'text',
    mutable: Boolean(mutable),
    value,
}));

const FILES = {
    'file-a': {
        id: 'file-a',
        name: 'slate_01.mov',
        type: 'file',
        media_type: 'video/quicktime',
        file_size: 10_485_760,
        parent_id: 'root',
        project_id: PROJECT,
        status: 'transcoded',
        created_at: '2026-01-02T03:04:05Z',
        updated_at: '2026-01-03T03:04:05Z',
        view_url: 'https://next.frame.io/project/proj-1/view/file-a',
        metadata: metadata([
            ['Slate', '13A', true],
            ['Take', '1', true],
            ['Scene', '13', true],
            // The metadata field, which is one text box — not the review threads below.
            ['Comments', 'good one', true],
            ['Characters', [{ display_name: 'DANTE' }, { display_name: 'OLIVER' }], true],
            ['Video Codec', 'ProRes 422', false],
            ['Comment Count', 2, false],
            // A custom field named like a structural column. Frame.io permits it, and letting it
            // through would repoint every identifier in the run.
            ['fileId', 'not-the-real-id', true],
        ]),
    },
    'file-b': {
        id: 'file-b',
        name: 'callsheet.pdf',
        type: 'file',
        media_type: 'application/pdf',
        file_size: 204_800,
        parent_id: 'root',
        project_id: PROJECT,
        status: 'uploaded',
        created_at: '2026-01-02T03:04:05Z',
        updated_at: '2026-01-02T03:04:05Z',
        view_url: 'https://next.frame.io/project/proj-1/view/file-b',
    },
    'file-c': {
        id: 'file-c',
        name: 'notes.xyzzy',
        type: 'file',
        media_type: 'application/x-unheard-of',
        file_size: 12,
        parent_id: 'sub',
        project_id: PROJECT,
        status: 'uploaded',
        created_at: '2026-01-04T03:04:05Z',
        updated_at: '2026-01-04T03:04:05Z',
        view_url: 'https://next.frame.io/project/proj-1/view/file-c',
    },
    'file-d': {
        id: 'file-d',
        name: 'cut_v3.mp4',
        type: 'file',
        media_type: 'video/mp4',
        file_size: 52_428_800,
        parent_id: 'stack-1',
        project_id: PROJECT,
        status: 'transcoded',
        created_at: '2026-01-05T03:04:05Z',
        updated_at: '2026-01-06T03:04:05Z',
        view_url: 'https://next.frame.io/project/proj-1/view/file-d',
        // Slate without a take: half a key is not a key, so this file gets no SlateId.
        metadata: metadata([
            ['Slate', '16B', true],
            ['Comment Count', 0, false],
        ]),
    },
};

/**
 * Comments, as `GET …/files/{id}/comments?include=owner,replies` returns them.
 *
 * `owner` and `replies` only exist because the listing asks for them — the comment record itself
 * names nobody and carries no thread. file-a has two, one of them with a reply, so the fold from
 * three rows to one Asset carrying three annotations is actually exercised.
 */
const COMMENTS = {
    'file-a': [
        {
            id: 'com-1',
            file_id: 'file-a',
            text: 'best so far',
            timestamp: 1007,
            created_at: '2026-04-10T01:50:52Z',
            updated_at: '2026-04-10T01:50:52Z',
            owner: { id: 'usr-1', name: 'Dana Reviewer', email: 'dana@example.com' },
            // No `owner` and no timestamp, as the live API returns a nested reply: `include=owner` decorates
            // only the top-level comments.
            replies: [
                {
                    id: 'com-1r',
                    file_id: 'file-a',
                    text: 'agreed',
                    timestamp: null,
                    created_at: '2026-04-10T02:00:00Z',
                    updated_at: '2026-04-10T02:00:00Z',
                },
            ],
        },
        {
            id: 'com-2',
            file_id: 'file-a',
            text: 'now best one',
            timestamp: 1122,
            created_at: '2026-04-10T01:51:42Z',
            updated_at: '2026-04-10T01:51:42Z',
            owner: { id: 'usr-1', name: 'Dana Reviewer', email: 'dana@example.com' },
        },
    ],
};

/** Root is paginated into two pages, so the cursor path is actually exercised. */
const CHILDREN = {
    root: [
        [FILES['file-a']],
        [
            FILES['file-b'],
            { id: 'sub', name: 'Day 01', type: 'folder', parent_id: 'root' },
            {
                id: 'stack-1',
                name: 'The Cut',
                type: 'version_stack',
                parent_id: 'root',
                head_version: FILES['file-d'],
            },
            { id: 'odd-1', name: 'mystery', type: 'collection', parent_id: 'root' },
        ],
    ],
    sub: [[FILES['file-c']]],
};

/** Authors the single-comment endpoint reveals, which the listing withholds for a reply. */
const REPLY_AUTHORS = {
    'com-1r': { id: 'usr-2', name: 'Sam Editor', email: 'sam@example.com' },
};

/**
 * A fetch that answers like Frame.io, keeping each URL it is asked for in `seen`. Each answer is a
 * fresh copy, as from the network, so a run that changes what it was given changes nothing here.
 *
 * @param {Object} [params]
 * @param {number} [params.throttleOn] - Request number to answer with a 429; none by default
 * @param {Array<Object>} [params.accounts] - What GET /v4/accounts returns
 * @returns {Function} A `context.fetch`
 */
function stubFetch({ throttleOn = null, accounts = [{ id: ACCOUNT, display_name: 'Test Account' }] } = {}) {
    const json = (body) => ({
        ok: true,
        status: 200,
        statusText: 'OK',
        headers: new Headers(),
        json: async () => structuredClone(body),
        text: async () => JSON.stringify(body),
    });

    const impl = async (url) => {
        impl.seen.push(url);
        if (impl.seen.length === throttleOn) {
            return {
                ok: false,
                status: 429,
                statusText: 'Too Many Requests',
                headers: new Headers(),
                text: async () => '{"message":"slow down"}',
            };
        }

        const { pathname, searchParams } = new URL(url);

        // The V4 page-size limits: 500 for a folder's children, 100 elsewhere, and over the limit is a 422
        // naming it, not a clamped page.
        const pageSize = Number(searchParams.get('page_size') ?? 50);
        const limit = /\/folders\/[^/]+\/children$/.test(pathname) ? 500 : 100;
        if (pageSize > limit) {
            return {
                ok: false,
                status: 422,
                statusText: 'Unprocessable Content',
                headers: new Headers(),
                text: async () => JSON.stringify({
                    errors: [{ detail: `${pageSize} is larger than inclusive maximum ${limit}` }],
                }),
            };
        }

        if (pathname === '/v4/accounts') return json({ data: accounts, links: { next: null } });

        if (pathname === `/v4/accounts/${ACCOUNT}/projects/${PROJECT}`) {
            // Enveloped in `{ data }`, as the real API returns every single resource.
            return json({
                data: {
                    id: PROJECT, name: 'Test Production', workspace_id: 'ws-1', root_folder_id: 'root',
                },
            });
        }

        const folder = /^\/v4\/accounts\/[^/]+\/folders\/([^/]+)\/children$/.exec(pathname)?.[1];
        if (folder) {
            const pages = CHILDREN[folder] ?? [[]];
            const page = Number(searchParams.get('after') ?? 0);
            const isLast = page >= pages.length - 1;
            return json({
                data: pages[page] ?? [],
                links: { next: isLast ? null : `${pathname}?after=${page + 1}` },
            });
        }

        const commentsOn = /^\/v4\/accounts\/[^/]+\/files\/([^/]+)\/comments$/.exec(pathname)?.[1];
        if (commentsOn) return json({ data: COMMENTS[commentsOn] ?? [], links: { next: null } });

        // One comment, which is the only way to learn a reply's author. Enveloped, like everything.
        const commentId = /^\/v4\/accounts\/[^/]+\/comments\/([^/]+)$/.exec(pathname)?.[1];
        if (commentId) {
            const found = Object.values(COMMENTS).flat()
                .flatMap((c) => [c, ...(c.replies ?? [])])
                .find((c) => c.id === commentId);
            if (!found) throw new Error(`stub has no comment ${commentId}`);
            return json({ data: { ...found, owner: REPLY_AUTHORS[commentId] ?? found.owner ?? null } });
        }

        throw new Error(`stub has no answer for ${pathname}`);
    };
    impl.seen = [];
    return impl;
}

/**
 * Run the pipeline as the service does: the project set, a credential given, the version it builds.
 *
 * @param {Object} [given] - What to change
 * @returns {Promise<Object>} The run's output
 */
const runFrameio = (({
    fetch = stubFetch(), settings = { frameioProjectId: PROJECT }, secrets = { frameio: 'stub-token' }, mappings, schemaVersion = BUILT,
} = {}) => {
    const omcOptions = { schemaVersion, identifierScope: 'movielabs.com', seedNamespace: 'TEST' };
    return runPipeline(
        {
            pipelineId: 'frameio', inputs: [], options: {}, settings, omcOptions, ...(mappings && { mappings }),
        },
        createContext({ secrets, fetch, options: omcOptions }),
    );
});

/**
 * Settle a run on a mocked clock, letting each wait it sets pass at once.
 *
 * @param {Object} t - The test, whose clock is mocked
 * @param {function(): Promise<Object>} start - Starts the run, once the clock is mocked
 * @returns {Promise<Object>} The run's output
 */
async function withoutWaiting(t, start) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let settled = false;
    const running = start();
    const settle = (() => {
        settled = true;
    });
    running.then(settle, settle);
    while (!settled) {
        await new Promise((resolve) => {
            setImmediate(resolve);
        });
        t.mock.timers.runAll();
    }
    return running;
}

/* ------------------------------------------------------------------ one ordinary run */

let out;
let seen;
before(async () => {
    const fetch = stubFetch();
    out = await runFrameio({ fetch });
    ({ seen } = fetch);
});

const entity = ((type, label) => out.omc.find((one) => one.entityType === type && one.label === label));
const frameioColumns = ((one) => one.customData?.find((data) => data.domain === 'Frame.io')?.value ?? {});
const notesOf = ((run, kind) => run.notes.filter((note) => note.kind === kind));
const labelsOf = ((type) => out.omc.filter((one) => one.entityType === type).map((one) => one.label).sort());

test('every file is an Asset and an AssetStructure: both pages, the subfolder and the version stack\'s head', () => {
    assert.deepStrictEqual(labelsOf('Asset'), ['callsheet.pdf', 'cut_v3.mp4', 'notes.xyzzy', 'slate_01.mov']);
    assert.deepStrictEqual(labelsOf('AssetStructure'), labelsOf('Asset'));
});

test('the bundle validates, and no edge in it dangles', () => {
    assert.equal(out.report.validation.valid, true);
    assert.deepStrictEqual(out.report.edgeCheck, { dangling: [], external: {}, malformed: [] });
});

test('each Asset names its AssetStructure', () => {
    const unnamed = labelsOf('Asset').filter((label) => !JSON.stringify(entity('Asset', label))
        .includes(entity('AssetStructure', label).identifier[0].identifierValue));
    assert.deepStrictEqual(unnamed, []);
});

test('a file\'s details are its name, path, extension and media type; its size is in customData', () => {
    const structure = entity('AssetStructure', 'slate_01.mov');
    assert.deepStrictEqual(structure.assetStructureProperties.fileDetails, {
        fileName: 'slate_01.mov', filePath: '/slate_01.mov', fileExtension: '.mov', mediaType: 'video/quicktime',
    });
    assert.equal(frameioColumns(structure).fileSize, 10_485_760);
});

test('a file in a subfolder is at its folder\'s path', () => {
    assert.equal(entity('AssetStructure', 'notes.xyzzy').assetStructureProperties.fileDetails.filePath, '/Day 01/notes.xyzzy');
});

test('the structure type comes from the media type, and one it cannot classify is said', () => {
    const typeOf = ((label) => entity('AssetStructure', label).assetStructureType);
    assert.deepStrictEqual(['slate_01.mov', 'callsheet.pdf', 'notes.xyzzy'].map(typeOf), ['digital.visual.movingImage', 'digital.document', 'digital']);
    assert.deepStrictEqual(notesOf(out, 'unclassifiedMediaType').map((note) => note.where), ['application/x-unheard-of']);
});

test('the Frame.io id is a second identifier, on the Asset only', () => {
    assert.deepStrictEqual(entity('Asset', 'slate_01.mov').identifier[1], { identifierScope: 'frame.io', identifierValue: 'file-a' });
    assert.equal(entity('AssetStructure', 'slate_01.mov').identifier.length, 1);
});

test('no two entities share an identifier', () => {
    const keys = out.omc.flatMap((one) => one.identifier.map((id) => omcIdentifier.idKey(id)));
    assert.deepStrictEqual(keys.filter((key, at) => keys.indexOf(key) !== at), []);
});

test('a second run gives the same entities, byte for byte, annotations not repeated', async () => {
    assert.deepStrictEqual((await runFrameio()).omc, out.omc);
});

test('the project is read from inside its envelope', () => {
    assert.equal(out.report.counts.frameioProject, 'Test Production');
});

test('a child of a type it does not handle is said, by its path', () => {
    assert.deepStrictEqual(notesOf(out, 'unknownChildType').map((note) => note.where), ['/mystery']);
});

test('the only account is read, and the run says which', () => {
    assert.match(notesOf(out, 'accountResolved')[0]?.detail ?? '', /read account acc-1/);
});

test('the walk asks for metadata', () => {
    assert.match(seen.find((url) => url.includes('/folders/root/children')) ?? '', /include=metadata/);
});

test('what a person typed is carried on the Asset, under Frame.io\'s own names, a list as one cell', () => {
    const { Slate, Take, Scene, Comments, Characters } = frameioColumns(entity('Asset', 'slate_01.mov'));
    assert.deepStrictEqual({ Slate, Take, Scene, Comments, Characters }, {
        Slate: '13A', Take: '1', Scene: '13', Comments: 'good one', Characters: 'DANTE; OLIVER',
    });
});

test('what Frame.io measured of the media is carried on the AssetStructure, and only there', () => {
    assert.deepStrictEqual(frameioColumns(entity('AssetStructure', 'slate_01.mov')), { 'fileSize': 10_485_760, 'Video Codec': 'ProRes 422' });
    assert.equal(frameioColumns(entity('Asset', 'slate_01.mov'))['Video Codec'], undefined);
});

test('SlateId is the Slate and the Take, and there is none with only one of them', () => {
    assert.deepStrictEqual(['slate_01.mov', 'cut_v3.mp4'].map((label) => frameioColumns(entity('Asset', label)).SlateId), ['13A-1', undefined]);
});

test('a metadata field named like a structural column is dropped, and said', () => {
    assert.equal(frameioColumns(entity('Asset', 'slate_01.mov')).fileId, 'file-a');
    assert.deepStrictEqual(notesOf(out, 'metadataNameCollision').map((note) => note.where), ['fileId']);
});

test('comments fold into the one Asset as annotations, a reply with its own author, a frame only where pinned', () => {
    assert.deepStrictEqual(entity('Asset', 'slate_01.mov').annotation, [
        { text: 'best so far', author: 'Dana Reviewer', title: '1007' },
        { text: 'agreed', author: 'Sam Editor' },
        { text: 'now best one', author: 'Dana Reviewer', title: '1122' },
    ]);
});

test('only a file with comments is asked for them, and a reply once, for its author', () => {
    const { commentRequests, comments } = out.report.counts;
    assert.deepStrictEqual({ commentRequests, comments }, { commentRequests: 2, comments: 3 });
});

test('with no template the built-in mapping runs, and the run says nothing of a template', () => {
    assert.deepStrictEqual(notesOf(out, 'mappingFromTemplate'), []);
});

test('a template for the files builds them in place of the built-in mapping, the comments keep theirs, and the run says so', async () => {
    // Deliberately minimal, so its output cannot be mistaken for the built-in mapping's.
    const templated = await runFrameio({
        mappings: {
            files: [{
                id: 'e_template-asset', entityType: 'Asset', key: 'fileId', properties: { label: 'fileName' },
            }],
        },
    });
    const plain = 'entityType,identifier,label,schemaVersion';
    assert.deepStrictEqual(templated.omc.map((one) => Object.keys(one).sort().join()), [`annotation,${plain}`, plain, plain, plain]);
    assert.deepStrictEqual(notesOf(templated, 'mappingFromTemplate').map((note) => note.where), ['files']);
});

test('a throttled request is retried after its wait, said, and the run ends as if it had not been', async (t) => {
    const throttled = await withoutWaiting(t, () => runFrameio({ fetch: stubFetch({ throttleOn: 2 }) }));
    assert.deepStrictEqual(throttled.omc, out.omc);
    assert.match(notesOf(throttled, 'retried')[0]?.detail ?? '', /HTTP 429 — waiting \d+s \(1\/4\)/);
});

/** [case, retry-after, attempt, the wait in ms] */
const WAITS = [
    ['the server\'s advice is taken', '3', 1, 3000],
    ['a zero is no advice, so the first step', '0', 1, 1000],
    ['with no advice, the step doubles each attempt', null, 3, 4000],
    ['a date is no advice either', 'Wed, 21 Oct 2026 07:28:00 GMT', 2, 2000],
    ['however long the server asks for, at most 30 seconds', '600', 1, 30_000],
];

for (const [name, retryAfter, attempt, wanted] of WAITS) {
    test(`a retry's wait: ${name}`, () => {
        const headers = new Headers(retryAfter === null ? {} : { 'retry-after': retryAfter });
        assert.equal(backoffFor({ headers }, attempt), wanted);
    });
}

/** [case, what the run is given, why it is refused] */
const REFUSALS = [
    ['no project, naming the setting', { settings: {} }, /No Frame\.io project configured\. Add a project setting "frameioProjectId"/],
    ['no credential, naming it', { secrets: {} }, /No secret named "frameio"/],
    ['a schema version it does not build', { schemaVersion: UNBUILT }, /schemaVersionNotSupported/],
    ['an ambiguous account, naming the setting and the candidates', {
        fetch: stubFetch({ accounts: [{ id: 'acc-1', display_name: 'One' }, { id: 'acc-2', display_name: 'Two' }] }),
    }, /more than one account[\s\S]*"frameioAccountId"[\s\S]*acc-1 {2}One\n {2}acc-2 {2}Two/],
];

for (const [name, given, why] of REFUSALS) {
    test(`refuses a run with ${name}`, async () => {
        await assert.rejects(runFrameio(given), why);
    });
}
