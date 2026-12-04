/**
 * Organise the vocabulary into Dictionaries: create them, give each view its Dictionary, turn every
 * plain-string tag into an `omc-model` tag, and write the membership every view implies.
 *
 *     node tools/vocab/dictionaries-migrate.mjs [--apply] [--out <folder>]
 *
 * Without `--apply` nothing is written: the report goes to `<folder>/dictionaries-migrate.md`
 * (`.scratchpad/` by default) with the JSON beside it. With `--apply` the same changes are written
 * through the store, every one in a single history batch, and the report says what was done. Run
 * from the Labkoat-API root; nobody should be editing the vocabulary while `--apply` runs.
 *
 * Running it again changes nothing that is already done.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { awsSecrets } from 'mlHelpers';

import config from '../../src/config.js';
import {
    DICTIONARY_FACET_ID, LEGACY_TAG_DICTIONARY, dictionaryMap, membershipOf, withDictionaryInvariants,
} from '../../src/vocabulary/dictionaries.js';
import {
    VOCAB_FACETS, VOCAB_TERMS, VOCAB_VIEWS, vocabCollection,
} from '../../src/vocabulary/store/collections.js';
import { basedOn, stamped } from '../../src/vocabulary/store/concurrency.js';
import { FACET_SEEDS } from '../../src/vocabulary/store/facetSeeds.js';
import { inBatch, recordHistory } from '../../src/vocabulary/store/history.js';
import { membershipSettled, missingMembership, syncMembership, termsShownBy } from '../../src/vocabulary/store/membership.js';
import { closeVocabMongo, initializeVocabMongo } from '../../src/vocabulary/store/mongoConnection.js';
import { allTerms, listFacets, prefLabel } from '../../src/vocabulary/store/read.js';
import { saveFacet, saveView } from '../../src/vocabulary/store/write.js';
import { tagKeys } from '../../src/vocabulary/tags.js';

const ACTOR = 'dictionaries-migrate';
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const folder = args.includes('--out') ? args[args.indexOf('--out') + 1] : '.scratchpad';

/** The Dictionaries, in the order the list shows them. OMC-Model's tag set is every tag there is. */
const DICTIONARIES = [
    { dictionary: 'omc', label: { en: 'OMC' } },
    { dictionary: LEGACY_TAG_DICTIONARY, label: { en: 'OMC-Model' } },
    { dictionary: 'security', label: { en: 'Security' } },
    { dictionary: 'creative', label: { en: 'Creative' } },
];

/** Each view's Dictionary. A view not named here stops the run. */
const VIEW_DICTIONARY = {
    'view:entity-structure': LEGACY_TAG_DICTIONARY,
    'view:media-creation': 'omc',
    'view:media-creation-v3-0': 'omc',
    'view:asset-structure-v30': 'omc',
    'view:asset-function-values': 'omc',
    'view:narrative-entities': LEGACY_TAG_DICTIONARY,
    'view:omc-properties': 'omc',
    'view:omc-controlled-vocabularies': 'omc',
    'view:coll-testing': 'omc',
    'view:creative-vocab': 'creative',
    'view:security': 'security',
};

// ---------------------------------------------------------------------------
// Working out the changes, without writing
// ---------------------------------------------------------------------------

/**
 * The Dictionary list as it will be: the stored values kept, the four added where missing, and
 * every tag key added to OMC-Model's set.
 *
 * @param {Array<object>} facets
 * @returns {Array<object>}
 */
function dictionaryValues(facets) {
    const stored = facets.find((facet) => facet._id === DICTIONARY_FACET_ID)?.values ?? [];
    const byKey = new Map(stored.map((value) => [value.dictionary, { ...value }]));
    DICTIONARIES.forEach((value) => {
        if (!byKey.has(value.dictionary)) byKey.set(value.dictionary, { ...value, tags: [] });
    });
    const model = byKey.get(LEGACY_TAG_DICTIONARY);
    model.tags = [...new Set([...(model.tags ?? []), ...tagKeys(facets)])];
    return [...byKey.values()];
}

/**
 * A term's tags as pairs: every plain string becomes an `omc-model` pair.
 *
 * @param {object} term
 * @returns {Array}
 */
const pairedTags = ((term) => (term.tag ?? [])
    .map((entry) => (typeof entry === 'string' ? { dictionary: LEGACY_TAG_DICTIONARY, tag: entry } : entry)));

/**
 * Everything the migration would change.
 *
 * @returns {Promise<object>}
 */
async function plan() {
    const [facets, views, terms] = await Promise.all([
        listFacets(),
        vocabCollection(VOCAB_VIEWS).find({}).toArray(),
        allTerms(),
    ]);
    const unmapped = views.filter((view) => !VIEW_DICTIONARY[view._id]).map((view) => view._id);
    const absent = Object.keys(VIEW_DICTIONARY).filter((id) => !views.some((view) => view._id === id));

    const values = dictionaryValues(facets);
    const dictionaries = dictionaryMap([{ appliesTo: 'dictionary', key: 'dictionary', values }]);
    const known = tagKeys(facets);
    const offered = new Map(values.map((value) => [value.dictionary, new Set(value.tags)]));

    const viewChanges = views.filter((view) => VIEW_DICTIONARY[view._id]).map((view) => {
        const dictionary = VIEW_DICTIONARY[view._id];
        const before = view.dictionary ? [...(offered.get(view.dictionary) ?? [])] : (view.tags ?? []);
        const after = [...offered.get(dictionary)].filter((tag) => known.has(tag));
        return {
            id: view._id,
            dictionary,
            was: view.dictionary ?? null,
            loses: before.filter((tag) => !after.includes(tag)),
            gains: after.filter((tag) => !before.includes(tag)),
        };
    });

    // Every term each view shows, by Dictionary.
    const shown = new Map();
    for (const view of views.filter((one) => VIEW_DICTIONARY[one._id])) {
        const into = shown.get(VIEW_DICTIONARY[view._id]) ?? new Set();
        (await termsShownBy(view._id)).forEach((id) => into.add(id));
        shown.set(VIEW_DICTIONARY[view._id], into);
    }

    const byId = new Map(terms.map((term) => [term._id, term]));
    const termChanges = [];
    const unknownTags = [];
    terms.forEach((term) => {
        const fromViews = [...shown.entries()].filter(([, ids]) => ids.has(term._id)).map(([key]) => key);
        const next = withDictionaryInvariants({
            ...term,
            tag: pairedTags(term),
            dictionary: [...new Set([...membershipOf(term), ...fromViews])],
        }, dictionaries, known);
        (term.tag ?? []).forEach((entry) => {
            const key = typeof entry === 'string' ? entry : entry.tag;
            if (!known.has(key)) unknownTags.push({ term: term._id, label: prefLabel(term), tag: key });
        });
        const sameTags = JSON.stringify(term.tag ?? []) === JSON.stringify(next.tag ?? []);
        const sameMembership = JSON.stringify(membershipOf(term)) === JSON.stringify(next.dictionary ?? []);
        if (!sameTags || !sameMembership) termChanges.push({ was: term, next, sameTags });
    });

    const membership = new Map();
    terms.forEach((term) => {
        const change = termChanges.find((one) => one.was._id === term._id);
        membershipOf(change?.next ?? term).forEach((key) => membership.set(key, (membership.get(key) ?? 0) + 1));
    });
    const multi = terms
        .map((term) => termChanges.find((one) => one.was._id === term._id)?.next ?? term)
        .filter((term) => membershipOf(term).length > 1)
        .map((term) => ({ id: term._id, label: prefLabel(byId.get(term._id)), dictionaries: membershipOf(term) }));
    const tagsMoved = new Map();
    termChanges.filter((one) => !one.sameTags).forEach(({ was }) => (was.tag ?? [])
        .filter((entry) => typeof entry === 'string' && known.has(entry))
        .forEach((tag) => tagsMoved.set(tag, (tagsMoved.get(tag) ?? 0) + 1)));

    return {
        values,
        unmapped,
        absent,
        viewChanges,
        termChanges,
        unknownTags,
        membership: Object.fromEntries(DICTIONARIES.map(({ dictionary }) => [dictionary, membership.get(dictionary) ?? 0])),
        multi,
        tagsMoved: Object.fromEntries([...tagsMoved.entries()].sort((a, b) => b[1] - a[1])),
        termCount: terms.length,
    };
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

/**
 * Write the planned changes through the store, in one history batch.
 *
 * @param {object} planned
 * @returns {Promise<{conflicts: string[], missing: Array<object>}>}
 */
async function write(planned) {
    const conflicts = [];
    await inBatch(async () => {
        const seed = FACET_SEEDS.find((facet) => facet._id === DICTIONARY_FACET_ID);
        const stored = await vocabCollection(VOCAB_FACETS).findOne({ _id: DICTIONARY_FACET_ID });
        await saveFacet(DICTIONARY_FACET_ID, { ...(stored ?? seed), values: planned.values }, ACTOR);

        for (const change of planned.viewChanges) {
            const view = await vocabCollection(VOCAB_VIEWS).findOne({ _id: change.id });
            if (view.dictionary !== change.dictionary || view.tags !== undefined) {
                const { _id: _ignored, ...body } = view;
                await saveView(change.id, { ...body, dictionary: change.dictionary }, ACTOR, view.modified);
            }
        }

        for (const { was, next } of planned.termChanges) {
            const stamp = stamped(next, ACTOR);
            const written = await vocabCollection(VOCAB_TERMS).replaceOne(basedOn(was._id, was.modified), stamp);
            if (written.matchedCount) {
                await recordHistory(VOCAB_TERMS, was, stamp, ACTOR);
            } else {
                conflicts.push(was._id);
            }
        }

        await membershipSettled();
        await syncMembership(ACTOR);
    });
    return { conflicts, missing: await missingMembership() };
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

/**
 * @param {object} planned
 * @param {object|null} done
 * @returns {string}
 */
function report(planned, done) {
    const lines = [];
    const say = ((line = '') => lines.push(line));
    say(`# Dictionaries migration — ${done ? 'applied' : 'dry run'}, ${new Date().toISOString()}`);
    say();
    if (planned.unmapped.length) say(`**Stopped: views with no Dictionary in the map:** ${planned.unmapped.join(', ')}\n`);
    if (planned.absent.length) say(`Views in the map that are not in the store: ${planned.absent.join(', ')}\n`);

    say('## Dictionaries');
    say();
    say('| Dictionary | Name | Tags | Members after |');
    say('|---|---|---|---|');
    planned.values.forEach((value) => say(`| ${value.dictionary} | ${value.label?.en ?? ''} | ${value.tags.length} | ${planned.membership[value.dictionary] ?? 0} |`));
    say();
    say(`OMC-Model's tags: ${planned.values.find((value) => value.dictionary === LEGACY_TAG_DICTIONARY).tags.join(', ') || '(none)'}`);
    say();

    say('## Views');
    say();
    say('| View | Dictionary | Tags it stops offering | Tags it starts offering |');
    say('|---|---|---|---|');
    planned.viewChanges.forEach((view) => say(`| ${view.id} | ${view.dictionary}${view.was && view.was !== view.dictionary ? ` (was ${view.was})` : ''} | ${view.loses.join(', ') || '—'} | ${view.gains.join(', ') || '—'} |`));
    say();

    say('## Terms');
    say();
    say(`${planned.termChanges.length} of ${planned.termCount} terms change: `
        + `${planned.termChanges.filter((one) => !one.sameTags).length} have their tags rewritten as omc-model tags, `
        + 'the rest only gain membership.');
    say();
    say('Tags moved to omc-model, with how many terms carry each:');
    say();
    Object.entries(planned.tagsMoved).forEach(([tag, count]) => say(`- ${tag}: ${count}`));
    say();

    say(`## Terms in more than one Dictionary (${planned.multi.length})`);
    say();
    planned.multi.forEach((term) => say(`- ${term.label} (${term.id}): ${term.dictionaries.join(', ')}`));
    say();

    say(`## Tags no list holds (${planned.unknownTags.length})`);
    say();
    say('These are dropped from the term, since no Dictionary can offer them.');
    say();
    planned.unknownTags.forEach((one) => say(`- ${one.label} (${one.term}): ${one.tag}`));
    say();

    if (done) {
        say('## Applied');
        say();
        say(`Terms changed by someone else during the run, left alone: ${done.conflicts.join(', ') || 'none'}`);
        say();
        say(`Terms a view shows that are still not members: ${done.missing.map((one) => `${one.dictionary}: ${one.terms.length}`).join(', ') || 'none'}`);
    }
    return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------------------

const secrets = await awsSecrets({ region: config.AWS_REGION, arn: config.SECRET_ARN });
await initializeVocabMongo({ username: secrets.FMAM.FMAM_MONGO_USER, password: secrets.FMAM.FMAM_MONGO_PASSWORD, mongoUrl: config.VOCAB_MONGO_URL });
try {
    const planned = await plan();
    let done = null;
    if (apply && !planned.unmapped.length) done = await write(planned);

    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'dictionaries-migrate.md'), report(planned, done));
    writeFileSync(join(folder, 'dictionaries-migrate.json'), JSON.stringify({
        ...planned,
        termChanges: planned.termChanges.map(({ was, next }) => ({
            id: was._id, label: prefLabel(was), tag: [was.tag ?? [], next.tag ?? []], dictionary: [membershipOf(was), next.dictionary ?? []],
        })),
        done,
    }, null, 1));
    let outcome = 'Dry run';
    if (apply) outcome = done ? 'Applied' : 'Not applied (unmapped views)';
    console.log(`${outcome}: ${planned.termChanges.length} terms, `
        + `${planned.viewChanges.length} views. Report: ${join(folder, 'dictionaries-migrate.md')}`);
    if (planned.unmapped.length) process.exitCode = 1;
} finally {
    await closeVocabMongo();
}
