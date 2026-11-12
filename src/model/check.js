/**
 * The model check: the shape of a model.json, the rules the model holds itself to, then what each
 * serialization needs of it.
 *
 * Each finding is `{severity, where, message, layer}`, `layer` being `model` or the serialization
 * that raised it. `error` refuses a Build; `warning` is listed; `release` (a Draft record) is
 * refused only at the release cut.
 *
 * @module model/check
 */

import Ajv2019 from 'ajv/dist/2019.js';
import addFormats from 'ajv-formats';

import { formatSchema } from './format.js';
import { DATATYPES } from './openModel.js';
import { isWords } from './serializations/casing.js';
import { SERIALIZATIONS } from './serializations/index.js';

/** The compiled shape of model.json, made on first use. */
let validateShape = null;
const shapeValidator = (() => {
    if (!validateShape) {
        const ajv = new Ajv2019({ allErrors: true, strict: true });
        addFormats(ajv);
        validateShape = ajv.compile(formatSchema());
    }
    return validateShape;
});

/**
 * Check a model. A model whose shape is wrong is reported on its shape alone.
 *
 * @param {object} model - From `openModel`
 * @returns {Array<{severity: 'error'|'warning'|'release', where: string, message: string, layer: string}>}
 */
export function checkModel(model) {
    const findings = [];
    const add = ((severity, where, message) => findings.push({
        severity, where, message, layer: 'model',
    }));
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
    /** A model name every serialization derives from must be written in words. */
    const inWords = ((id, where) => {
        if (raw.terms[id] && !isWords(raw.terms[id].label)) add('warning', where, `its name "${raw.terms[id].label}" is not written in words, so the names derived from it may not be what is meant`);
    });

    Object.entries(raw.classes).forEach(([id, c]) => {
        needTerm(id, `class ${id}`);
        inWords(id, `class ${id}`);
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
        const seen = new Set();
        model.allRows(id).forEach((row) => {
            if (!raw.properties[row.property]) add('error', `class ${id}`, `row ${row.property} is not a property`);
            if (seen.has(row.property)) add('error', `class ${id}`, `has ${model.label(row.property)} twice, counting inherited rows`);
            seen.add(row.property);
            if (row.max !== null && row.min > row.max) add('error', `class ${id}`, `${model.label(row.property)}: min above max`);
        });
        if (published(c.status) && !published(raw.terms[id]?.status)) add('error', `class ${id}`, 'Published, but its term is not');
        if (c.status === 'draft') add('release', `class ${id}`, `${model.label(id)} is a Draft`);
    });

    Object.entries(raw.properties).forEach(([id, p]) => {
        needTerm(id, `property ${id}`);
        inWords(id, `property ${id}`);
        p.types.forEach((type) => {
            const classId = model.classIdOf(type);
            if (classId && !raw.classes[classId]) add('error', `property ${id}`, `type ${type} is not a class`);
            if (classId && raw.classes[classId]?.kind === 'mixin') add('error', `property ${id}`, 'a Mixin is taken in, never a type');
            if (!classId && !DATATYPES.includes(type)) add('error', `property ${id}`, `unknown datatype ${type}`);
        });
        if (p.types.includes('boolean') && raw.terms[id] && !/^Is\b/.test(raw.terms[id].label)) {
            add('warning', `property ${id}`, `a boolean's name starts with "Is": "${raw.terms[id].label}"`);
        }
        if (p.vocabulary && !raw.vocabularies[p.vocabulary]) add('error', `property ${id}`, `vocabulary ${p.vocabulary} is missing`);
        if (p.vocabulary && p.types.some((type) => type !== 'string')) add('error', `property ${id}`, 'a vocabulary value is a string');
        const used = Object.values(raw.classes).some((c) => c.properties.some((row) => row.property === id));
        if (!used) add('warning', `property ${id}`, `${model.label(id)} is on no class`);
        if (published(p.status) && !published(raw.terms[id]?.status)) add('error', `property ${id}`, 'Published, but its term is not');
        if (p.status === 'draft') add('release', `property ${id}`, `${model.label(id)} is a Draft`);
        if ((p.minimum_value !== undefined || p.maximum_value !== undefined) && !p.types.some((t) => ['integer', 'number'].includes(t))) {
            add('error', `property ${id}`, 'a value range needs a numeric type');
        }
    });

    Object.entries(raw.vocabularies).forEach(([id, vocabulary]) => {
        needTerm(id, `vocabulary ${id}`);
        inWords(id, `vocabulary ${id}`);
        const terms = new Set();
        vocabulary.values.forEach((value) => {
            needTerm(value.term, `vocabulary ${id}`);
            if (terms.has(value.term)) add('error', `vocabulary ${id}`, `${model.label(value.term)} is a value twice`);
            terms.add(value.term);
        });
        vocabulary.values.forEach((value) => {
            if (value.broader && !terms.has(value.broader)) add('error', `vocabulary ${id}`, `${model.label(value.term)}: broader ${value.broader} is not a value here`);
            const above = new Set();
            for (let at = value.broader; at && !above.has(at); at = vocabulary.values.find((one) => one.term === at)?.broader) above.add(at);
            if (above.has(value.term)) add('error', `vocabulary ${id}`, `${model.label(value.term)} is broader than itself`);
            if (published(vocabulary.status) && !published(raw.terms[value.term]?.status)) {
                add('error', `vocabulary ${id}`, `Published, but the term for ${model.label(value.term)} is not`);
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
        if (held.has(key) && held.get(key) !== edge) add('error', where, `${end.verb} to ${model.label(target)} is held by two edges`);
        held.set(key, edge);
    });

    // What each serialization needs of the model; a model it cannot write is refused like any other.
    SERIALIZATIONS.forEach((serialization) => serialization.check(model)
        .forEach((finding) => findings.push({ ...finding, layer: serialization.name })));

    return findings;
}
