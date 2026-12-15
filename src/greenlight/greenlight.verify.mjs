/**
 * The Greenlight submissions: who may use them, and what the store and the controllers do with a
 * block of JSON from posting to publishing (ADR-0006, types 1, 2 and 10). The controllers are
 * called with a request that has already passed the token check, and the queue sender is a stub.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import config from '../config.js';
import {
    createSubmissionController, listSubmissionsController, publishSubmissionController,
} from '../controllers/greenlight/greenlight-controller.js';

import { greenlightGroupPattern, organisationsOf, parseGroup } from './access.js';
import { useSender } from './publish.js';
import { workflowMessage } from './queue.js';
import { addSubmission, listSubmissions, takeSubmission } from './submissionStore.js';

// The sender records what it was handed, or fails when told to.
const sent = [];
let failNext = false;
useSender(async (message) => {
    if (failNext) {
        failNext = false;
        throw new Error('queue unreachable');
    }
    sent.push(message);
    return `msg-${sent.length}`;
});

Object.keys(config.GREENLIGHT_CLIENTS).forEach((id) => Reflect.deleteProperty(config.GREENLIGHT_CLIENTS, id));
Object.assign(config.GREENLIGHT_CLIENTS, {
    'client-greenlight': { organisation: 'greenlight', name: 'Greenlight service' },
    'client-konsol': { organisation: 'konsol', name: 'Konsol pipeline' },
});

/** A person, in the given groups. */
const person = ((sub, groups) => ({ tokenKind: 'user', user: { sub, 'username': sub, 'cognito:groups': groups } }));
/** A machine client, by its client id. */
const client = ((clientId) => ({ tokenKind: 'machine', user: { sub: clientId, client_id: clientId, scope: config.GREENLIGHT_SCOPE } }));
const request = ((caller, {
    body, params = {}, query = {}, json = true,
} = {}) => ({
    ...caller, headers: {}, body, params, query, is: (type) => json && type === 'application/json',
}));

/** Run a controller; resolves to `{ status, body }`, or `{ error }` when it called `next(err)`. */
async function call(controller, req) {
    const outcome = {};
    const res = {
        status: ((code) => Object.assign(outcome, { status: code }) && res),
        json: ((body) => Object.assign(outcome, { body }) && res),
    };
    await controller(req, res, (err) => Object.assign(outcome, { error: err }));
    return outcome;
}
const post = ((caller, body, query) => call(createSubmissionController, request(caller, { body, query })));
const listFor = (async (caller) => (await call(listSubmissionsController, request(caller))).body.data);
const publish = ((caller, id) => call(publishSubmissionController, request(caller, { params: { id } })));

const alice = person('sub-alice', ['greenlight']);
const amy = person('sub-amy', ['greenlight:approve,view', 'labkoat:admin']);
const kim = person('sub-kim', ['konsol']);
const both = person('sub-bo', ['greenlight', 'konsol:x']);
const lab = person('sub-lab', ['labkoat', 'labkoat:greenlight']);
const konsolPipeline = client('client-konsol');
const block = ((n) => ({ shot: n, takes: [1, 2, 3] }));

// ---- who may use them ----

const gate = greenlightGroupPattern();
const RULES = [
    ['a bare group name is an organisation', () => parseGroup('greenlight'), { organisation: 'greenlight', permissions: [] }],
    ['permissions follow the colon', () => parseGroup('labkoat:task.reshoot,task.task3'), { organisation: 'labkoat', permissions: ['task.reshoot', 'task.task3'] }],
    ['a group in an organisation a client is configured for opens the routes',
        () => ['greenlight', 'greenlight:approve', 'greenlight:a,b', 'konsol'].filter((group) => !gate.test(group)), []],
    ['no other group does', () => ['labkoat', 'labkoat:greenlight', 'labkoat:admin', 'greenlight-admin', 'xgreenlight', ':greenlight'].filter((group) => gate.test(group)), []],
    ['a bare greenlight is greenlight', () => organisationsOf(alice), ['greenlight']],
    ['permissions do not change the organisation', () => organisationsOf(amy), ['greenlight']],
    ['two Greenlight organisations are both', () => organisationsOf(both), ['greenlight', 'konsol']],
    ['an organisation without a client is none', () => organisationsOf(lab), []],
    ['a configured client is its organisation', () => organisationsOf(konsolPipeline), ['konsol']],
    ['an unconfigured client is none', () => organisationsOf(client('client-unknown')), []],
    ['the workflow message wraps the posted JSON in the header', () => workflowMessage({ id: 'job-9', data: block(7) }), {
        header: {
            headerVersion: '0.1',
            messageSchema: 'http://movielabs.com/greenlight.json',
            messageType: 'greenlight.workflow-start',
            messageTypeVersion: '0.1',
        },
        body: { contents: { pullData: block(7) } },
    }],
];
for (const [name, got, wanted] of RULES) test(name, () => assert.deepStrictEqual(got(), wanted));

const REFUSED = [
    ['an empty object', () => post(alice, {}), 400],
    ['an empty array', () => post(alice, []), 400],
    ['a body that is not JSON', () => call(createSubmissionController, request(alice, { body: 'x', json: false })), 415],
    ['a caller in two organisations naming neither', () => post(both, block(3)), 400],
    ['naming an organisation the caller is not in', () => post(alice, block(3), { organisation: 'konsol' }), 403],
    ['a labkoat member', () => post(lab, block(3)), 403],
    ['an unconfigured client', () => post(client('client-unknown'), block(3)), 403],
];
for (const [name, posted, status] of REFUSED) test(`a post is refused: ${name}`, async () => assert.equal((await posted()).error?.status, status));

// ---- from posting to publishing ----

test('each block posted is a submission of one organisation, listed to it, and published once by anyone in it', async () => {
    const first = await post(alice, block(1));
    const second = await post(alice, block(2));
    assert.deepStrictEqual([first.status, first.body.data.organisation, first.body.data.id === second.body.data.id], [201, 'greenlight', false], 'a post is its own submission');
    assert.match(first.body.data.id, /^[0-9a-f-]{36}$/);
    assert.equal((await post(both, block(3), { organisation: 'konsol' })).body.data.organisation, 'konsol', 'a caller in two posts for the one named');
    assert.equal((await post(konsolPipeline, block(4))).body.data.organisation, 'konsol', 'a client posts for its organisation');

    const listed = await listFor(amy);
    assert.deepStrictEqual([listed.map((one) => one.data.shot), listed[0].submittedBy], [[1, 2], 'sub-alice'], 'listed oldest first, with who posted');
    const konsolJobs = await listFor(kim);
    assert.deepStrictEqual([konsolJobs.map((one) => one.data.shot), konsolJobs[1].submittedBy], [[3, 4], 'Konsol pipeline'], 'a client\'s posted under its name');
    assert.deepStrictEqual([await listFor(lab), (await listFor(both)).length], [[], 4], 'none to a labkoat member, both to a caller in two');

    assert.equal((await publish(kim, first.body.data.id)).error?.status, 404, 'another organisation\'s id is not found');
    const published = await publish(amy, first.body.data.id);
    const { publishedAt, ...answer } = published.body.data;
    assert.deepStrictEqual([published.status, answer, typeof publishedAt], [200, { id: first.body.data.id, messageId: 'msg-1' }, 'string'], 'anyone in it publishes');
    assert.deepStrictEqual([sent[0].submission.data, sent[0].submission.id, sent[0].approvedBy], [block(1), first.body.data.id, 'sub-amy'], 'the posted JSON is sent, with its id and approver');
    assert.deepStrictEqual(listSubmissions(['greenlight']).map((one) => one.data.shot), [2], 'and it is gone');
    assert.equal((await publish(alice, first.body.data.id)).error?.status, 404, 'so publishing it twice is not found');

    failNext = true;
    assert.equal((await publish(alice, second.body.data.id)).error?.message, 'queue unreachable', 'a failed send is an error');
    assert.deepStrictEqual(listSubmissions(['greenlight']).map((one) => [one.id, one.submittedBy]), [[second.body.data.id, 'sub-alice']], 'and the submission stays as it was');
});

test('an expired submission is neither listed nor taken', (t) => {
    const stale = addSubmission({ organisation: 'carol-co', submittedBy: 'carol', data: block(9) });
    const now = Date.now();
    t.mock.method(Date, 'now', () => now + config.GREENLIGHT_TTL_MS + 1);
    assert.deepStrictEqual([listSubmissions(['carol-co']), takeSubmission({ organisations: ['carol-co'], id: stale.id })], [[], null]);
});

test('an organisation at the cap is refused another submission, and another organisation is not', () => {
    Array.from({ length: config.GREENLIGHT_MAX_PER_ORGANISATION }, (_, at) => addSubmission({ organisation: 'dave-co', submittedBy: 'dave', data: block(at) }));
    assert.equal(addSubmission({ organisation: 'dave-co', submittedBy: 'dave', data: block(0) }), null);
    assert.notEqual(addSubmission({ organisation: 'erin-co', submittedBy: 'erin', data: block(0) }), null);
});
