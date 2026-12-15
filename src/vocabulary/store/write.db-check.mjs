/**
 * What every vocabulary write does to the store: terms, arrangements, forks, views, facets, bulk
 * changes and replacing one term with another, and the history each leaves (ADR-0006, types 2 and 5).
 * The scenarios share one database and run in order; each makes the terms it works on, and later
 * ones reuse the terms and views earlier ones left.
 */

import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { checkDatabase } from '../../../tools/db/checkDatabase.mjs';
import { resolveView } from '../resolve.js';

import { bulkUpdate } from './bulk.js';
import { VOCAB_FACETS, VOCAB_HISTORY, VOCAB_TERMS, VOCAB_VIEWS, vocabCollection } from './collections.js';
import { mintTermIds } from './ids.js';
import { missingMembership, settleMembership, termsShownBy } from './membership.js';
import { normaliseTerm } from './normalise.js';
import { replaceWith } from './replaceWith.js';
import { vocabularyWrite } from './vocabularyWrite.js';
import {
    arrangeSubtree,
    createFork,
    createTerms,
    createView,
    deleteFork,
    deleteTableConfig,
    deleteTerm,
    deleteView,
    movePlacement,
    renameArrangement,
    replaceTerm,
    saveFacet,
    saveTableConfig,
    saveView,
    unarrangeSubtree,
} from './write.js';

const ACTOR = 'write.db-check';

const named = ((value) => ({ label: [{ value, language: 'en', labelType: 'pref' }], definition: { en: `${value}.` } }));
const term = ((id) => vocabCollection(VOCAB_TERMS).findOne({ _id: id }));
const view = ((id) => vocabCollection(VOCAB_VIEWS).findOne({ _id: id }));
const rows = ((members) => (members ?? []).map((row) => [row.mid, row.term, row.parent ?? null, row.arrangement ?? null]));
const historyOf = ((id) => vocabCollection(VOCAB_HISTORY).find({ recordId: id }).sort({ at: 1, _id: 1 }).toArray());
const memberOf = (async (id) => (await term(id)).dictionary ?? []);
/** Assert that a write is refused as invalid, for the reason `why`. */
const refused = ((promise, why, label) => assert.rejects(promise, { name: 'ValidationError', message: why }, label));

/** Fresh terms, by name. */
const make = (async (...names) => {
    const { terms } = await createTerms(names.map(named), ACTOR);
    return Object.fromEntries(terms.map((one, at) => [names[at], one._id]));
});

const { vocabulary, close } = await checkDatabase();
after(close);

const failPoint = ((mode, data) => vocabulary.client.db('admin').command({ configureFailPoint: 'failCommand', mode, ...(data ? { data } : {}) }));
let firedBefore = 0;
/** Fail the next `commitTransaction` as transient, so the driver reruns the transaction's body. */
const failNextCommit = (async () => {
    firedBefore = (await failPoint({ times: 1 }, { failCommands: ['commitTransaction'], errorCode: 251, errorLabels: ['TransientTransactionError'] })).count;
});
/** Turn the failpoint off, answering how many times it fired since it was armed; its count is cumulative. */
const failuresSince = (async () => (await failPoint('off')).count - firedBefore);

let ids;
let kitView;
let other;
let unit;
let dict;
let dictView;
let dictionaryFacet;

test('creating terms mints ids in order, proposed and stamped, with one batch of history; a missing link or label is refused', async () => {
    const { terms: created, warnings } = await createTerms([named('Camera'), named('Lens')], ACTOR);
    assert.deepStrictEqual([created.map((one) => one._id), created[0].status, created[0].modifiedBy, warnings], [['mlv:c-000001', 'mlv:c-000002'], 'proposed', ACTOR, []]);
    const history = await vocabCollection(VOCAB_HISTORY).find({ recordId: { $in: created.map((one) => one._id) } }).toArray();
    assert.deepStrictEqual([history.map((entry) => entry.op), new Set(history.map((entry) => entry.batch)).size], [['create', 'create'], 1], 'a create entry each, in one batch');
    assert.equal((await createTerms([named('Camera')], ACTOR)).warnings.length, 1, 'a taken name is created, with a warning');
    await refused(createTerms([{ ...named('Rig'), link: [{ linkType: 'closeMatch', term: 'mlv:c-0fffff' }] }], ACTOR), /These terms do not exist: mlv:c-0fffff/, 'a link to a term that does not exist');
    await refused(createTerms([{ definition: { en: 'x' } }], ACTOR), /must have a preferred label/, 'a term with no label');
});

test('a replace lands, answers with the term, stores no empty arrangement, and records what changed', async () => {
    const camera = await term('mlv:c-000001');
    const { term: answered } = await replaceTerm(camera._id, { ...camera, ...named('Cine Camera'), member: [] }, ACTOR, camera.modified);
    const now = await term(camera._id);
    assert.deepStrictEqual([now.label[0].value, 'member' in now, answered._id, (await historyOf(camera._id)).at(-1).changed.includes('label')], ['Cine Camera', false, camera._id, true]);
});

test('arranging a subtree moves the rows under a term onto it, and reverting gives them back, hide keys following', async () => {
    ids = await make('Kit', 'Body', 'Mount', 'Grip');
    kitView = await createView({
        ...named('Kit View'),
        member: [
            { mid: 'm1', term: ids.Kit },
            { mid: 'm2', term: ids.Body, parent: 'm1' },
            { mid: 'm3', term: ids.Mount, parent: 'm2' },
            { mid: 'm4', term: ids.Grip },
        ],
        arrange: { hide: ['view:kit-view/m2'] },
    }, ACTOR);
    assert.equal(kitView._id, 'view:kit-view', 'a view is minted its id from its name');
    const arranged = await arrangeSubtree(kitView._id, 'm1', ACTOR);
    assert.deepStrictEqual(
        [rows((await term(ids.Kit)).member), rows((await view(kitView._id)).member), (await view(kitView._id)).arrange.hide, arranged.moved],
        [[['m2', ids.Body, null, null], ['m3', ids.Mount, 'm2', null]], [['m1', ids.Kit, null, null], ['m4', ids.Grip, null, null]], [`${ids.Kit}/m2`], 2],
        'arranged',
    );
    await unarrangeSubtree(kitView._id, 'm1', ACTOR);
    assert.deepStrictEqual(
        [rows((await view(kitView._id)).member), 'member' in (await term(ids.Kit)), (await view(kitView._id)).arrange.hide],
        [[['m1', ids.Kit, null, null], ['m2', ids.Body, 'm1', null], ['m3', ids.Mount, 'm2', null], ['m4', ids.Grip, null, null]], false, ['view:kit-view/m2']],
        'reverted',
    );
});

test('a placement moves within a container or across, keeping its branch\'s shape and every mid unique; never into itself', async () => {
    await movePlacement({ fromId: kitView._id, mid: 'm2', toId: kitView._id, toParent: 'm4' }, ACTOR);
    assert.deepStrictEqual(rows((await view(kitView._id)).member), [['m1', ids.Kit, null, null], ['m4', ids.Grip, null, null], ['m2', ids.Body, 'm4', null], ['m3', ids.Mount, 'm2', null]], 'within');
    other = await createView({ ...named('Other View'), member: [{ mid: 'm2', term: ids.Kit }] }, ACTOR);
    const across = await movePlacement({ fromId: kitView._id, mid: 'm2', toId: other._id, toParent: 'm2' }, ACTOR);
    const landed = (await view(other._id)).member;
    const bodyRow = landed.find((row) => row.term === ids.Body);
    const mountRow = landed.find((row) => row.term === ids.Mount);
    assert.deepStrictEqual(
        [across.mid !== 'm2', across.mid, new Set(landed.map((row) => row.mid)).size, [bodyRow.parent, mountRow.parent]],
        [true, bodyRow.mid, landed.length, ['m2', bodyRow.mid]],
        'across, a colliding mid reminted',
    );
    assert.deepStrictEqual([rows((await view(kitView._id)).member), (await view(kitView._id)).arrange.hide],
        [[['m1', ids.Kit, null, null], ['m4', ids.Grip, null, null]], [`${other._id}/${bodyRow.mid}`]], 'the source loses it, its hide key following');
    await refused(movePlacement({ fromId: other._id, mid: 'm2', toId: other._id, toParent: bodyRow.mid }, ACTOR), /That would move it inside itself/);
});

test('a fork copies the default arrangement or none, takes the next id, is renamed in place, and is deleted while placed only when forced', async () => {
    await replaceTerm(ids.Grip, { ...(await term(ids.Grip)), member: [{ mid: 'm1', term: ids.Mount }] }, ACTOR);
    const { fork } = await createFork(ids.Grip, { name: 'Compact' }, ACTOR);
    assert.deepStrictEqual([rows(fork.member), fork.id, (await createFork(ids.Grip, { name: 'Bare', empty: true }, ACTOR)).fork.member], [[['m1', ids.Mount, null, null]], 'f1', []]);
    await refused(createFork(ids.Grip, { name: 'Compact' }, ACTOR), /already has an arrangement called "Compact"/, 'a taken name');
    await renameArrangement(ids.Grip, 'f1', 'Small', ACTOR);
    assert.deepStrictEqual((await term(ids.Grip)).fork.map((one) => one.name), ['Small', 'Bare'], 'renamed');
    const placing = await view(kitView._id);
    await saveView(kitView._id, { ...placing, member: placing.member.map((row) => (row.mid === 'm4' ? { ...row, arrangement: 'f1' } : row)) }, ACTOR);
    await refused(deleteFork(ids.Grip, 'f1', false, ACTOR), /1 placement\(s\) still bring this fork/, 'still placed');
    assert.equal((await deleteFork(ids.Grip, 'f1', true, ACTOR)).placements, 1, 'forced, it says how many placements brought it');
    assert.deepStrictEqual(rows((await view(kitView._id)).member).find((row) => row[0] === 'm4'), ['m4', ids.Grip, null, 'none'], 'and that row now declines an arrangement');
});

test('a view refuses a term that does not exist, holds a table configuration of its own, and is deleted leaving its terms', async () => {
    await refused(saveView('view:nowhere', { ...named('Nowhere'), member: [{ mid: 'm1', term: 'mlv:c-0fffff' }] }, ACTOR), /These terms do not exist: mlv:c-0fffff/);
    await saveTableConfig(kitView._id, { columns: [{ source: 'id' }] }, ACTOR);
    assert.equal((await view(kitView._id)).table.columns.length, 1, 'a table configuration set');
    await deleteTableConfig(kitView._id, ACTOR);
    assert.deepStrictEqual(['table' in (await view(kitView._id)), (await historyOf(kitView._id)).filter((entry) => entry.changed.includes('table')).length], [false, 2], 'and taken off, each with history');
    assert.equal((await deleteView(other._id, ACTOR)).attached, 3, 'deleting a view says what it attached');
    assert.deepStrictEqual([await view(other._id), Boolean(await term(ids.Kit))], [null, true]);
});

test('a term in use is deleted only when forced, taken from every arrangement, fork, view and link in one batch', async () => {
    const del = await make('Doomed', 'Child', 'Holder', 'Linker');
    await replaceTerm(del.Holder, {
        ...(await term(del.Holder)),
        member: [{ mid: 'm1', term: del.Doomed }, { mid: 'm2', term: del.Child, parent: 'm1' }],
        fork: [{ id: 'f1', name: 'Alt', member: [{ mid: 'm1', term: del.Doomed }] }],
    }, ACTOR);
    await replaceTerm(del.Linker, { ...(await term(del.Linker)), link: [{ linkType: 'closeMatch', term: del.Doomed }] }, ACTOR);
    await saveView('view:doomed', { ...named('Doomed View'), member: [{ mid: 'm1', term: del.Doomed }] }, ACTOR);
    await refused(deleteTerm(del.Doomed, false, ACTOR), /This term is placed in 1 collection: .*Pass force=true/, 'unforced');
    const gone = await deleteTerm(del.Doomed, true, ACTOR);
    assert.deepStrictEqual([gone.deleted, [...gone.removedFrom].sort()], [true, [del.Holder, 'view:doomed'].sort()], 'forced, naming every container');
    const holder = await term(del.Holder);
    assert.deepStrictEqual(
        [rows(holder.member), holder.fork[0].member, (await view('view:doomed')).member, (await term(del.Linker)).link ?? []],
        [[['m2', del.Child, null, null]], [], [], []],
        'gone from the arrangement, orphans promoted, from forks, views and links',
    );
    const batch = (await historyOf(del.Doomed)).at(-1).batch;
    assert.deepStrictEqual([...new Set((await vocabCollection(VOCAB_HISTORY).find({ batch }).toArray()).map((entry) => entry.recordId))].sort(),
        [del.Doomed, del.Holder, del.Linker, 'view:doomed'].sort(), 'every document changed shares its batch');

    const labelTypes = await vocabCollection(VOCAB_FACETS).findOne({ appliesTo: 'label' });
    await replaceTerm(del.Child, { ...(await term(del.Child)), label: [...(await term(del.Child)).label, { value: 'Kid', language: 'en', labelType: 'alternate' }] }, ACTOR);
    const withoutAlternate = { ...labelTypes, values: labelTypes.values.filter((value) => value[labelTypes.key] !== 'alternate') };
    await refused(saveFacet(labelTypes._id, withoutAlternate, ACTOR), /1 term\(s\) still use alternate/, 'a facet value terms still carry');
    assert.equal((await saveFacet(labelTypes._id, withoutAlternate, ACTOR, true)).warnings.length, 1, 'forced, it is removed with a warning');
    await saveFacet(labelTypes._id, labelTypes, ACTOR);
});

test('a bulk change dry run says what would change and changes nothing; applied, every term changes', async () => {
    const bulk = await make('Bulk One', 'Bulk Two');
    const dry = await bulkUpdate({ ids: [bulk['Bulk One'], bulk['Bulk Two'], 'mlv:c-0fffff'], op: 'setStatus', status: 'review', dryRun: true }, ACTOR);
    assert.deepStrictEqual([dry.changed, dry.missing, dry.applied, (await term(bulk['Bulk One'])).status], [2, ['mlv:c-0fffff'], false, 'proposed']);
    const applied = await bulkUpdate({ ids: [bulk['Bulk One'], bulk['Bulk Two']], op: 'setStatus', status: 'review' }, ACTOR);
    assert.deepStrictEqual([applied.changed, (await term(bulk['Bulk Two'])).status], [2, 'review']);
});

test('replacing one term with another moves its placements and links, keeps its name as an alternate label, or deprecates it', async () => {
    const swap = await make('Old Name', 'New Name', 'Swap Holder', 'Swap Linker');
    await replaceTerm(swap['Swap Holder'], { ...(await term(swap['Swap Holder'])), member: [{ mid: 'm1', term: swap['Old Name'] }] }, ACTOR);
    await replaceTerm(swap['Swap Linker'], { ...(await term(swap['Swap Linker'])), link: [{ linkType: 'closeMatch', term: swap['Old Name'] }] }, ACTOR);
    const preview = await replaceWith(swap['Old Name'], swap['New Name'], ACTOR, { dryRun: true });
    assert.deepStrictEqual([preview.placements, preview.links, Boolean(await term(swap['Old Name']))], [1, 1, true], 'a dry run counts and changes nothing');
    await replaceWith(swap['Old Name'], swap['New Name'], ACTOR);
    assert.deepStrictEqual([
        rows((await term(swap['Swap Holder'])).member),
        (await term(swap['Swap Linker'])).link.map((one) => one.term),
        (await term(swap['New Name'])).label.map((one) => [one.value, one.labelType]),
        await term(swap['Old Name']),
    ], [[['m1', swap['New Name'], null, null]], [swap['New Name']], [['New Name', 'pref'], ['Old Name', 'alternate']], null]);
    const deprecate = await make('Retire', 'Successor');
    await replaceWith(deprecate.Retire, deprecate.Successor, ACTOR, { remove: 'deprecate', copyLabels: false });
    const retired = await term(deprecate.Retire);
    assert.deepStrictEqual([retired.status, retired.link], ['deprecated', [{ linkType: 'replacedBy', term: deprecate.Successor }]], 'deprecated, replaced by the kept term');
});

test('a unit of work commits whole or not at all, composes changes to one record, and under skip lands all but the stale', async () => {
    unit = await make('Unit A', 'Unit B');
    const both = vocabularyWrite(ACTOR);
    await both.change('term', unit['Unit A'], (doc) => ({ ...doc, status: 'review' }));
    await both.change('term', unit['Unit B'], (doc) => ({ ...doc, status: 'review' }));
    await vocabCollection(VOCAB_TERMS).updateOne({ _id: unit['Unit B'] }, { $set: { modified: '2099-01-01T00:00:00.000Z', modifiedBy: 'someone else' } });
    await assert.rejects(both.commit(), { name: 'ConflictError', message: /changed by someone else/ }, 'one stale record refuses the commit');
    assert.deepStrictEqual([(await term(unit['Unit A'])).status, (await historyOf(unit['Unit A'])).length], ['proposed', 1], 'writing none of the others, and no history');

    const composed = vocabularyWrite(ACTOR);
    await composed.change('term', unit['Unit A'], (doc) => ({ ...doc, status: 'review' }));
    await composed.change('term', unit['Unit A'], (doc) => ({ ...doc, note: [{ value: 'Checked.', language: 'en', noteType: 'editorial' }] }));
    assert.equal((await composed.read('term', unit['Unit A'])).status, 'review', 'a read sees the write\'s own earlier change');
    await composed.commit();
    const now = await term(unit['Unit A']);
    assert.deepStrictEqual([now.status, now.note.length, (await historyOf(unit['Unit A'])).length], ['review', 1, 2], 'two changes compose, as one history entry');

    const skipping = await make('Skip One', 'Skip Two');
    const before = await term(skipping['Skip Two']);
    await vocabCollection(VOCAB_TERMS).updateOne({ _id: skipping['Skip Two'] }, { $set: { modified: '2099-01-01T00:00:00.000Z' } });
    const skipped = vocabularyWrite(ACTOR, { onConflict: 'skip' });
    await skipped.put('term', { ...(await term(skipping['Skip One'])), status: 'review' });
    await skipped.expect('term', before._id, before.modified);
    await skipped.put('term', { ...before, status: 'review' });
    assert.deepStrictEqual((await skipped.commit()).conflicts, [skipping['Skip Two']], 'under skip, a stale record is reported');
    assert.deepStrictEqual([(await term(skipping['Skip One'])).status, (await term(skipping['Skip Two'])).status], ['review', 'proposed'], 'and the rest land');
});

test('a write is refused only for a problem it brings in', async () => {
    const legacy = {
        ...named('Legacy'), _id: 'mlv:c-0aaaaa', status: 'proposed', label: [{ value: 'Legacy', language: 'en', labelType: 'pref' }, { value: 'Old', language: 'en', labelType: 'retired-kind' }],
    };
    await vocabCollection(VOCAB_TERMS).insertOne(legacy);
    const { term: edited } = await replaceTerm(legacy._id, { ...legacy, status: 'review' }, ACTOR);
    assert.equal(edited.status, 'review', 'a term carrying a problem already can still be edited');
    await refused(replaceTerm(legacy._id, { ...edited, link: [{ linkType: 'not-a-link-kind', term: unit['Unit A'] }] }, ACTOR), /"not-a-link-kind" is not a known kind of link/, 'a problem the edit brings in');
    const dangling = vocabularyWrite(ACTOR);
    await dangling.remove('term', unit['Unit A']);
    await replaceTerm(unit['Unit B'], { ...(await term(unit['Unit B'])), link: [{ linkType: 'closeMatch', term: unit['Unit A'] }] }, ACTOR);
    await refused(dangling.commit(), /still places or links a term this deletes/, 'deleting a term something outside the write still links');
    assert.ok(await term(unit['Unit A']), 'and the term stays');
});

test('Dictionary membership is settled before a write returns, by what the view reaches, and kept in history', async () => {
    dictionaryFacet = await vocabCollection(VOCAB_FACETS).findOne({ appliesTo: 'dictionary' });
    await saveFacet(dictionaryFacet._id, { ...dictionaryFacet, values: [{ dictionary: 'kit', label: { en: 'Kit' } }] }, ACTOR);
    dict = await make('Dict Head', 'Dict Child', 'Dict Grandchild', 'Dict Fork Only', 'Dict Loose');
    await replaceTerm(dict['Dict Head'], {
        ...(await term(dict['Dict Head'])),
        member: [{ mid: 'm1', term: dict['Dict Child'] }],
        fork: [{ id: 'f1', name: 'Other', member: [{ mid: 'm1', term: dict['Dict Fork Only'] }] }],
    }, ACTOR);
    await replaceTerm(dict['Dict Child'], { ...(await term(dict['Dict Child'])), member: [{ mid: 'm1', term: dict['Dict Grandchild'] }] }, ACTOR);
    const loose = await term(dict['Dict Loose']);

    dictView = await createView({ ...named('Dict View'), dictionary: 'kit', member: [{ mid: 'm1', term: dict['Dict Head'] }] }, ACTOR);
    assert.deepStrictEqual(
        await Promise.all(['Dict Head', 'Dict Child', 'Dict Grandchild', 'Dict Fork Only'].map((name) => memberOf(dict[name]))),
        [['kit'], ['kit'], ['kit'], []],
        'a term the new view reaches through arrangements is a member; one only an unused fork holds is not',
    );
    const joined = await historyOf(dict['Dict Grandchild']);
    assert.deepStrictEqual(
        [(await term(dict['Dict Grandchild'])).modified, joined.at(-1).changed, joined.at(-1).batch],
        [joined.at(-2).after.modified, ['dictionary'], (await historyOf(dictView._id)).at(-1).batch],
        'joining leaves the stamp alone, and is kept in history in the write\'s batch',
    );

    await movePlacement({ fromId: dictView._id, mid: 'm1', toId: dictView._id, toParent: null }, ACTOR);
    await saveView(dictView._id, { ...(await view(dictView._id)), member: [...(await view(dictView._id)).member, { mid: 'm2', term: dict['Dict Loose'] }] }, ACTOR);
    assert.deepStrictEqual(await memberOf(dict['Dict Loose']), ['kit'], 'placing a term adds it at once');
    await replaceTerm(dict['Dict Loose'], { ...loose, ...named('Dict Loose Renamed') }, ACTOR, loose.modified);
    assert.deepStrictEqual(await memberOf(dict['Dict Loose']), ['kit'], 'an editor saving a copy read before it joined keeps the membership');

    await vocabCollection(VOCAB_TERMS).updateOne({ _id: dict['Dict Child'] }, { $set: { dictionary: [] } });
    assert.deepStrictEqual(await missingMembership(), [{ dictionary: 'kit', terms: [dict['Dict Child']] }], 'membership lost around the write module is reported');
    assert.deepStrictEqual([(await settleMembership(ACTOR)).added, await memberOf(dict['Dict Child']), await missingMembership()], [1, ['kit'], []], 'and settling writes it back');
});

test('what a view reaches is what the resolver reaches', async () => {
    await saveView(dictView._id, {
        ...(await view(dictView._id)),
        member: [
            { mid: 'm1', term: dict['Dict Head'], arrangement: 'f1' },
            { mid: 'm2', term: dict['Dict Child'], arrangement: 'none' },
        ],
        arrange: { hide: [`${dictView._id}/m1`] },
    }, ACTOR);
    await vocabCollection(VOCAB_VIEWS).updateOne({ _id: dictView._id }, { $push: { member: { mid: 'm3', term: dict['Dict Loose'], parent: 'm9' } } });
    const views = await vocabCollection(VOCAB_VIEWS).find({}).toArray();
    assert.ok(views.length > 1, 'there are views to compare');
    const differing = [];
    for (const one of views) {
        const reached = [...(await resolveView({ viewId: one._id })).reached].sort();
        if (JSON.stringify((await termsShownBy(one._id)).sort()) !== JSON.stringify(reached)) differing.push(one._id);
    }
    assert.deepStrictEqual(differing, []);
    assert.deepStrictEqual((await termsShownBy(dictView._id)).sort(), [dict['Dict Head'], dict['Dict Child'], dict['Dict Fork Only']].sort(),
        'a fork brings its own rows, \'none\' brings none, and an orphaned row reaches nothing');
});

test('a transaction the driver retries lands once, from the write as prepared', async () => {
    const { 'Retry Term': retryId } = await make('Retry Term');
    const entriesBefore = [(await historyOf(retryId)).length, (await historyOf(dictView._id)).length];
    const retried = vocabularyWrite(ACTOR);
    await retried.change('term', retryId, (was) => ({ ...was, ...named('Retry Term Renamed') }));
    await retried.change('view', dictView._id, (was) => ({ ...was, member: [...was.member, { mid: 'm4', term: retryId }] }));
    await failNextCommit();
    const outcome = await retried.commit();
    assert.equal(await failuresSince(), 1, 'the commit was retried');
    assert.deepStrictEqual(
        [await memberOf(retryId), outcome.joined.includes(retryId), [(await historyOf(retryId)).length, (await historyOf(dictView._id)).length], (await historyOf(retryId)).at(-1).changed.sort()],
        [['kit'], true, entriesBefore.map((count) => count + 1), ['definition', 'dictionary', 'label']],
        'a placed term joins once, is reported, and each record has one history entry for the write',
    );

    const facetNow = await vocabCollection(VOCAB_FACETS).findOne({ _id: dictionaryFacet._id });
    await saveFacet(facetNow._id, { ...facetNow, values: [...facetNow.values, { dictionary: 'kit2', label: { en: 'Kit 2' } }] }, ACTOR);
    const { 'Retry Parent': parentId } = await make('Retry Parent');
    const parentView = await createView({ ...named('Retry View'), dictionary: 'kit2', member: [{ mid: 'm1', term: parentId }] }, ACTOR);
    const [childId] = await mintTermIds(1);
    const placed = vocabularyWrite(ACTOR);
    placed.create('term', normaliseTerm({
        status: 'proposed', label: [], note: [], example: [], definition: {}, ...named('Retry Child'), _id: childId,
    }));
    await placed.change('term', parentId, (was) => ({ ...was, member: [{ mid: 'm1', term: childId }] }));
    let attempts = 0;
    await failNextCommit();
    await placed.commit({
        alongside: async () => {
            attempts += 1;
            // Between the two attempts, outside the transaction, the view stops placing the parent.
            if (attempts === 1) await vocabCollection(VOCAB_VIEWS).updateOne({ _id: parentView._id }, { $set: { member: [] } });
        },
    });
    assert.deepStrictEqual([attempts, await failuresSince(), await memberOf(childId)], [2, 1, []], 'the body runs again, and a term the view no longer reaches does not join');
});
