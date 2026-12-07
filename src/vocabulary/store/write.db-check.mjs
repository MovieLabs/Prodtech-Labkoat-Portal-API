/**
 * Check what every vocabulary write does to the store: terms, arrangements, forks, views, facets,
 * bulk changes and replacing one term with another, and the history each leaves.
 *
 * `npm run check:db`. Throws on failure; prints a summary on success.
 */

import { checkDatabase } from '../../../tools/db/checkDatabase.mjs';
import { checks } from '../../../tools/db/checks.mjs';
import { ConflictError, ValidationError } from '../../concurrency.js';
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

const { is, thrown, passed } = checks('write.db-check');

const named = ((value) => ({ label: [{ value, language: 'en', labelType: 'pref' }], definition: { en: `${value}.` } }));
const term = ((id) => vocabCollection(VOCAB_TERMS).findOne({ _id: id }));
const view = ((id) => vocabCollection(VOCAB_VIEWS).findOne({ _id: id }));
const rows = ((members) => (members ?? []).map((row) => [row.mid, row.term, row.parent ?? null, row.arrangement ?? null]));
const historyOf = ((id) => vocabCollection(VOCAB_HISTORY).find({ recordId: id }).sort({ at: 1, _id: 1 }).toArray());

/** Fresh terms, by name. */
const make = (async (...names) => {
    const { terms } = await createTerms(names.map(named), ACTOR);
    return Object.fromEntries(terms.map((one, at) => [names[at], one._id]));
});

const { vocabulary, close } = await checkDatabase();

const failPoint = ((mode, data) => vocabulary.client.db('admin').command({ configureFailPoint: 'failCommand', mode, ...(data ? { data } : {}) }));
let firedBefore = 0;
/** Fail the next `commitTransaction` as transient, so the driver reruns the transaction's body. */
const failNextCommit = (async () => {
    firedBefore = (await failPoint({ times: 1 }, { failCommands: ['commitTransaction'], errorCode: 251, errorLabels: ['TransientTransactionError'] })).count;
});
/** Turn the failpoint off, answering how many times it fired since it was armed; its count is cumulative. */
const failuresSince = (async () => (await failPoint('off')).count - firedBefore);

try {
    // ---- creating terms ----

    const { terms: created, warnings: firstWarnings } = await createTerms([named('Camera'), named('Lens')], ACTOR);
    is('created terms are minted ids in order', created.map((one) => one._id), ['mlv:c-000001', 'mlv:c-000002']);
    is('a new term is proposed', created[0].status, 'proposed');
    is('and stamped by its actor', created[0].modifiedBy, ACTOR);
    is('no warnings for new names', firstWarnings, []);
    const createdHistory = await vocabCollection(VOCAB_HISTORY).find({ recordId: { $in: created.map((one) => one._id) } }).toArray();
    is('each created term has a create entry', createdHistory.map((entry) => entry.op), ['create', 'create']);
    is('sharing one batch', new Set(createdHistory.map((entry) => entry.batch)).size, 1);

    const { warnings: dupWarnings } = await createTerms([named('Camera')], ACTOR);
    is('a second term with a taken name is created, with a warning', dupWarnings.length, 1);

    const badLink = await thrown(() => createTerms([{ ...named('Rig'), link: [{ linkType: 'closeMatch', term: 'mlv:c-0fffff' }] }], ACTOR));
    is('a link to a term that does not exist is refused', badLink instanceof ValidationError, true);

    const noLabel = await thrown(() => createTerms([{ definition: { en: 'x' } }], ACTOR));
    is('a term with no label is refused', noLabel instanceof ValidationError, true);

    // ---- replacing a term ----

    const camera = await term('mlv:c-000001');
    const { term: renamed } = await replaceTerm(camera._id, { ...camera, ...named('Cine Camera'), member: [] }, ACTOR, camera.modified);
    const cameraNow = await term(camera._id);
    is('a replace lands', cameraNow.label[0].value, 'Cine Camera');
    is('and an empty default arrangement is not stored', 'member' in cameraNow, false);
    is('and answers with the term as sent', renamed._id, camera._id);
    is('and leaves an update entry naming what changed', (await historyOf(camera._id)).at(-1).changed.includes('label'), true);

    const stale = await thrown(() => replaceTerm(camera._id, { ...camera, ...named('Stale') }, ACTOR, camera.modified));
    is('a replace from a stale copy is refused', stale instanceof ConflictError, true);

    // ---- arranging a subtree out of a view, and back ----

    const ids = await make('Kit', 'Body', 'Mount', 'Grip');
    const kitView = await createView({
        ...named('Kit View'),
        member: [
            { mid: 'm1', term: ids.Kit },
            { mid: 'm2', term: ids.Body, parent: 'm1' },
            { mid: 'm3', term: ids.Mount, parent: 'm2' },
            { mid: 'm4', term: ids.Grip },
        ],
        arrange: { hide: ['view:kit-view/m2'] },
    }, ACTOR);
    is('a view is minted its id from its name', kitView._id, 'view:kit-view');

    const arranged = await arrangeSubtree(kitView._id, 'm1', ACTOR);
    is('arranging moves the rows under the term onto it', rows((await term(ids.Kit)).member), [['m2', ids.Body, null, null], ['m3', ids.Mount, 'm2', null]]);
    is('and leaves the term\'s row where it was', rows((await view(kitView._id)).member), [['m1', ids.Kit, null, null], ['m4', ids.Grip, null, null]]);
    is('and repoints a hide key naming a moved row', (await view(kitView._id)).arrange.hide, [`${ids.Kit}/m2`]);
    is('and says how many rows moved', arranged.moved, 2);

    await unarrangeSubtree(kitView._id, 'm1', ACTOR);
    is('reverting gives the rows back under the term\'s row', rows((await view(kitView._id)).member), [['m1', ids.Kit, null, null], ['m2', ids.Body, 'm1', null], ['m3', ids.Mount, 'm2', null], ['m4', ids.Grip, null, null]]);
    is('and takes the arrangement off the term', 'member' in (await term(ids.Kit)), false);
    is('and repoints the hide key back', (await view(kitView._id)).arrange.hide, ['view:kit-view/m2']);

    // ---- moving placements ----

    await movePlacement({ fromId: kitView._id, mid: 'm2', toId: kitView._id, toParent: 'm4' }, ACTOR);
    is('a move within a container re-parents the branch and keeps its mids', rows((await view(kitView._id)).member), [['m1', ids.Kit, null, null], ['m4', ids.Grip, null, null], ['m2', ids.Body, 'm4', null], ['m3', ids.Mount, 'm2', null]]);

    const other = await createView({ ...named('Other View'), member: [{ mid: 'm2', term: ids.Kit }] }, ACTOR);
    const across = await movePlacement({ fromId: kitView._id, mid: 'm2', toId: other._id, toParent: 'm2' }, ACTOR);
    const landed = (await view(other._id)).member;
    const bodyRow = landed.find((row) => row.term === ids.Body);
    const mountRow = landed.find((row) => row.term === ids.Mount);
    is('a move across containers remints a colliding mid', [across.mid !== 'm2', across.mid === bodyRow.mid], [true, true]);
    is('and every mid in the container stays unique', new Set(landed.map((row) => row.mid)).size, landed.length);
    is('and the branch keeps its shape under the new mids', [bodyRow.parent, mountRow.parent], ['m2', bodyRow.mid]);
    is('and leaves the source without it', rows((await view(kitView._id)).member), [['m1', ids.Kit, null, null], ['m4', ids.Grip, null, null]]);
    is('and repoints the hide key to the new container and mid', (await view(kitView._id)).arrange.hide, [`${other._id}/${bodyRow.mid}`]);

    const intoItself = await thrown(() => movePlacement({ fromId: other._id, mid: 'm2', toId: other._id, toParent: bodyRow.mid }, ACTOR));
    is('a move into its own branch is refused', intoItself instanceof ValidationError, true);

    // ---- forks ----

    await replaceTerm(ids.Grip, { ...(await term(ids.Grip)), member: [{ mid: 'm1', term: ids.Mount }] }, ACTOR);
    const { fork } = await createFork(ids.Grip, { name: 'Compact' }, ACTOR);
    is('a fork copies the default arrangement by default', rows(fork.member), [['m1', ids.Mount, null, null]]);
    is('and is given the next fork id', fork.id, 'f1');

    const emptyFork = await createFork(ids.Grip, { name: 'Bare', empty: true }, ACTOR);
    is('an empty fork holds no rows', emptyFork.fork.member, []);

    const sameName = await thrown(() => createFork(ids.Grip, { name: 'Compact' }, ACTOR));
    is('a second fork with a taken name is refused', sameName instanceof ValidationError, true);

    await renameArrangement(ids.Grip, 'f1', 'Small', ACTOR);
    is('a fork is renamed in place', (await term(ids.Grip)).fork.map((one) => one.name), ['Small', 'Bare']);

    await saveView(kitView._id, { ...(await view(kitView._id)), member: [...(await view(kitView._id)).member.map((row) => (row.mid === 'm4' ? { ...row, arrangement: 'f1' } : row))] }, ACTOR);
    const placedFork = await thrown(() => deleteFork(ids.Grip, 'f1', false, ACTOR));
    is('a fork still placed is not deleted unforced', placedFork instanceof ValidationError, true);
    const forced = await deleteFork(ids.Grip, 'f1', true, ACTOR);
    is('forced, it is deleted and says how many placements brought it', forced.placements, 1);
    is('and the row that brought it now declines an arrangement', rows((await view(kitView._id)).member).find((row) => row[0] === 'm4'), ['m4', ids.Grip, null, 'none']);

    // ---- views ----

    const missingMember = await thrown(() => saveView('view:nowhere', { ...named('Nowhere'), member: [{ mid: 'm1', term: 'mlv:c-0fffff' }] }, ACTOR));
    is('a view placing a term that does not exist is refused', missingMember instanceof ValidationError, true);

    await saveTableConfig(kitView._id, { columns: [{ source: 'id' }] }, ACTOR);
    is('a table configuration is set on the view alone', (await view(kitView._id)).table.columns.length, 1);
    await deleteTableConfig(kitView._id, ACTOR);
    is('and taken off again', 'table' in (await view(kitView._id)), false);
    is('each leaving a view history entry', (await historyOf(kitView._id)).filter((entry) => entry.changed.includes('table')).length, 2);

    is('deleting a view says what it attached', (await deleteView(other._id, ACTOR)).attached, 3);
    is('and the view is gone', await view(other._id), null);
    is('and its terms are not', !!(await term(ids.Kit)), true);

    // ---- deleting a term ----

    const del = await make('Doomed', 'Child', 'Holder', 'Linker');
    await replaceTerm(del.Holder, {
        ...(await term(del.Holder)),
        member: [{ mid: 'm1', term: del.Doomed }, { mid: 'm2', term: del.Child, parent: 'm1' }],
        fork: [{ id: 'f1', name: 'Alt', member: [{ mid: 'm1', term: del.Doomed }] }],
    }, ACTOR);
    await replaceTerm(del.Linker, { ...(await term(del.Linker)), link: [{ linkType: 'closeMatch', term: del.Doomed }] }, ACTOR);
    await saveView('view:doomed', { ...named('Doomed View'), member: [{ mid: 'm1', term: del.Doomed }] }, ACTOR);

    const unforced = await thrown(() => deleteTerm(del.Doomed, false, ACTOR));
    is('a term in use is not deleted unforced', unforced instanceof ValidationError, true);

    const gone = await deleteTerm(del.Doomed, true, ACTOR);
    is('forced, it is deleted', gone.deleted, true);
    is('and every container it sat in is named', [...gone.removedFrom].sort(), [del.Holder, 'view:doomed'].sort());
    is('and its rows go from the default arrangement, orphans promoted', rows((await term(del.Holder)).member), [['m2', del.Child, null, null]]);
    is('and from forks', (await term(del.Holder)).fork[0].member, []);
    is('and from views', (await view('view:doomed')).member, []);
    is('and links to it go', (await term(del.Linker)).link ?? [], []);
    const deleteBatch = (await historyOf(del.Doomed)).at(-1).batch;
    is('every document the delete changed shares its history batch', [...new Set((await vocabCollection(VOCAB_HISTORY).find({ batch: deleteBatch }).toArray()).map((entry) => entry.recordId))].sort(), [del.Doomed, del.Holder, del.Linker, 'view:doomed'].sort());

    // ---- facets ----

    const labelTypes = await vocabCollection(VOCAB_FACETS).findOne({ appliesTo: 'label' });
    await replaceTerm(del.Child, { ...(await term(del.Child)), label: [...(await term(del.Child)).label, { value: 'Kid', language: 'en', labelType: 'alternate' }] }, ACTOR);
    const withoutAlternate = { ...labelTypes, values: labelTypes.values.filter((value) => value[labelTypes.key] !== 'alternate') };
    const inUse = await thrown(() => saveFacet(labelTypes._id, withoutAlternate, ACTOR));
    is('removing a facet value terms still carry is refused', inUse instanceof ValidationError, true);
    const facetForced = await saveFacet(labelTypes._id, withoutAlternate, ACTOR, true);
    is('forced, it is removed with a warning', facetForced.warnings.length, 1);
    await saveFacet(labelTypes._id, labelTypes, ACTOR);

    // ---- bulk changes ----

    const bulk = await make('Bulk One', 'Bulk Two');
    const dry = await bulkUpdate({ ids: [bulk['Bulk One'], bulk['Bulk Two'], 'mlv:c-0fffff'], op: 'setStatus', status: 'review', dryRun: true }, ACTOR);
    is('a dry run says what would change and changes nothing', [dry.changed, dry.missing, dry.applied, (await term(bulk['Bulk One'])).status], [2, ['mlv:c-0fffff'], false, 'proposed']);
    const applied = await bulkUpdate({ ids: [bulk['Bulk One'], bulk['Bulk Two']], op: 'setStatus', status: 'review' }, ACTOR);
    is('applied, every term changes', [applied.changed, (await term(bulk['Bulk Two'])).status], [2, 'review']);

    // ---- replacing one term with another ----

    const swap = await make('Old Name', 'New Name', 'Swap Holder', 'Swap Linker');
    await replaceTerm(swap['Swap Holder'], { ...(await term(swap['Swap Holder'])), member: [{ mid: 'm1', term: swap['Old Name'] }] }, ACTOR);
    await replaceTerm(swap['Swap Linker'], { ...(await term(swap['Swap Linker'])), link: [{ linkType: 'closeMatch', term: swap['Old Name'] }] }, ACTOR);
    const preview = await replaceWith(swap['Old Name'], swap['New Name'], ACTOR, { dryRun: true });
    is('a dry run counts placements and links and changes nothing', [preview.placements, preview.links, !!(await term(swap['Old Name']))], [1, 1, true]);
    await replaceWith(swap['Old Name'], swap['New Name'], ACTOR);
    is('its rows now place the kept term', rows((await term(swap['Swap Holder'])).member), [['m1', swap['New Name'], null, null]]);
    is('links point at the kept term', (await term(swap['Swap Linker'])).link.map((one) => one.term), [swap['New Name']]);
    is('the dropped term\'s name is kept as an alternate label', (await term(swap['New Name'])).label.map((one) => [one.value, one.labelType]), [['New Name', 'pref'], ['Old Name', 'alternate']]);
    is('and the dropped term is deleted', await term(swap['Old Name']), null);

    const deprecate = await make('Retire', 'Successor');
    await replaceWith(deprecate.Retire, deprecate.Successor, ACTOR, { remove: 'deprecate', copyLabels: false });
    const retired = await term(deprecate.Retire);
    is('deprecating keeps the dropped term, deprecated and replaced by the kept one', [retired.status, retired.link], ['deprecated', [{ linkType: 'replacedBy', term: deprecate.Successor }]]);

    // ---- the unit of work ----

    const unit = await make('Unit A', 'Unit B');
    const both = vocabularyWrite(ACTOR);
    await both.change('term', unit['Unit A'], (doc) => ({ ...doc, status: 'review' }));
    await both.change('term', unit['Unit B'], (doc) => ({ ...doc, status: 'review' }));
    await vocabCollection(VOCAB_TERMS).updateOne({ _id: unit['Unit B'] }, { $set: { modified: '2099-01-01T00:00:00.000Z', modifiedBy: 'someone else' } });
    const halfStale = await thrown(() => both.commit());
    is('a commit with one stale record is refused', halfStale instanceof ConflictError, true);
    is('and writes none of the others', (await term(unit['Unit A'])).status, 'proposed');
    is('and leaves no history', (await historyOf(unit['Unit A'])).length, 1);

    const composed = vocabularyWrite(ACTOR);
    await composed.change('term', unit['Unit A'], (doc) => ({ ...doc, status: 'review' }));
    await composed.change('term', unit['Unit A'], (doc) => ({ ...doc, note: [{ value: 'Checked.', language: 'en', noteType: 'editorial' }] }));
    is('a read sees the write\'s own earlier change', (await composed.read('term', unit['Unit A'])).status, 'review');
    await composed.commit();
    const bothChanges = await term(unit['Unit A']);
    is('two changes to one record compose', [bothChanges.status, bothChanges.note.length], ['review', 1]);
    is('as one history entry', (await historyOf(unit['Unit A'])).length, 2);

    const skipping = await make('Skip One', 'Skip Two');
    const before = await term(skipping['Skip Two']);
    await vocabCollection(VOCAB_TERMS).updateOne({ _id: skipping['Skip Two'] }, { $set: { modified: '2099-01-01T00:00:00.000Z' } });
    const skipped = vocabularyWrite(ACTOR, { onConflict: 'skip' });
    await skipped.put('term', { ...(await term(skipping['Skip One'])), status: 'review' });
    await skipped.expect('term', before._id, before.modified);
    await skipped.put('term', { ...before, status: 'review' });
    is('under skip, a stale record is reported', (await skipped.commit()).conflicts, [skipping['Skip Two']]);
    is('and the rest land', [(await term(skipping['Skip One'])).status, (await term(skipping['Skip Two'])).status], ['review', 'proposed']);

    // ---- refusing only what a write introduces ----

    const legacy = { ...named('Legacy'), _id: 'mlv:c-0aaaaa', status: 'proposed', label: [{ value: 'Legacy', language: 'en', labelType: 'pref' }, { value: 'Old', language: 'en', labelType: 'retired-kind' }] };
    await vocabCollection(VOCAB_TERMS).insertOne(legacy);
    const { term: stillLegacy } = await replaceTerm(legacy._id, { ...legacy, status: 'review' }, ACTOR);
    is('a term carrying a problem already can still be edited', stillLegacy.status, 'review');
    const worse = await thrown(() => replaceTerm(legacy._id, { ...stillLegacy, link: [{ linkType: 'not-a-link-kind', term: unit['Unit A'] }] }, ACTOR));
    is('but a problem the edit brings in is refused', worse instanceof ValidationError, true);

    const dangling = vocabularyWrite(ACTOR);
    await dangling.remove('term', unit['Unit A']);
    await replaceTerm(unit['Unit B'], { ...(await term(unit['Unit B'])), link: [{ linkType: 'closeMatch', term: unit['Unit A'] }] }, ACTOR);
    const leftDangling = await thrown(() => dangling.commit());
    is('deleting a term something outside the write still links is refused', leftDangling instanceof ValidationError, true);
    is('and the term stays', !!(await term(unit['Unit A'])), true);

    // ---- Dictionary membership, settled before a write returns ----

    const dictionaryFacet = await vocabCollection(VOCAB_FACETS).findOne({ appliesTo: 'dictionary' });
    await saveFacet(dictionaryFacet._id, { ...dictionaryFacet, values: [{ dictionary: 'kit', label: { en: 'Kit' } }] }, ACTOR);
    const dict = await make('Dict Head', 'Dict Child', 'Dict Grandchild', 'Dict Fork Only', 'Dict Loose');
    await replaceTerm(dict['Dict Head'], {
        ...(await term(dict['Dict Head'])),
        member: [{ mid: 'm1', term: dict['Dict Child'] }],
        fork: [{ id: 'f1', name: 'Other', member: [{ mid: 'm1', term: dict['Dict Fork Only'] }] }],
    }, ACTOR);
    await replaceTerm(dict['Dict Child'], { ...(await term(dict['Dict Child'])), member: [{ mid: 'm1', term: dict['Dict Grandchild'] }] }, ACTOR);
    const loose = await term(dict['Dict Loose']);

    const dictView = await createView({ ...named('Dict View'), dictionary: 'kit', member: [{ mid: 'm1', term: dict['Dict Head'] }] }, ACTOR);
    const memberOf = (async (id) => (await term(id)).dictionary ?? []);
    is('a term the new view reaches through arrangements is a member when the write returns', [
        await memberOf(dict['Dict Head']), await memberOf(dict['Dict Child']), await memberOf(dict['Dict Grandchild']),
    ], [['kit'], ['kit'], ['kit']]);
    is('a term only an unused fork holds is not', await memberOf(dict['Dict Fork Only']), []);
    is('and joining leaves a term\'s stamp alone', (await term(dict['Dict Grandchild'])).modified, (await historyOf(dict['Dict Grandchild'])).at(-2).after.modified);
    const joinedEntry = (await historyOf(dict['Dict Grandchild'])).at(-1);
    is('but is kept in its history, in the write\'s batch', [joinedEntry.changed, joinedEntry.batch], [['dictionary'], (await historyOf(dictView._id)).at(-1).batch]);

    await movePlacement({ fromId: dictView._id, mid: 'm1', toId: dictView._id, toParent: null }, ACTOR);
    await saveView(dictView._id, { ...(await view(dictView._id)), member: [...(await view(dictView._id)).member, { mid: 'm2', term: dict['Dict Loose'] }] }, ACTOR);
    is('placing a term in the view adds it at once', await memberOf(dict['Dict Loose']), ['kit']);

    await replaceTerm(dict['Dict Loose'], { ...loose, ...named('Dict Loose Renamed') }, ACTOR, loose.modified);
    is('an editor saving a copy read before it joined keeps the membership', await memberOf(dict['Dict Loose']), ['kit']);

    await vocabCollection(VOCAB_TERMS).updateOne({ _id: dict['Dict Child'] }, { $set: { dictionary: [] } });
    is('membership lost around the write module is reported', await missingMembership(), [{ dictionary: 'kit', terms: [dict['Dict Child']] }]);
    is('and settling writes it back', [(await settleMembership(ACTOR)).added, await memberOf(dict['Dict Child'])], [1, ['kit']]);
    is('leaving nothing missing', await missingMembership(), []);

    // ---- reach is what the resolver reaches ----

    await saveView(dictView._id, {
        ...(await view(dictView._id)),
        member: [
            { mid: 'm1', term: dict['Dict Head'], arrangement: 'f1' },
            { mid: 'm2', term: dict['Dict Child'], arrangement: 'none' },
        ],
        arrange: { hide: [`${dictView._id}/m1`] },
    }, ACTOR);
    await vocabCollection(VOCAB_VIEWS).updateOne({ _id: dictView._id }, { $push: { member: { mid: 'm3', term: dict['Dict Loose'], parent: 'm9' } } });
    for (const one of await vocabCollection(VOCAB_VIEWS).find({}).toArray()) {
        const resolved = await resolveView({ viewId: one._id });
        is(`reach of ${one._id} matches the resolver`, (await termsShownBy(one._id)).sort(), [...resolved.reached].sort());
    }
    is('a fork brings its own rows, \'none\' brings none, and an orphaned row reaches nothing', (await termsShownBy(dictView._id)).sort(), [dict['Dict Head'], dict['Dict Child'], dict['Dict Fork Only']].sort());

    // ---- a transaction the driver retries lands once ----

    const { 'Retry Term': retryId } = await make('Retry Term');
    const entriesBefore = [(await historyOf(retryId)).length, (await historyOf(dictView._id)).length];
    const retried = vocabularyWrite(ACTOR);
    await retried.change('term', retryId, (was) => ({ ...was, ...named('Retry Term Renamed') }));
    await retried.change('view', dictView._id, (was) => ({ ...was, member: [...was.member, { mid: 'm4', term: retryId }] }));
    await failNextCommit();
    const retriedOutcome = await retried.commit();
    is('the commit was retried', await failuresSince(), 1);
    is('a term the retried write places joins its Dictionary once', await memberOf(retryId), ['kit']);
    is('and is reported as joining', retriedOutcome.joined.includes(retryId), true);
    is('each record has one history entry for the write', [(await historyOf(retryId)).length, (await historyOf(dictView._id)).length], entriesBefore.map((count) => count + 1));
    is('the term\'s entry records the rename and the membership', (await historyOf(retryId)).at(-1).changed.sort(), ['definition', 'dictionary', 'label']);

    const facetNow = await vocabCollection(VOCAB_FACETS).findOne({ _id: dictionaryFacet._id });
    await saveFacet(facetNow._id, { ...facetNow, values: [...facetNow.values, { dictionary: 'kit2', label: { en: 'Kit 2' } }] }, ACTOR);
    const { 'Retry Parent': parentId } = await make('Retry Parent');
    const parentView = await createView({ ...named('Retry View'), dictionary: 'kit2', member: [{ mid: 'm1', term: parentId }] }, ACTOR);
    const [childId] = await mintTermIds(1);
    const placed = vocabularyWrite(ACTOR);
    placed.create('term', normaliseTerm({ status: 'proposed', label: [], note: [], example: [], definition: {}, ...named('Retry Child'), _id: childId }));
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
    is('a retried transaction runs its body again', [attempts, await failuresSince()], [2, 1]);
    is('and starts from the write as prepared: a term the view no longer reaches does not join', await memberOf(childId), []);
} finally {
    await close();
}

passed();
