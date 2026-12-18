/**
 * The model's own rules, on the slice of the v3.0 Version (`fixtures/slice.model.json`): its format,
 * what the model check finds, and what the model answers of its classes, rows, edges and
 * vocabularies (ADR-0006, type 1: rule cases). A copy of the slice the check refuses is in
 * `refusals.verify.mjs`; each serialization's rules are checked beside it.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { checkModel, checkShape } from './check.js';
import {
    DETAILS, REVISION_OF, changed, detailing, excepting, nested, presented, rowsNaming, sharedTerm, slice, specializing,
} from './fixtures/slice.mjs';
import { editingFormat, formatSchema, withRowListsInStep } from './format.js';
import { openModel } from './openModel.js';
import { SERIALIZATIONS } from './serializations/index.js';
import { openJson } from './serializations/json/index.js';
import { termEntry } from './terms.js';

const ASSET = 'mlv:c-000034';
const STRUCTURE = 'mlv:c-000035';
const raw = slice();
const model = openModel(raw);
const findings = checkModel(model);
/** The findings the check gives a model.json, at one severity, as `where: message`. */
const said = ((m, severity) => checkModel(openModel(m)).filter((one) => one.severity === severity).map((one) => `${one.where}: ${one.message}`));
/** Assert that one of `list` matches `pattern`, showing the list where none does. */
const holds = ((list, pattern) => assert.ok(list.some((one) => pattern.test(one)), `nothing matches ${pattern}:\n  ${list.join('\n  ')}`));

// ---- the format ----

const own = JSON.parse(readFileSync(new URL('./format.schema.json', import.meta.url), 'utf8'));
const format = formatSchema();

test('the model\'s own format gives no record a serialization\'s block', () => {
    const shapes = {
        version: own.properties.version,
        class: own.properties.classes.additionalProperties,
        property: own.properties.properties.additionalProperties,
        vocabulary: own.properties.vocabularies.additionalProperties,
        value: own.properties.vocabularies.additionalProperties.properties.values.items,
    };
    assert.deepStrictEqual(Object.keys(shapes).filter((kind) => shapes[kind].properties.json || shapes[kind].properties.rdf || shapes[kind].additionalProperties !== false), []);
});

test('each serialization adds its block to the records it describes, and the Version requires its settings', () => {
    assert.ok(format.properties.classes.additionalProperties.properties.json?.properties.typeField, 'JSON\'s block on a class');
    assert.ok(format.properties.properties.additionalProperties.properties.rdf?.properties.name, 'RDF\'s block on a property');
    assert.deepStrictEqual(['json', 'rdf'].filter((name) => !format.properties.version.required.includes(name)), []);
});

test('the docs block names the document a subset is, and the model\'s own format has none', () => {
    assert.ok(format.properties.version.properties.subsets.additionalProperties.properties.docs?.properties.path);
    assert.equal(own.properties.version.properties.subsets.additionalProperties.properties.docs, undefined);
});

test('an editor is offered the choices the shape gives', () => {
    const { choices } = editingFormat();
    assert.deepStrictEqual([choices.datatypes.includes('any'), choices.bases.includes('any'), choices.listed.includes('top')], [true, false, true]);
});

test('an editor is given each serialization\'s block on every kind it describes, as the serialization holds it', () => {
    const { blocks } = editingFormat();
    assert.deepStrictEqual(SERIALIZATIONS.flatMap((one) => Object.entries(one.blocks)
        .filter(([kind, block]) => blocks[one.name]?.[kind] !== block.schema)
        .map(([kind]) => `${one.name} ${kind}`)), []);
});

test('the edge facts a client is given are each edge\'s reach at both ends, and a reverse for each verb', () => {
    const facts = model.edgeFacts();
    assert.deepStrictEqual(
        [facts.reach, Object.keys(facts.reverseByVerb)],
        [Object.fromEntries(raw.edges.map((edge) => [edge.id, { domain: model.edgeReach(edge, 'domain'), range: model.edgeReach(edge, 'range') }])), Object.keys(raw.verbs)],
    );
});

const named = changed((m) => {
    m.verbs['local:shows'] = {};
    m.edges.push({
        id: 'edge:12', domain: ASSET, range: STRUCTURE, forward: { verb: 'local:shows' }, reverse: null,
    });
});
const EDGE_GROUPS = [
    ['an intrinsic edge is listed by the class whose row holds it', ASSET, model, { intrinsic: [{ edge: 'edge:11', side: 'forward' }], verbs: [], reverses: [] }],
    ['its verb back is listed by the class it reaches, as a reverse', STRUCTURE, model, { intrinsic: [], verbs: [], reverses: [{ edge: 'edge:11', side: 'reverse' }] }],
    ['an edge a verb names is listed by its domain after its intrinsic edges', ASSET, openModel(named), {
        intrinsic: [{ edge: 'edge:11', side: 'forward' }], verbs: [{ edge: 'edge:12', side: 'forward' }], reverses: [],
    }],
];
for (const [name, classId, m, wanted] of EDGE_GROUPS) test(name, () => assert.deepStrictEqual(m.classEdges(classId), wanted));

test('a class\'s intrinsic edges are listed in the order of its rows, not of the edges', () => {
    const two = openModel(changed((m) => {
        m.terms['local:basedOn'] = { label: 'Based On', definition: 'What it is made from.' };
        m.classes[ASSET].properties.unshift({ property: 'local:basedOn', types: [`class:${STRUCTURE}`], required: false });
        m.edges.push({ id: 'edge:12', domain: ASSET, range: STRUCTURE, forward: { path: ['local:basedOn'] }, reverse: null });
    }));
    assert.deepStrictEqual(two.classEdges(ASSET).intrinsic.map((one) => one.edge), ['edge:12', 'edge:11']);
});

test('the groups come in the order every reader lists them: intrinsic, verbs, then reverses', () => {
    assert.deepStrictEqual(Object.keys(model.classEdges(ASSET)), ['intrinsic', 'verbs', 'reverses']);
});

test('the edge facts give each class listing edges its groups, and no other class', () => {
    assert.deepStrictEqual(Object.keys(model.edgeFacts().byClass), [ASSET, STRUCTURE]);
});

const rowOf = ((property) => ({ property, required: false }));
const listing = { properties: [rowOf('mlv:c-000001')], json: { typeField: {}, inPropertiesObject: ['mlv:c-000001', 'local:moved'] } };
const inStep = { ...listing, json: { typeField: {}, inPropertiesObject: ['mlv:c-000001'] } };

const IN_STEP = [
    ['a class\'s lists of its own rows keep only the rows it has', () => withRowListsInStep(listing).json.inPropertiesObject, ['mlv:c-000001']],
    ['a list left empty is taken out, the rest of the block kept', () => withRowListsInStep({ ...listing, properties: [] }).json, { typeField: {} }],
    ['a class already in step is returned as it was', () => withRowListsInStep(inStep) === inStep, true],
];
for (const [name, got, wanted] of IN_STEP) test(name, () => assert.deepStrictEqual(got(), wanted));

// ---- what the check finds in the slice, and in a copy changed one way ----

test('the slice has no errors', () => assert.deepStrictEqual(said(raw, 'error'), []));

test('a Version listing the Dictionaries its terms are looked for in passes the check', () => {
    assert.deepStrictEqual(said(changed((m) => Object.assign(m.version, { dictionaries: ['omc', 'omc-model'] })), 'error'), []);
});

test('each name override is listed as a warning by its serialization', () => {
    const overrides = Object.values(raw.classes).filter((one) => one.json?.name || one.rdf?.name).length
        + Object.values(raw.properties).filter((one) => one.json?.name || one.rdf?.name).length;
    assert.equal(findings.filter((one) => /name override/.test(one.message) && one.layer === 'json').length, overrides);
});

test('a local term is the Version\'s own: the release cut asks nothing of it', () => {
    assert.deepStrictEqual(findings.filter((one) => one.severity === 'release' && /local:/.test(one.where)), []);
});

test('a term keeps the vocabulary\'s own status', () => assert.equal(termEntry({ prefLabel: [], definition: {}, status: 'review' }).status, 'review'));

test('a term the vocabulary has not yet Published is left for the release cut, its status named', () => {
    holds(said(changed((m) => Object.assign(m.terms[ASSET], { status: 'review' })), 'release'), /: the term for Asset is review in the vocabulary, not published$/);
});

/** The warnings about the slice's edge, given another edge in its place and other verbs. */
const edgeWarnings = ((edge, verbs = raw.verbs) => checkModel(openModel({ ...raw, verbs, edges: [{ ...raw.edges[0], ...edge }] }))
    .filter((one) => one.severity === 'warning' && one.where.startsWith('edge')).map((one) => one.message));

test('an edge with no inverse is warned of, and one with an inverse is not', () => {
    assert.deepStrictEqual([edgeWarnings({ reverse: null }).includes('has no inverse'), edgeWarnings({}).includes('has no inverse')], [true, false]);
});

test('a verb paired with itself is symmetric, and pairs back', () => assert.deepStrictEqual(edgeWarnings({}, { ...raw.verbs, 'local:for': { pair: 'local:for' } }), []));

test('a symmetric edge holding one verb at both ends is one edge, not two', () => {
    assert.deepStrictEqual(said(changed((m) => {
        m.edges.push({ id: 'edge:12', domain: ASSET, range: ASSET, forward: { verb: 'local:related' } });
        m.verbs['local:related'] = { pair: 'local:related' };
        m.terms['local:related'] = { label: 'Related', definition: '' };
    }), 'error'), []);
});

test('a verb not named in camelCase is a warning', () => {
    holds(said(changed((m) => Object.assign(m.terms, { [Object.keys(m.verbs)[0]]: { label: 'Features In', definition: '' } })), 'warning'), /not written in camelCase \(featuresIn\)/);
});

test('a default verb that is not one of the Version\'s verbs is an error, and one among them passes', () => {
    const aboutDefault = ((verb) => checkModel(openModel(changed((m) => Object.assign(m.version, { defaultVerb: verb }))))
        .filter((one) => one.message.includes('default verb')).map((one) => one.severity));
    assert.deepStrictEqual([aboutDefault('local:nothing'), aboutDefault('local:for')], [['error'], []]);
});

test('a union of datatypes is allowed', () => {
    assert.deepStrictEqual(said(changed((m) => rowsNaming(m, 'mlv:c-0003e4').forEach((row) => {
        row.types = ['string', 'datatype:local:levelOfDetailRange'];
    })), 'error'), []);
});

test('a named datatype beside its own base is a warning: the restriction does nothing', () => {
    holds(said(changed((m) => rowsNaming(m, 'mlv:c-0003e4').forEach((row) => {
        row.types = ['integer', 'datatype:local:levelOfDetailRange'];
    })), 'warning'), /holds integer and .*restriction does nothing/);
});

test('each class in a cycle is its own ancestor, and one that only leads into it is not', () => {
    const looped = changed((m) => {
        m.classes['mlv:c-000043'].is_a = 'mlv:c-00003D';
        m.classes['mlv:c-00003D'].is_a = 'mlv:c-000043';
        m.classes['mlv:c-0003ef'].is_a = 'mlv:c-000043';
    });
    assert.deepStrictEqual(checkModel(openModel(looped)).filter((one) => one.message === 'is its own ancestor').map((one) => one.where).sort(), ['class mlv:c-00003D', 'class mlv:c-000043']);
});

test('a subset, a colour and a merge key on an Entity pass the check', () => assert.deepStrictEqual(said(presented(), 'error'), []));

test('once the Version declares subsets, a class in none is warned of, and one in a subset is not', () => {
    const unfiled = checkModel(openModel(presented())).filter((one) => one.severity === 'warning' && / is in no subset$/.test(one.message)).map((one) => one.where);
    assert.deepStrictEqual([unfiled.includes('class mlv:c-000035'), unfiled.includes('class mlv:c-000034')], [true, false]);
});

test('a subset inside another, and a property filed in two, pass the check', () => {
    const filed = presented();
    filed.version.subsets.AssetFunctions = { title: 'Asset Functions', parent: 'Asset', rank: 0 };
    filed.properties['mlv:c-0003AC'] = { inSubset: ['Asset', 'AssetFunctions'] };
    assert.deepStrictEqual(said(filed, 'error'), []);
});

test('a Property class no property holds is warned of, and one held through a class beneath it is not', () => {
    const orphaned = changed((m) => {
        m.terms['local:orphan'] = { label: 'Orphan', definition: '' };
        m.classes['local:orphan'] = { abstract: false, is_a: null, properties: [] };
    });
    const unheld = checkModel(openModel(orphaned)).filter((one) => one.severity === 'warning' && / is held by no property$/.test(one.message)).map((one) => one.where);
    assert.deepStrictEqual(unheld, ['class local:orphan']);
});

test('one term used by two classes holding different things passes the check', () => assert.deepStrictEqual(said(sharedTerm(), 'error'), []));

test('rows over abstract and concrete Entities, and Specializations of an inherited row, pass the check', () => assert.deepStrictEqual(said(specializing(), 'error'), []));

/** [what a Specialization does wrong, it, the finding's severity, what the finding says] */
const SPECIALIZED_WRONG = [
    ['names a row the class does not have', { property: 'mlv:c-000035', range: ASSET }, 'error', /has no Asset Structure row/],
    ['is to a class the row does not hold', { property: 'local:includes', range: 'mlv:c-00004D' }, 'error', /not a class the row holds/],
    ['is narrowed to a term its range cannot be', { property: 'local:includes', range: STRUCTURE, narrow: 'local:cg' }, 'error', /neither a value/],
];
for (const [name, one, severity, pattern] of SPECIALIZED_WRONG) {
    test(`a Specialization that ${name} is an ${severity}`, () => holds(said(specializing([one]), severity), pattern));
}
test('a Specialization given twice is a warning', () => {
    const twice = { property: 'local:includes', range: ASSET };
    holds(said(specializing([twice, twice]), 'warning'), /Includes to Asset twice/);
});

test('a root\'s rows written in its properties object pass the check', () => {
    assert.deepStrictEqual(said(changed((m) => Object.assign(m.classes[STRUCTURE].json, { inPropertiesObject: ['local:assetStructureName'] })), 'error'), []);
});

// ---- what a finding is about ----

const aboutOf = ((m, which) => checkModel(openModel(m)).find(which)?.about ?? null);
const [firstRow, secondRow] = raw.classes[ASSET].properties;

const ABOUT = [
    [
        'a clash of JSON keys is about the class and both properties',
        () => aboutOf(changed((m) => {
            m.properties[secondRow.property] = { ...m.properties[secondRow.property], json: { name: openJson(model).jsonKey(firstRow.property) } };
        }), (one) => one.where === `JSON keys of ${ASSET}`),
        [{ kind: 'class', key: ASSET }, { kind: 'property', key: firstRow.property }, { kind: 'property', key: secondRow.property }],
    ],
    [
        'a finding about a subset is about the Version, whose settings declare it',
        () => aboutOf(changed((m) => {
            m.version.subsets = { ...m.version.subsets, LoopA: { rank: 98, parent: 'LoopB' }, LoopB: { rank: 99, parent: 'LoopA' } };
        }), (one) => one.message === 'sits inside itself'),
        [{ kind: 'version' }],
    ],
    ['a shape error in a term is about the records keyed by it, not the term', () => checkShape(changed((m) => { m.terms[ASSET].gadget = true; }))[0]?.about, [{ kind: 'class', key: ASSET }]],
    ['a shape error is about the record its path falls in', () => checkShape(changed((m) => { m.classes[ASSET].gadget = true; }))[0]?.about, [{ kind: 'class', key: ASSET }]],
];
for (const [name, got, wanted] of ABOUT) test(name, () => assert.deepStrictEqual(got(), wanted));

test('a name given to three classes is one finding about all three', () => {
    const three = Object.keys(raw.classes).slice(0, 3);
    const clashes = checkModel(openModel(changed((m) => three.forEach((id) => Object.assign(m.classes[id], { rdf: { ...m.classes[id].rdf, name: 'Clashed' } })))))
        .filter((one) => one.message.startsWith('Clashed names'));
    assert.equal(clashes.length, 1);
    assert.deepStrictEqual(three.filter((id) => !clashes[0].about.some((one) => one.kind === 'class' && one.key === id)), []);
});

// ---- what the model answers ----

test('a class is an Entity beneath the Version\'s root Entity, and otherwise a Property class', () => {
    assert.deepStrictEqual(['mlv:c-000552', 'mlv:c-000043', 'mlv:c-000020'].map((id) => model.kindOf(id)), ['entity', 'entity', 'propertyClass']);
});

test('a row path may go on through a row only a Subclass of the held class has', () => {
    const { choices } = model.pathChoices(ASSET, [STRUCTURE]);
    assert.equal(choices.length, 2);
    assert.ok(choices[1].some((one) => one.property === 'mlv:c-000443'), 'a Subclass\'s row is offered');
    assert.equal(choices[0].find((one) => one.property === STRUCTURE)?.leadsOn, true);
});

test('a row path ends where its last row holds no class, and not where a step is no choice', () => {
    const toValue = model.pathChoices(ASSET, [STRUCTURE]).choices[1].find((one) => !one.leadsOn);
    assert.deepStrictEqual([[STRUCTURE, toValue.property], [STRUCTURE], ['local:nothing']].map((path) => Boolean(model.pathChoices(ASSET, path).ends)), [true, false, false]);
});

test('Subclasses of the same rank are ordered by name', () => {
    const tied = changed((m) => Object.values(m.classes).forEach((one) => Reflect.deleteProperty(one, 'rank')));
    const names = openModel(tied).subclasses(STRUCTURE).map((id) => tied.terms[id]?.label ?? id);
    assert.deepStrictEqual(names, [...names].sort(new Intl.Collator('en', { sensitivity: 'base', numeric: true }).compare));
});

test('a ranked Subclass comes first, and those with no rank keep model order after it', () => {
    const parent = Object.keys(raw.classes).find((id) => model.subclasses(id).length > 1);
    const [first, ...rest] = model.subclasses(parent);
    const last = rest.at(-1);
    assert.deepStrictEqual(openModel(changed((m) => Object.assign(m.classes[last], { rank: 0 }))).subclasses(parent), [last, first, ...rest.slice(0, -1)]);
});

test('an edge naming no reverse takes its forward verb\'s pair', () => {
    const ends = openModel({
        ...raw,
        verbs: { 'local:for': { pair: 'local:has' }, 'local:has': { pair: 'local:for' } },
        terms: { ...raw.terms, 'local:has': { label: 'Has', definition: '' } },
        edges: [{ id: 'edge:19', domain: STRUCTURE, range: ASSET, forward: { verb: 'local:for' } }],
    }).edgeEnds();
    assert.deepStrictEqual([ends.length, ends[1].end.verb], [2, 'local:has']);
});

test('an edge reaches the Subclasses of its end, less its exceptions, theirs, and the classes above them', () => {
    const m = openModel(excepting());
    const reach = m.edgeReach(m.raw.edges.at(-1), 'range');
    assert.deepStrictEqual(['mlv:c-000552', ASSET, STRUCTURE].map((id) => reach.includes(id)), [false, true, false]);
});

test('a vocabulary lists the values its listing names', () => {
    const { id, raw: listed } = nested('narrowest');
    assert.deepStrictEqual(openModel(listed).listedValues(id).map((one) => one.term), ['local:cube']);
});

// A row's links to an Entity, as the edges recording them say.
const unused = Object.keys(raw.terms).filter((id) => !raw.classes[STRUCTURE].properties.some((row) => row.property === id)
    && !raw.classes[id] && !raw.verbs[id] && !raw.vocabularies[id]);
const [p1, p2, p3] = unused;
const rowTo = ((property, target) => ({ property, types: [`class:${target}`], required: false }));
const bothRows = { id: 'x:both', domain: ASSET, range: STRUCTURE, forward: { path: [p1] }, reverse: { path: [p2] } };
const fromReverse = { id: 'x:back', domain: STRUCTURE, range: ASSET, forward: { verb: 'local:for' }, reverse: { path: [p3] } };
const otherVerb = { id: 'x:other', domain: STRUCTURE, range: ASSET, forward: { verb: 'local:has' }, reverse: { path: [p3] } };
/** The slice with rows p1 and p3 on Asset and p2 on Asset Structure, and these edges. */
const linked = ((...edges) => openModel(changed((m) => {
    m.classes[ASSET].properties.push(rowTo(p1, STRUCTURE), rowTo(p3, STRUCTURE));
    m.classes[STRUCTURE].properties.push(rowTo(p2, ASSET));
    m.edges.push(...edges);
})));

const LINKS = [
    [
        'an edge whose two directions are rows records both, each with the other as its inverse',
        () => linked(bothRows, fromReverse).recordedLinks(bothRows).map((one) => `${one.holder === ASSET ? 'asset' : 'structure'} ${one.side} ${one.inverse}`),
        ['asset forward path', 'structure reverse path'],
    ],
    ['so neither of its rows is unrecorded', () => linked(bothRows, fromReverse).unrecordedLinks().filter((one) => [p1, p2].includes(one.property)), []],
    ['a row on an edge\'s reverse side has the forward direction as its inverse', () => linked(bothRows, fromReverse).rowInverses(ASSET, p3), ['local:for']],
    ['a row whose edges disagree has each inverse, so a new edge for it takes none', () => linked(bothRows, fromReverse, otherVerb).rowInverses(ASSET, p3), ['local:for', 'local:has']],
];
for (const [name, got, wanted] of LINKS) test(name, () => assert.deepStrictEqual(got(), wanted));

// A Property class's row to an Entity: Asset and Asset Structure each hold Details, whose Revision Of holds an Asset.
const throughDetails = { id: 'x:revision', domain: ASSET, range: ASSET, forward: { path: [DETAILS, REVISION_OF] }, reverse: { verb: 'local:for' } };
/** `detailing`, Asset Structure holding Details too, changed by `more`, with these edges. */
const detailed = ((more, ...edges) => openModel(detailing((m) => {
    m.classes[STRUCTURE].properties.push(rowTo(DETAILS, DETAILS));
    more(m);
    m.edges.push(...edges);
})));
const d3 = REVISION_OF;
const asLinks = ((links) => links.map((one) => `${one.holder === ASSET ? 'asset' : 'structure'} ${one.path.length} ${one.owner === DETAILS ? 'details' : one.owner}`));

const NESTED_LINKS = [
    ['a Property class\'s row to an Entity is a link from each Entity holding the class, the row its last step',
        () => asLinks(detailed(() => {}).unrecordedLinks().filter((one) => one.property === d3)), ['asset 2 details', 'structure 2 details']],
    ['an edge along the path records it from the Entity it starts at, and its other direction is the row\'s inverse',
        () => [asLinks(detailed(() => {}, throughDetails).unrecordedLinks().filter((one) => one.property === d3)), detailed(() => {}, throughDetails).rowInverses(DETAILS, d3)],
        [['structure 2 details'], ['local:for']]],
    ['the links through a class are those its rows start, carry or end', () => asLinks(detailed(() => {}).intrinsicLinks(DETAILS)), ['asset 2 details', 'structure 2 details']],
    ['a Property class holding itself is not entered again from its own row', () => asLinks(detailed((m) => m.classes[DETAILS].properties.push(rowTo(DETAILS, DETAILS)))
        .unrecordedLinks().filter((one) => one.property === d3)), ['asset 2 details', 'structure 2 details']],
    ['an Entity holds the Property classes its rows reach, and no other', () => {
        const m = detailed((one) => {
            one.terms['local:loose'] = { label: 'Loose', definition: '' };
            one.classes['local:loose'] = { abstract: false, is_a: null, properties: [rowTo(d3, ASSET)] };
        });
        return [m.heldClasses().includes(DETAILS), m.heldClasses().includes('local:loose')];
    }, [true, false]],
];
for (const [name, got, wanted] of NESTED_LINKS) test(name, () => assert.deepStrictEqual(got(), wanted));

test('a term naming a class and a vocabulary is an error; one shared with a property or a value is not', () => {
    const m = openModel(detailing((one) => {
        const [vocabulary] = Object.entries(one.vocabularies).filter(([, v]) => v.values?.length).map(([id]) => id);
        one.vocabularies[vocabulary].values.push({ term: DETAILS, broader: null });
        one.vocabularies[REVISION_OF] = { strictness: 'suggested', values: [] };
        one.classes[REVISION_OF] = { abstract: false, is_a: null, properties: [] };
    }));
    assert.deepStrictEqual(checkModel(m).filter((f) => /refers to each by its term/.test(f.message)).map((f) => f.message), [
        'the term Revision Of (local:revisionOf) is a class and a Controlled Vocabulary: the model refers to each by its term, so each needs a term of its own',
    ]);
});

// A class holds a term once. Digital Object is an Asset Structure, and inherits its Asset Structure Name.
const DIGITAL_OBJECT = 'mlv:c-000481';
const inheritedRow = raw.classes[STRUCTURE].properties[0];
const HELD_TWICE = [
    ['a class with one row for each term holds none twice', () => model.heldTwice(DIGITAL_OBJECT), []],
    [
        'a row of a class\'s own for a term it inherits holds that term twice',
        () => openModel(changed((m) => { m.classes[DIGITAL_OBJECT].properties.push({ ...inheritedRow }); })).heldTwice(DIGITAL_OBJECT),
        [inheritedRow.property],
    ],
    [
        'so do two rows of its own for one term',
        () => openModel(changed((m) => { m.classes[ASSET].properties.push({ ...m.classes[ASSET].properties[0] }); })).heldTwice(ASSET),
        [raw.classes[ASSET].properties[0].property],
    ],
];
for (const [name, got, wanted] of HELD_TWICE) test(name, () => assert.deepStrictEqual(got(), wanted));
