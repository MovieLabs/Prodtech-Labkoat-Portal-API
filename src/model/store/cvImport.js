/**
 * Make a Version's own Controlled Vocabularies imported ones: their values become the vocabulary's,
 * arranged under each head and placed in a Vocabulary Editor view, and the Version keeps only what
 * the vocabulary does not say.
 *
 * Pure: records and a settled mapping in, records out. The vocabulary's own writes (new terms,
 * arrangements, the view's rows) come first, so every id the mapping names is a vocabulary term's.
 * `tools/model/cv-import.mjs` makes the mapping, writes the vocabulary, and loads what this returns.
 *
 * @module model/store/cvImport
 */

import { record, reidentify } from './records.js';

/**
 * @typedef {object} VocabularyMapping
 * @property {string} model - The vocabulary record's key in the Version
 * @property {string} head - The term the view places, whose arrangement is its values
 * @property {boolean} [sameTerm] - The head is the model's own term become the vocabulary's: the
 *   vocabulary and the property sharing the term both take it, rather than the property being pointed
 *   at another term; any other record sharing it keeps it
 * @property {Array<{model: string, term: string, json?: object}>} values - Each value the record held,
 *   the vocabulary term it is now, and any JSON setting it needs to keep its published name
 */

/**
 * @param {Array<object>} records - Every record of one Version
 * @param {{view: string, vocabularies: VocabularyMapping[]}} mapping
 * @param {function(object): object} restamp
 * @returns {{records: Array<object>, changed: Array<{kind: string, key: string, fields: string[]}>}}
 */
export function cvImport(records, mapping, restamp) {
    let now = [...records];
    const changed = new Map();
    const note = ((kind, key, field) => {
        const was = changed.get(`${kind}|${key}`) ?? { kind, key, fields: [] };
        if (!was.fields.includes(field)) was.fields.push(field);
        changed.set(`${kind}|${key}`, was);
    });
    const versionKey = now.find((one) => one.kind === 'version').key;

    mapping.vocabularies.forEach((entry) => {
        const old = now.find((one) => one.kind === 'vocabulary' && one.key === entry.model);
        // A vocabulary holding no values of its own is imported already.
        if (!old?.body.values) return;
        // What a value carried beyond its term and broader value, and what the mapping adds, by the term it is now.
        const { values = [], valueSettings: had = {}, ...settings } = old.body;
        const kept = { ...had };
        values.forEach((value) => {
            const mapped = entry.values.find((one) => one.model === value.term);
            const { term, broader: _broader, ...blocks } = value;
            const to = mapped?.term ?? term;
            const json = { ...blocks.json, ...mapped?.json };
            const merged = { ...kept[to], ...blocks, ...(Object.keys(json).length ? { json } : {}) };
            if (Object.keys(merged).length) kept[to] = merged;
        });
        now = now.filter((one) => one !== old);
        const existing = now.find((one) => one.kind === 'vocabulary' && one.key === entry.head);
        const valueSettings = { ...kept, ...existing?.body.valueSettings };
        const body = {
            ...(existing?.body ?? settings),
            ...(Object.keys(valueSettings).length ? { valueSettings } : {}),
        };
        if (!Object.keys(valueSettings).length) delete body.valueSettings;
        now = [...now.filter((one) => one !== existing), restamp({ ...record(versionKey, 'vocabulary', entry.head, body) })];
        note('vocabulary', entry.head, 'values');
        if (entry.head !== entry.model && !entry.sameTerm) {
            note('vocabulary', entry.model, 'removed');
            now = now.map((one) => {
                if (one.kind !== 'class' || !(one.body.properties ?? []).some((row) => row.vocabulary === entry.model)) return one;
                note('class', one.key, 'vocabulary');
                const properties = one.body.properties.map((row) => (row.vocabulary === entry.model ? { ...row, vocabulary: entry.head } : row));
                return restamp({ ...one, body: { ...one.body, properties } });
            });
        }
    });

    // A local value is the vocabulary's term wherever else the Version names it: an edge's narrowing, say.
    const swaps = [
        // The model's own term become the vocabulary's: the vocabulary and the property sharing the term both take it.
        ...mapping.vocabularies.filter((entry) => entry.sameTerm && entry.head !== entry.model)
            .flatMap((entry) => ['vocabulary', 'property'].map((kind) => [entry.model, entry.head, kind])),
        ...mapping.vocabularies.flatMap((entry) => entry.values).filter((value) => value.model !== value.term).map((value) => [value.model, value.term, 'value']),
    ];
    swaps.forEach(([from, to, kind]) => {
        const done = reidentify(now, from, to, kind);
        const restamped = new Map(done.changed.map(({ now: one }) => [one, restamp(one)]));
        now = done.records.map((one) => restamped.get(one) ?? one);
        done.changed.forEach(({ now: one }) => note(one.kind, one.key, 'term'));
        done.removed.forEach((one) => note(one.kind, one.key, 'removed'));
    });

    now = now.map((one) => {
        if (one.kind !== 'version' || one.body.vocabularyView === mapping.view) return one;
        note('version', one.key, 'vocabularyView');
        return restamp({ ...one, body: { ...one.body, vocabularyView: mapping.view } });
    });
    return { records: now, changed: [...changed.values()] };
}
