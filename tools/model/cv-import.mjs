/**
 * Move a Version's own Controlled Vocabularies into the vocabulary, and make the Version import them
 * from a Vocabulary Editor view (`src/model/store/cvImport.js` says what the Version keeps).
 *
 *     node tools/model/cv-import.mjs plan <version> --view <viewId> --out <mapping.json>
 *     node tools/model/cv-import.mjs apply <version> --mapping <mapping.json> [--only <model id>,…] [--write]
 *
 * **plan** reads the Version and the vocabulary and writes a mapping to settle before anything is
 * written: for each vocabulary the Version holds values for, the head the view places for it, the
 * vocabulary term each value becomes (a term already there of the same name, one already in the
 * head's arrangement first, or a new one), the JSON name a value must keep where the vocabulary's
 * name would publish another, and how the head comes by its arrangement: `keep` the one it has
 * (taking out the terms in `remove`), `fromView` the rows under it in the view, `set` from the values,
 * or `none` where another entry arranges the same head. A head made new from the model's own term is
 * marked `sameTerm`: the property sharing that term moves onto the new one with it. Edit it as needed.
 *
 * **apply** says what it would do; with `--write` it does it, in two parts. The vocabulary first:
 * the new terms (proposed), each head's arrangement, and a row in the view for each head not yet in
 * it. Each new term's id is written back into the mapping, so a run stopped part-way is run again
 * without making a term twice, and a head arranged already is not arranged again. `--only` limits a
 * run to some of the mapping's vocabularies, by the model's id for each: rerun for one, it rewrites
 * that one's arrangement and leaves every other as the Vocabulary Editor has it now. Then the Version: its records as `cvImport` leaves them, checked as
 * the store checks a write and loaded in place of the Version's, as `version-migrate` does; nobody
 * should be saving to the Version while it runs.
 */

import { readFileSync, writeFileSync } from 'node:fs';

import { openModel } from '../../src/model/openModel.js';
import { wordsOf, camel } from '../../src/model/serializations/casing.js';
import { isCode } from '../../src/model/serializations/json/openJson.js';
import { jsonNames } from '../../src/model/serializations/json/view.js';
import { cvImport } from '../../src/model/store/cvImport.js';
import { fromSnapshot, toSnapshot } from '../../src/model/store/records.js';

const ACTOR = 'cv-import';
const args = process.argv.slice(2);
const option = ((name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null));
const [mode, versionId] = args;
const write = args.includes('--write');

if (!['plan', 'apply'].includes(mode) || !versionId || (mode === 'plan' && (!option('--view') || !option('--out'))) || (mode === 'apply' && !option('--mapping'))) {
    console.error('usage: node tools/model/cv-import.mjs plan <version> --view <viewId> --out <mapping.json>\n'
        + '       node tools/model/cv-import.mjs apply <version> --mapping <mapping.json> [--write]');
    process.exit(1);
}

/** A name reduced for matching: lower case, letters and digits only. */
const key = ((text) => String(text).toLowerCase().replace(/[^a-z0-9]/g, ''));
/** A JSON value segment as the JSON serialization makes it from a name. */
const segment = ((name) => (isCode(name) ? name : camel(name)));
/** A new term's name, from a local term's: a camelCase token written in words, anything else as it is. */
const nameFor = ((label) => (/^[a-z][A-Za-z0-9]*$/.test(label) ? wordsOf(label) : label));
/** Whether a mapping's term is still to be made. */
const isNew = ((term) => typeof term === 'object' && term !== null);

const { closeDatabase, connectLive } = await import('../../src/database.js');
const { mongoModelStore } = await import('../../src/model/store/collections.js');
const read = await import('../../src/vocabulary/store/read.js');
await connectLive();
try {
    const store = mongoModelStore();
    if (mode === 'plan') await plan(store);
    else await apply(store);
} finally {
    await closeDatabase();
}

/**
 * Write the mapping for a Version's own vocabularies.
 *
 * @param {object} store
 */
async function plan(store) {
    const viewId = option('--view');
    const { raw } = await store.modelJson(versionId);
    const view = await read.getView(viewId);
    if (!view) throw new Error(`No view ${viewId}`);
    const all = await read.allTerms();
    const byId = new Map(all.map((term) => [term._id, term]));
    const name = ((id) => raw.terms[id]?.label ?? (byId.get(id) ? read.prefLabel(byId.get(id)) : id));
    const jsonValues = jsonNames(openModel(raw)).values;
    const tops = (view.member ?? []).filter((row) => !row.parent);

    const vocabularies = Object.entries(raw.vocabularies).filter(([, one]) => !one.imported).map(([id, one]) => {
        const head = id.startsWith('local:') ? { new: { label: name(id), definition: raw.terms[id]?.definition ?? '' } } : id;
        const headId = isNew(head) ? null : head;
        const arranged = headId ? (byId.get(headId)?.member ?? []) : [];
        const row = tops.find((one2) => one2.term === headId);
        const underInView = row ? (view.member ?? []).filter((one2) => one2.parent === row.mid) : [];
        const preferred = new Set([...arranged, ...underInView].map((one2) => one2.term));
        const values = one.values.map((value) => {
            const label = name(value.term);
            const published = jsonValues[id]?.[value.term] ?? null;
            if (!value.term.startsWith('local:')) return { model: value.term, label, term: value.term, published };
            const named = all.filter((term) => [label, nameFor(label)].some((wanted) => key(read.prefLabel(term) ?? '') === key(wanted)));
            const chosen = named.find((term) => preferred.has(term._id))
                ?? named.find((term) => read.prefLabel(term) === label || read.prefLabel(term) === nameFor(label))
                ?? (named.length === 1 ? named[0] : null);
            const term = chosen ? chosen._id : { new: { label: nameFor(label), definition: raw.terms[value.term]?.definition ?? '' } };
            const becomes = chosen ? read.prefLabel(chosen) : nameFor(label);
            return {
                model: value.term,
                label,
                term,
                published,
                ...(named.length > 1 ? { candidates: named.map((one2) => `${one2._id} ${read.prefLabel(one2)}`) } : {}),
                ...(published && !published.includes('.') && segment(becomes) !== published ? { json: { name: published } } : {}),
            };
        });
        return {
            model: id,
            name: name(id),
            head,
            // A new head is the model's own term become the vocabulary's, so the property sharing it moves with it.
            ...(isNew(head) ? { sameTerm: true } : {}),
            arrange: (arranged.length && 'keep') || (underInView.length && 'fromView') || 'set',
            inView: Boolean(row),
            properties: [...new Set(Object.values(raw.classes).flatMap((c) => c.properties).filter((held) => held.vocabulary === id).map((held) => held.property))],
            values,
            ...(arranged.length ? { onlyInTheModel: values.filter((value) => !isNew(value.term) && !preferred.has(value.term)).map((value) => value.label) } : {}),
        };
    });
    writeFileSync(option('--out'), `${JSON.stringify({ version: versionId, view: viewId, vocabularies }, null, 2)}\n`);
    console.log(`${vocabularies.length} vocabularies mapped to ${option('--out')}`);
}

/**
 * Do what a settled mapping says, or say what it would do.
 *
 * @param {object} store
 */
async function apply(store) {
    const mappingFile = option('--mapping');
    const mapping = JSON.parse(readFileSync(mappingFile, 'utf8'));
    const only = option('--only')?.split(',') ?? null;
    const chosen = ((entry) => !only || only.includes(entry.model));
    const write2 = await import('../../src/vocabulary/store/write.js');
    const say = ((line) => console.log(`${write ? '' : '(dry run) '}${line}`));

    // ---- the vocabulary: new terms ----
    const making = new Map();
    mapping.vocabularies.filter(chosen).forEach((entry) => {
        [{ holder: entry, field: 'head' }, ...entry.values.map((value) => ({ holder: value, field: 'term' }))].forEach(({ holder, field }) => {
            if (isNew(holder[field])) making.set(`${holder[field].new.label}|${entry.model}`, { holder, field });
        });
    });
    say(`${making.size} new terms, proposed: ${[...making.values()].map(({ holder, field }) => holder[field].new.label).join(', ')}`);
    if (write && making.size) {
        const made = await write2.createTerms([...making.values()].map(({ holder, field }) => ({
            label: [{ value: holder[field].new.label, language: 'en', labelType: 'pref' }],
            definition: holder[field].new.definition ? { en: holder[field].new.definition } : {},
            note: [],
            example: [],
            status: 'proposed',
        })), ACTOR);
        [...making.values()].forEach(({ holder, field }, at) => {
            holder[field] = made.terms[at]._id;
        });
        writeFileSync(mappingFile, `${JSON.stringify(mapping, null, 2)}\n`);
        say(`made ${made.terms.length} terms; their ids are in ${mappingFile}`);
    }
    const idOf = ((term) => (isNew(term) ? `(new) ${term.new.label}` : term));

    // ---- the vocabulary: arrangements ----
    for (const entry of mapping.vocabularies.filter(chosen)) {
        const head = idOf(entry.head);
        const values = entry.values.map((value) => idOf(value.term));
        if (entry.arrange === 'set') {
            say(`${entry.name}: arrange ${head} from its ${values.length} values`);
            if (write) {
                const term = await read.getTerm(head);
                const mids = new Map(values.map((id, at) => [id, `m${at + 1}`]));
                // A value is itself alone: one carrying an arrangement of its own does not bring it here.
                const arranged = new Set([...(await read.getTerms(values)).values()].filter((one) => one.member?.length).map((one) => one._id));
                const member = entry.values.map((value, at) => ({
                    mid: `m${at + 1}`,
                    term: values[at],
                    parent: value.broader ? mids.get(idOf(entry.values.find((one) => one.model === value.broader)?.term)) ?? null : null,
                    ...(arranged.has(values[at]) ? { arrangement: 'none' } : {}),
                }));
                const { _id: _id, ...body } = term;
                await write2.replaceTerm(head, { ...body, member }, ACTOR, term.modified);
            }
        } else if (entry.arrange === 'fromView') {
            say(`${entry.name}: arrange ${head} from the rows under it in ${mapping.view}`);
            // A head arranged already, by an earlier run, is left as it is: arranging it again would fork it.
            if (write && !(await read.getTerm(head))?.member?.length) {
                const view = await read.getView(mapping.view);
                const row = view.member.find((one) => one.term === head && !one.parent);
                await write2.arrangeSubtree(mapping.view, row.mid, ACTOR);
            }
        } else if (entry.arrange === 'keep' && entry.remove?.length) {
            say(`${entry.name}: take ${entry.remove.length} terms out of ${head}'s arrangement`);
            if (write) {
                const term = await read.getTerm(head);
                const gone = new Set(term.member.filter((one) => entry.remove.includes(one.term)).map((one) => one.mid));
                const member = term.member.filter((one) => !gone.has(one.mid)).map((one) => (gone.has(one.parent) ? { ...one, parent: null } : one));
                const { _id: _id, ...body } = term;
                await write2.replaceTerm(head, { ...body, member }, ACTOR, term.modified);
            }
        }
    }

    // ---- the vocabulary: the view's rows ----
    const placing = mapping.vocabularies.filter(chosen).filter((entry) => !entry.inView && entry.arrange !== 'none');
    const heads = [...new Set(placing.map((entry) => idOf(entry.head)))];
    say(`place ${heads.length} heads in ${mapping.view}: ${placing.map((entry) => entry.name).join(', ')}`);
    if (write && heads.length) {
        const view = await read.getView(mapping.view);
        const taken = new Set(view.member.map((one) => one.mid));
        let next = view.member.length + 1;
        const rows = heads.filter((id) => !view.member.some((one) => one.term === id && !one.parent)).map((id) => {
            while (taken.has(`m${next}`)) next += 1;
            taken.add(`m${next}`);
            return { mid: `m${next}`, term: id, parent: null };
        });
        const { _id: _id, ...body } = view;
        await write2.saveView(mapping.view, { ...body, member: [...view.member, ...rows] }, ACTOR, view.modified);
    }

    // ---- the Version ----
    const settled = {
        view: mapping.view,
        vocabularies: mapping.vocabularies.filter(chosen).map((entry) => ({
            model: entry.model, head: idOf(entry.head), ...(entry.sameTerm ? { sameTerm: true } : {}), values: entry.values.map((value) => ({ model: value.model, term: idOf(value.term), ...(value.json ? { json: value.json } : {}) })),
        })),
    };
    const restamp = ((one) => ({ ...one, modified: new Date().toISOString(), modifiedBy: ACTOR }));
    const done = cvImport(fromSnapshot(await store.snapshot(versionId)), settled, restamp);
    const byField = done.changed.flatMap((one) => one.fields).reduce((counts, field) => ({ ...counts, [field]: (counts[field] ?? 0) + 1 }), {});
    say(`Version ${versionId}: ${done.changed.length} records changed (${Object.entries(byField).map(([field, count]) => `${field} on ${count}`).join(', ')}), importing from ${mapping.view}`);
    if (!done.changed.length) {
        say(`nothing to change in ${versionId}`);
        return;
    }
    if (!write) {
        say('the Version is checked and written with --write, once the vocabulary holds the new terms');
        return;
    }
    await store.checkSnapshot(toSnapshot(done.records));
    const loaded = await store.loadSnapshot(toSnapshot(done.records), { replace: true }, ACTOR);
    say(`wrote ${loaded.records} records of ${versionId}`);
}
