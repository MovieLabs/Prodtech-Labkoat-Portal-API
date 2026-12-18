/**
 * The documents' serialization: what it writes for each record of the slice, and the Tables a
 * document cites (ADR-0006, type 6: generated output).
 *
 * What it writes is kept in `docs.verify.mjs.snapshot`. After a deliberate change to the documents,
 * read the difference, then rewrite the snapshot with
 * `node --test --test-update-snapshots src/model/serializations/docs/docs.verify.mjs`.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
    MATERIAL_SET, changed, nested, slice, specializing,
} from '../../fixtures/slice.mjs';
import { openModel } from '../../openModel.js';
import { toRecords } from '../../store/records.js';
import { SERIALIZATIONS } from '../index.js';

import { openDocs } from './openDocs.js';

const docs = SERIALIZATIONS.find((one) => one.name === 'docs');
const raw = slice();
const model = openModel(raw);

/** The slice with a verb edge from Asset to Asset Structure, its far end narrowed and a note on it. */
const related = openModel(changed((m) => {
    m.verbs = { ...m.verbs, 'local:has': { pair: 'local:for' }, 'local:for': { pair: 'local:has' } };
    m.terms['local:has'] = { label: 'Has', definition: '' };
    m.edges.push({
        id: 'edge:14', domain: 'mlv:c-000034', range: 'mlv:c-000035', forward: { verb: 'local:has' }, narrow: { range: 'local:mesh' }, docs: { note: 'A note.' },
    });
}));

const viewOf = ((m, kind, key) => docs.view(m, kind, key)?.snippet?.text ?? '');

/** Keeps text as written in the snapshot, rather than as a quoted string. */
const AS_WRITTEN = { serializers: [(text) => text] };

test('every record of the slice, as the documents write it', (t) => {
    const written = toRecords(raw)
        .map(({ kind, key }) => ({ kind, key, text: viewOf(model, kind, key) }))
        .filter((one) => one.text)
        .map(({ kind, key, text }) => `## ${kind} ${key}\n\n${text}`);
    t.assert.snapshot(written.join('\n\n'), AS_WRITTEN);
});

test('a verb edge is a row from its domain, its reverse after it, its far end narrowed, its note last', (t) => {
    t.assert.snapshot(viewOf(related, 'class', 'mlv:c-000034'), AS_WRITTEN);
});

test('a class\'s properties and relationships are Tables apart, as a document cites them', () => {
    const tables = openDocs(related);
    const properties = tables.tableFor('properties', 'mlv:c-000034');
    const edges = tables.tableFor('edges', 'mlv:c-000034');
    assert.match(properties.caption, /^Attributes for Asset/);
    assert.doesNotMatch(properties.markdown, /Relationships for/);
    assert.equal(edges.caption, 'Relationships for Asset');
    assert.match(edges.markdown, /has→\[…\]<br>←for\[…\]/);
});

test('a verb\'s direction limited to one is written without […]', () => {
    const limited = openModel(changed((m) => {
        m.verbs = { ...m.verbs, 'local:has': { pair: 'local:for' }, 'local:for': { pair: 'local:has' } };
        m.terms['local:has'] = { label: 'Has', definition: '' };
        m.edges.push({ id: 'edge:14', domain: 'mlv:c-000034', range: 'mlv:c-000035', forward: { verb: 'local:has', cardinality: { minItems: 0, maxItems: 1 } } });
    }));
    assert.match(openDocs(limited).tableFor('edges', 'mlv:c-000034').markdown, /has→<br>←for\[…\]/);
});

test('a row a class specializes is written once per Specialization, named on the first, said to be suggested', () => {
    const { markdown } = openDocs(openModel(specializing())).tableFor('properties', MATERIAL_SET);
    assert.deepStrictEqual(markdown.split('\n').slice(2, 4), [
        '| Includes → […] | [*Asset\\[CG\\]*](mlv:c-000034) | Suggested; any [*Entity*](mlv:c-000552) is valid. The models it is made of. |',
        '|  | [*Asset Structure*](mlv:c-000035) | Suggested; any [*Entity*](mlv:c-000552) is valid. |',
    ]);
});

test('an attribute is named as text, its table being where it is defined; its type is linked', () => {
    const { markdown } = openDocs(model).tableFor('properties', 'mlv:c-000034');
    const names = markdown.split('\n').slice(2).map((line) => line.split(' | ')[0]);
    names.forEach((name) => assert.doesNotMatch(name, /\]\(/));
    assert.match(markdown, /\| Asset Structure →<br>←for \| \[\*Asset Structure\*\]\(mlv:c-000035\) \|/);
});

test('the inherited table is one table: the own rows, then a marked row naming each class inherited from, nearest parent first, and its rows', () => {
    const tables = openDocs(model);
    const { caption, markdown } = tables.tableFor('inherited', 'mlv:c-000043');
    const own = tables.tableFor('properties', 'mlv:c-000043');
    assert.equal(caption, own.caption);
    assert.ok(markdown.startsWith(`${own.markdown}\n`));
    const lines = markdown.split('\n');
    assert.ok(lines.every((line) => line.startsWith('|')), 'nothing but table lines');
    const named = lines.flatMap((line, at) => (line.startsWith('| <!-- inherited -->') ? [[line, at]] : []));
    assert.deepStrictEqual(named.map(([line]) => line), [
        '| <!-- inherited -->**Inherited from Asset Structure (1 attribute)** |  |  |',
        '| <!-- inherited -->**Inherited from Entity (3 attributes)** |  |  |',
    ]);
    const entityRows = tables.tableFor('properties', 'mlv:c-000552').markdown.split('\n\nSubclasses')[0].split('\n').slice(2);
    assert.deepStrictEqual(lines.slice(named[1][1] + 1), entityRows);
});

test('an inherited table of a class with no rows of its own says so in its first row', () => {
    const lines = openDocs(model).tableFor('inherited', 'mlv:c-000481').markdown.split('\n');
    assert.equal(lines[2], '| *No attributes of its own.* |  |  |');
    assert.match(lines[3], /^\| <!-- inherited -->\*\*Inherited from Asset Structure/);
});

test('a class that inherits nothing has an inherited table with no group', () => {
    assert.doesNotMatch(openDocs(model).tableFor('inherited', 'mlv:c-000552').markdown, /inherited/);
});

test('a class with no relationships has a Table saying so, though its own view leaves the section out', () => {
    assert.deepStrictEqual(openDocs(model).tableFor('edges', 'mlv:c-000034'), { caption: 'Relationships for Asset', markdown: 'No relationships.' });
    assert.doesNotMatch(viewOf(model, 'class', 'mlv:c-000034'), /Relationships for/);
});

test('a values table indents each term beneath its broader one, those that are not values in italics and noted', () => {
    const { id, raw: listed } = nested('narrowest');
    const m = openModel(listed);
    const { caption, markdown } = openDocs(m).valuesTable(id);
    assert.equal(caption, `Values of ${m.label(id)} (suggested)`);
    assert.deepStrictEqual(['| *Mesh* |', '| &emsp;*NURBS Surface* |', '| &emsp;&emsp;Cube |', 'Terms in italics group', '**Definition**'].filter((line) => !markdown.includes(line)), []);
});

test('a values table has no Definition column where no term has a definition', () => {
    const { id, raw: listed } = nested('narrowest');
    ['local:mesh', 'local:nurbsSurface', 'local:cube'].forEach((term) => Object.assign(listed.terms[term], { definition: '' }));
    assert.doesNotMatch(openDocs(openModel(listed)).valuesTable(id).markdown, /\*\*Definition\*\*/);
});

/** [case, the Table asked for, the record, why it is refused] */
const REFUSED = [
    ['the values of a term that is not a Controlled Vocabulary', 'values', 'mlv:c-000034', /is not a Controlled Vocabulary of this Version, so it has no values/],
    ['the edges of a term that is not a class', 'edges', 'mlv:c-0000zz', /is not a class in the entity structure, so it has no edges/],
    ['a view no document draws', 'rows', 'mlv:c-000034', /draws no rows table; it draws properties, inherited, edges, values/],
    ['a name every object answers to', 'toString', 'mlv:c-000034', /draws no toString table/],
];

for (const [name, table, key, why] of REFUSED) {
    test(`a Table is refused, saying why, for ${name}`, () => assert.match(openDocs(model).tableFor(table, key).refused, why));
}
