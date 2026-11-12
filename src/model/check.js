/**
 * The model check: the shape of a model.json, then the rules the model holds itself to.
 *
 * Each finding is `{severity, where, message}`. `error` refuses a Build; `warning` is listed;
 * `release` (a Draft record) is refused only at the release cut.
 *
 * @module model/check
 */

import { readFileSync } from 'node:fs';

import Ajv2019 from 'ajv/dist/2019.js';
import addFormats from 'ajv-formats';

import { DATATYPES } from './openModel.js';

/** The compiled shape of model.json, made on first use. */
let validateShape = null;
const shapeValidator = (() => {
    if (!validateShape) {
        const ajv = new Ajv2019({ allErrors: true, strict: true });
        addFormats(ajv);
        validateShape = ajv.compile(JSON.parse(readFileSync(new URL('./format.schema.json', import.meta.url), 'utf8')));
    }
    return validateShape;
});

/**
 * Check a model. A model whose shape is wrong is reported on its shape alone.
 *
 * @param {object} model - From `openModel`
 * @returns {Array<{severity: 'error'|'warning'|'release', where: string, message: string}>}
 */
export function checkModel(model) {
    const findings = [];
    const add = ((severity, where, message) => findings.push({ severity, where, message }));
    const { raw } = model;

    const validate = shapeValidator();
    if (!validate(raw)) {
        validate.errors.forEach((err) => add('error', err.instancePath || '/', `shape: ${err.message}`));
        return findings;
    }

    const needTerm = ((id, where) => {
        if (!raw.terms[id]) add('error', where, `${id} is not a term of this model`);
    });
    const published = ((status) => status === 'published');

    Object.entries(raw.terms).forEach(([id, term]) => {
        if (!term.omcToken) add('error', id, 'has no omcToken, so it has no JSON or RDF name');
        else if ((raw.classes[id] || raw.properties[id]) && !/^[A-Za-z][A-Za-z0-9]*$/.test(term.omcToken)) {
            add('error', id, `token ${term.omcToken} is not letters and digits starting with a letter, which a JSON key and an RDF name must be`);
        }
    });

    Object.entries(raw.classes).forEach(([id, c]) => {
        needTerm(id, `class ${id}`);
        if (c.is_a && !raw.classes[c.is_a]) add('error', `class ${id}`, `is_a ${c.is_a} is not a class`);
        const chain = model.ancestors(id);
        const last = chain[chain.length - 1];
        if (chain.includes(id) || (last && raw.classes[last]?.is_a && chain.includes(raw.classes[last].is_a))) {
            add('error', `class ${id}`, 'is its own ancestor');
        }
        c.mixins.forEach((mixinId) => {
            if (raw.classes[mixinId]?.kind !== 'mixin') add('error', `class ${id}`, `takes in ${mixinId}, which is not a Mixin`);
        });
        // A Mixin is flat: no parent, no Mixins of its own, never abstract (it is never instantiated anyway).
        if (c.kind === 'mixin' && (c.is_a || c.abstract || c.mixins.length)) add('error', `class ${id}`, 'a Mixin has no parent and takes in no Mixins');
        if (c.kind === 'entity' && !c.abstract && !c.is_a) add('error', `class ${id}`, 'every Entity is a Subclass of the root Entity');
        if (c.is_a && raw.classes[c.is_a] && raw.classes[c.is_a].kind !== c.kind) {
            add('error', `class ${id}`, `is a ${c.kind} under a ${raw.classes[c.is_a].kind}`);
        }
        if (c.class_uri) add('warning', `class ${id}`, `name override: RDF class ${c.class_uri}`);
        const seen = new Set();
        model.allRows(id).forEach((row) => {
            if (!raw.properties[row.property]) add('error', `class ${id}`, `row ${row.property} is not a property`);
            if (seen.has(row.property)) add('error', `class ${id}`, `has ${model.label(row.property)} twice, counting inherited rows`);
            seen.add(row.property);
            if (row.max !== null && row.min > row.max) add('error', `class ${id}`, `${model.label(row.property)}: min above max`);
        });
        if (published(c.status) && !published(raw.terms[id]?.status)) add('error', `class ${id}`, 'Published, but its term is not');
        if (c.status === 'draft') add('release', `class ${id}`, `${model.label(id)} is a Draft`);
        // A Subclass that a value can select must be selected by exactly one value.
        const root = model.selectionRoot(id);
        if (root && root !== id) {
            const vocabulary = raw.vocabularies[model.selectorVocabulary(model.selectorOf(root))];
            const count = vocabulary.values.filter((value) => value.selects === id).length;
            if (count !== 1) add('error', `class ${id}`, `is selected by ${count} values of its parent's vocabulary, not 1`);
        }
    });

    Object.entries(raw.properties).forEach(([id, p]) => {
        needTerm(id, `property ${id}`);
        p.types.forEach((type) => {
            const classId = model.classIdOf(type);
            if (classId && !raw.classes[classId]) add('error', `property ${id}`, `type ${type} is not a class`);
            if (classId && raw.classes[classId]?.kind === 'mixin') add('error', `property ${id}`, 'a Mixin is taken in, never a type');
            if (!classId && !DATATYPES.includes(type)) add('error', `property ${id}`, `unknown datatype ${type}`);
        });
        if (p.vocabulary && !raw.vocabularies[p.vocabulary]) add('error', `property ${id}`, `vocabulary ${p.vocabulary} is missing`);
        if (p.vocabulary && p.types.some((type) => type !== 'string')) add('error', `property ${id}`, 'a vocabulary value is a string');
        const used = Object.entries(raw.classes).filter(([, c]) => c.properties.some((row) => row.property === id));
        if (!used.length) add('warning', `property ${id}`, `${model.label(id)} is on no class`);
        // A property whose value selects a Subclass holds at most one value.
        if (model.selectorVocabulary(id)) {
            used.forEach(([classId, c]) => {
                const row = c.properties.find((r) => r.property === id);
                if (row.max !== 1) add('error', `class ${classId}`, `${model.label(id)} selects a Subclass, so its max must be 1`);
            });
        }
        if (published(p.status) && !published(raw.terms[id]?.status)) add('error', `property ${id}`, 'Published, but its term is not');
        if (p.status === 'draft') add('release', `property ${id}`, `${model.label(id)} is a Draft`);
        if (p.alias) add('warning', `property ${id}`, `name override: JSON key ${p.alias}`);
        if (p.slot_uri) add('warning', `property ${id}`, `name override: RDF property ${p.slot_uri}`);
        if ((p.minimum_value !== undefined || p.maximum_value !== undefined) && !p.types.some((t) => ['integer', 'number'].includes(t))) {
            add('error', `property ${id}`, 'a value range needs a numeric type');
        }
    });

    Object.entries(raw.vocabularies).forEach(([id, vocabulary]) => {
        needTerm(id, `vocabulary ${id}`);
        const notations = new Set();
        const terms = new Set(vocabulary.values.map((value) => value.term));
        const selector = vocabulary.values.some((value) => value.selects);
        vocabulary.values.forEach((value) => {
            needTerm(value.term, `vocabulary ${id}`);
            if (notations.has(value.notation)) add('error', `vocabulary ${id}`, `notation ${value.notation} twice`);
            notations.add(value.notation);
            if (value.broader && !terms.has(value.broader)) add('error', `vocabulary ${id}`, `${value.notation}: broader ${value.broader} is not a value here`);
            if (value.selects && !raw.classes[value.selects]) add('error', `vocabulary ${id}`, `${value.notation} selects ${value.selects}, which is not a class`);
            // In RDF a value that selects a Subclass is that class, so every value of such a vocabulary names one.
            if (selector && !value.selects) add('error', `vocabulary ${id}`, `${value.notation} selects no class; every value of a vocabulary that selects Subclasses names one`);
            if (published(vocabulary.status) && !published(raw.terms[value.term]?.status)) {
                add('error', `vocabulary ${id}`, `Published, but the term for ${value.notation} is not`);
            }
        });
        if (vocabulary.status === 'draft') add('release', `vocabulary ${id}`, `${model.label(id)} is a Draft`);
    });

    // Edges: each end is held by an Entity, as an intrinsic property it has or a verb in its edges object.
    const edgeIds = new Set();
    raw.edges.forEach((edge) => {
        const where = `edge ${edge.id} ${model.label(edge.domain)} → ${model.label(edge.range)}`;
        if (edgeIds.has(edge.id)) add('error', where, 'the id is held by two edges');
        edgeIds.add(edge.id);
        [edge.domain, edge.range].forEach((id) => {
            if (!model.isEntity(id)) add('error', where, `${id} is not an Entity`);
        });
        if (edge.status === 'published' && (raw.classes[edge.domain]?.status !== 'published' || raw.classes[edge.range]?.status !== 'published')) {
            add('error', where, 'Published, but an Entity it joins is not');
        }
        if (edge.status === 'draft') add('release', where, 'the edge is a Draft');
    });
    const held = new Map();
    model.edgeEnds().forEach(({ edge, end, holder, target }) => {
        const where = `edge ${model.label(holder)} → ${model.label(target)}`;
        if (end.placement === 'property') {
            // A path that stopped reaching its target keeps its edge, flagged rather than deleted.
            if (raw.classes[holder] && !model.pathReaches(holder, end.path, target)) {
                add('error', where, `${end.path.map(model.label).join('.')} does not lead from ${model.label(holder)} to ${model.label(target)}`);
            } else if (raw.properties[end.path[end.path.length - 1]] && !model.isIntrinsic(end.path[end.path.length - 1])) {
                add('error', where, `${model.label(end.path[end.path.length - 1])} is not an intrinsic property`);
            }
            return;
        }
        // A symmetric edge (related, both ways) holds the same verb at both ends: one edge, not two.
        const key = `${holder} ${end.verb} ${target}`;
        if (held.has(key) && held.get(key) !== edge) add('error', where, `edges.${end.verb}.${model.className(target)} is held by two edges`);
        held.set(key, edge);
    });

    // Names must not collide where they are used.
    const clash = ((names, where) => {
        const seen = new Map();
        names.forEach(([name, id]) => {
            if (seen.has(name) && seen.get(name) !== id) add('error', where, `${name} names both ${seen.get(name)} and ${id}`);
            seen.set(name, id);
        });
    });
    clash(Object.keys(raw.classes).map((id) => [model.className(id), id]), 'RDF class names');
    clash(Object.keys(raw.properties).map((id) => [model.rdfPropertyName(id), id]), 'RDF property names');
    Object.keys(raw.classes).forEach((id) => clash(model.allRows(id).filter((row) => raw.properties[row.property])
        .map((row) => [model.jsonKey(row.property), row.property]), `JSON keys of ${id}`));

    return findings;
}
