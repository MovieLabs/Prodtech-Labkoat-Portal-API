/**
 * The model check: the shape of a model.json, the rules the model holds itself to, then what each
 * serialization needs of it.
 *
 * Each finding is `{severity, where, message, layer}`, `layer` being `model` or the serialization
 * that raised it. `error` refuses a Build; `warning` is listed; `release` is refused only at the
 * release cut: a term or an edge the Line proposes, or one its owner (the vocabulary, the Edge
 * Editor) has not Published, since a Line releases only settled terms and edges.
 *
 * @module model/check
 */

import Ajv2019 from 'ajv/dist/2019.js';
import addFormats from 'ajv-formats';

import { formatSchema } from './format.js';
import { isWords } from './serializations/casing.js';
import { SERIALIZATIONS } from './serializations/index.js';
import { isProposed, isSettled } from './terms.js';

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
 * Check a model.json's shape alone: what a store refuses to save.
 *
 * @param {object} raw - A model.json
 * @returns {Array<{severity: 'error', where: string, message: string, layer: 'model'}>}
 */
export function checkShape(raw) {
    const validate = shapeValidator();
    if (validate(raw)) return [];
    return validate.errors.map((err) => ({
        severity: 'error', where: err.instancePath || '/', message: `shape: ${err.message}`, layer: 'model',
    }));
}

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

    const shape = checkShape(raw);
    if (shape.length) return shape;

    const needTerm = ((id, where) => {
        if (!raw.terms[id]) add('error', where, `${id} is not a term of this model`);
    });
    /** A record's term must be the vocabulary's, and Published (or Deprecated) there, before the Line is released. */
    const settled = ((id, where) => {
        if (!raw.terms[id]) return;
        if (isProposed(id)) add('release', where, `the term for ${model.label(id)} is proposed by this Line and is not in the vocabulary yet`);
        else if (!isSettled(raw.terms[id].status)) add('release', where, `the term for ${model.label(id)} is ${raw.terms[id].status} in the vocabulary, not published`);
    });

    const root = raw.line.entity;
    if (!raw.classes[root]) add('error', 'line', `its root Entity ${root} is not a class`);
    else if (raw.classes[root].is_a || raw.classes[root].mixin) add('error', 'line', `its root Entity ${model.label(root)} has a parent or is a Mixin`);
    /** A model name every serialization derives from must be written in words. */
    const inWords = ((id, where) => {
        if (raw.terms[id] && !isWords(raw.terms[id].label)) add('warning', where, `its name "${raw.terms[id].label}" is not written in words, so the names derived from it may not be what is meant`);
    });

    Object.entries(raw.classes).forEach(([id, c]) => {
        needTerm(id, `class ${id}`);
        inWords(id, `class ${id}`);
        if (c.is_a && !raw.classes[c.is_a]) add('error', `class ${id}`, `is_a ${c.is_a} is not a class`);
        // A class that only leads into a cycle is not reported: each class in the cycle is.
        if (model.ancestors(id).includes(id)) add('error', `class ${id}`, 'is its own ancestor');
        c.mixins.forEach((mixinId) => {
            if (!raw.classes[mixinId]?.mixin) add('error', `class ${id}`, `takes in ${mixinId}, which is not a Mixin`);
        });
        // A Mixin is flat: no parent, no Mixins of its own, never abstract (it is never instantiated anyway).
        if (c.mixin && (c.is_a || c.abstract || c.mixins.length)) add('error', `class ${id}`, 'a Mixin has no parent and takes in no Mixins');
        if (c.is_a && raw.classes[c.is_a]?.mixin) add('error', `class ${id}`, `is a Subclass of ${model.label(c.is_a)}, which is a Mixin`);
        (c.inSubset ?? []).forEach((name) => {
            if (!raw.line.subsets?.[name]) add('error', `class ${id}`, `is in the subset ${name}, which the Line does not declare`);
        });
        if (c.presentation && !model.isEntity(id)) add('error', `class ${id}`, 'has a presentation, which only an Entity has');
        const seen = new Set();
        model.allRows(id).forEach((row) => {
            if (!raw.properties[row.property]) add('error', `class ${id}`, `row ${row.property} is not a property`);
            if (seen.has(row.property)) add('error', `class ${id}`, `has ${model.label(row.property)} twice, counting inherited rows`);
            seen.add(row.property);
            const range = row.cardinality;
            if (range && range.maxItems !== null && range.minItems > range.maxItems) {
                add('error', `class ${id}`, `${model.label(row.property)}: its list holds at least ${range.minItems} but at most ${range.maxItems}`);
            }
        });
        settled(id, `class ${id}`);
    });

    Object.entries(raw.properties).forEach(([id, p]) => {
        needTerm(id, `property ${id}`);
        inWords(id, `property ${id}`);
        p.types.forEach((type) => {
            const classId = model.classIdOf(type);
            const named = model.datatypeIdOf(type);
            if (classId && !raw.classes[classId]) add('error', `property ${id}`, `type ${type} is not a class`);
            if (classId && raw.classes[classId]?.mixin) add('error', `property ${id}`, 'a Mixin is taken in, never a type');
            if (named && !raw.datatypes[named]) add('error', `property ${id}`, `type ${type} is not a datatype of this Line`);
        });
        if (p.types.includes('boolean') && raw.terms[id] && !/^Is\b/.test(raw.terms[id].label)) {
            add('warning', `property ${id}`, `a boolean's name starts with "Is": "${raw.terms[id].label}"`);
        }
        if (p.vocabulary && !raw.vocabularies[p.vocabulary]) add('error', `property ${id}`, `vocabulary ${p.vocabulary} is missing`);
        if (p.vocabulary && model.valueTypes(id).some((one) => one.base !== 'string')) add('error', `property ${id}`, 'a vocabulary value is a string');
        // A property holds a relationship to Entities, a structured value, or a value: never two of them.
        const classes = model.classTypes(id);
        const datatypes = p.types.filter((type) => !model.classIdOf(type));
        if (classes.length && datatypes.length) add('error', `property ${id}`, `holds both classes and datatypes (${datatypes.join(', ')})`);
        if (classes.some(model.isEntity) && classes.some((classId) => raw.classes[classId] && !model.isEntity(classId))) {
            add('error', `property ${id}`, 'holds both Entities and Utility classes: a relationship to an Entity, or a structured value, not both');
        }
        if (!model.holders(id).length) add('warning', `property ${id}`, `${model.label(id)} is on no class`);
        settled(id, `property ${id}`);
    });

    Object.entries(raw.datatypes).forEach(([id, d]) => {
        needTerm(id, `datatype ${id}`);
        inWords(id, `datatype ${id}`);
        if (d.pattern !== undefined && d.base !== 'string') add('error', `datatype ${id}`, 'a pattern is for a string');
        const ranged = d.minimum_value !== undefined || d.maximum_value !== undefined;
        if (ranged && !['integer', 'number'].includes(d.base)) add('error', `datatype ${id}`, 'a value range needs an integer or a number');
        if (d.minimum_value !== undefined && d.maximum_value !== undefined && d.minimum_value > d.maximum_value) {
            add('error', `datatype ${id}`, `its least value ${d.minimum_value} is above its most, ${d.maximum_value}`);
        }
        if (!model.propertiesOfDatatype(id).length) add('warning', `datatype ${id}`, `${model.label(id)} is the type of no property`);
        settled(id, `datatype ${id}`);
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
            settled(value.term, `vocabulary ${id}`);
        });
        settled(id, `vocabulary ${id}`);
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
        if (isProposed(edge.id)) add('release', where, 'the edge is proposed by this Line and is not in the Edge Editor yet');
        else if (!isSettled(edge.status)) add('release', where, `the edge is ${edge.status} in the Edge Editor, not published`);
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
