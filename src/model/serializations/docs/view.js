/**
 * What an editor shows of one record as the model documents write it: the attributes table, as
 * markdown, and the reference a document puts it in with. A class's view also gives its attributes
 * and relationships tables apart (`tables`), and a Controlled Vocabulary's view gives its values table
 * (`tables.values`), which the Doc Editor draws where a document cites them.
 *
 * @module model/serializations/docs/view
 */

import { edgeNames } from '../edgeNames.js';

import { openDocs, table } from './openDocs.js';

/**
 * Every name the documents give the Version's records, for a tree drawn in them: a class by its model
 * name, an attribute as its table writes it (`Asset Structure →`, `Identifier […]`).
 *
 * @param {object} model - From `openModel`
 * @returns {{classes: object, datatypes: object, properties: object, vocabularies: object, values: object}}
 */
export function docsNames(model) {
    const docs = openDocs(model);
    const { raw } = model;
    // A property is written by its row, and a row's cardinality is the class's: the first one is shown.
    const properties = {};
    Object.keys(raw.classes).forEach((id) => docs.rows(id).filter((row) => row.property).forEach((row) => {
        properties[row.property] ??= row.plain;
    }));
    return {
        classes: Object.fromEntries(Object.keys(raw.classes).map((id) => [id, model.label(id)])),
        datatypes: Object.fromEntries(Object.keys(raw.datatypes).map((id) => [id, model.label(id)])),
        properties,
        vocabularies: Object.fromEntries(Object.keys(raw.vocabularies).map((id) => [id, model.label(id)])),
        values: {},
        // A direction is its verb's word, or the attribute holding it.
        ...edgeNames(model, ((one) => (one.end.verb ? docs.verbWord(one.end.verb) : model.label(one.end.path.at(-1)))), docs.verbWord),
    };
}

/**
 * @param {object} model - From `openModel`
 * @param {'version'|'class'|'property'|'vocabulary'|'datatype'|'edge'|'verb'} kind
 * @param {string} key
 * @returns {{facts: Array<{label: string, value: string}>, derived: object, snippet: {language: string, text: string}|null}}
 */
export function docsView(model, kind, key) {
    const docs = openDocs(model);
    const { raw } = model;
    const markdown = ((text) => ({ language: 'markdown', text }));

    if (kind === 'class') {
        const c = model.cls(key);
        const made = docs.rows(key);
        return {
            facts: [
                { label: 'In a document', value: `{{properties=${key}}}` },
                { label: 'Rows', value: `${made.length} of its own` },
                ...(c.is_a && raw.classes[c.is_a] ? [{ label: 'Inherits', value: model.ancestors(key).map((id) => model.label(id)).join(' ← ') }] : []),
            ],
            derived: {},
            snippet: markdown(docs.classMarkdown(key)),
            // Each on its own, as a document places them: `{{properties=…}}` and `{{edges=…}}`.
            tables: { properties: docs.attributesTable(key), edges: docs.relationshipsTable(key) },
        };
    }

    if (kind === 'property') {
        const on = model.holders(key);
        const cells = on.map((id) => {
            const row = model.cls(id).properties.find((one) => one.property === key);
            return [docs.linked(id), docs.attribute(row), docs.type(row), docs.description(row)];
        });
        return {
            facts: [{ label: 'A row of', value: on.map((id) => model.label(id)).join(', ') || 'no class' }],
            derived: {},
            snippet: markdown(cells.length
                ? `*${model.label(key)}, on each class it is a row of*\n\n${table(['Class', 'Attribute', 'Type', 'Notes'], cells)}`
                : `${model.label(key)} is a row of no class.`),
        };
    }

    if (kind === 'datatype') {
        const users = model.rowsOfDatatype(key).map((row) => `${model.label(row.from)} ${model.label(row.property)}`);
        return {
            facts: [{ label: 'The type of', value: users.join(', ') || 'no property' }],
            derived: {},
            snippet: markdown(docs.datatypeMarkdown(key)),
        };
    }

    if (kind === 'vocabulary') {
        const vocabulary = raw.vocabularies[key];
        const values = docs.valuesTable(key);
        const strictness = vocabulary.strictness === 'closed' ? 'enumerated: only these values are allowed' : 'suggested: other values may be used';
        return {
            facts: [
                { label: 'In a document', value: `{{values=${key}}}` },
                { label: 'Values', value: `${model.listedValues(key).length} of ${vocabulary.values.length} terms, ${strictness}` },
            ],
            derived: {},
            snippet: markdown(`*${values.caption}*\n\n${values.markdown}`),
            tables: { values },
        };
    }

    if (kind === 'edge' || kind === 'verb') {
        const mine = docs.relationshipRows().filter((row) => (kind === 'edge' ? row.edge === key : row.verbs.includes(key)));
        const edge = kind === 'edge' ? raw.edges.find((one) => one.id === key) : null;
        const property = edge?.forward.path?.[edge.forward.path.length - 1];
        const attribute = property && model.cls(edge.domain)?.properties.find((one) => one.property === property);
        const facts = kind === 'edge'
            ? [...(attribute ? [{ label: 'Attribute row', value: docs.attribute(attribute, { classId: edge.domain }) }] : []),
                { label: 'Relationships rows', value: String(mine.length) }]
            : [{ label: 'Verb', value: docs.verbWord(key) }, { label: 'Relationships rows', value: String(mine.length) }];
        return {
            facts,
            derived: {},
            snippet: mine.length ? markdown(table(['Domain', 'Relationship', 'Range', 'Notes'], mine.map((row) => row.cells))) : null,
        };
    }

    if (kind === 'version') {
        const tops = Object.keys(raw.classes).filter((id) => model.isEntity(id) && raw.classes[id].is_a && raw.classes[raw.classes[id].is_a]?.abstract)
            .sort((a, b) => model.label(a).localeCompare(model.label(b)));
        return {
            facts: [{ label: 'Entities', value: String(tops.length) }],
            derived: {},
            snippet: markdown(`*The Entities of ${raw.version.label}*\n\n${table(['Entity', 'Definition'], tops.map((id) => [docs.linked(id), model.term(id)?.definition ?? '']))}`),
        };
    }
    return { facts: [], derived: {}, snippet: null };
}
