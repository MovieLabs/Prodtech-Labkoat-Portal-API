/**
 * The model check: the shape of a model.json, the rules the model holds itself to, then what each
 * serialization needs of it.
 *
 * Each finding is `{severity, where, message, layer}`, `layer` being `model` or the serialization
 * that raised it. `error` refuses a Build; `warning` is listed; `release` is refused only at the
 * release cut: a vocabulary term the vocabulary has not Published, since a Version releases only
 * settled ones. A local term is the Version's own, complete as it is.
 *
 * @module model/check
 */

import Ajv2019 from 'ajv/dist/2019.js';
import addFormats from 'ajv-formats';

import { formatSchema } from './format.js';
import { camel, isWords } from './serializations/casing.js';
import { SERIALIZATIONS } from './serializations/index.js';
import { isLocal, isSettled } from './terms.js';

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
    /** A record's vocabulary term must be Published (or Deprecated) there before the Version is released. */
    const settled = ((id, where) => {
        if (!raw.terms[id] || isLocal(id)) return;
        if (!isSettled(raw.terms[id].status)) add('release', where, `the term for ${model.label(id)} is ${raw.terms[id].status} in the vocabulary, not published`);
    });

    const root = raw.version.entity;
    if (!raw.classes[root]) add('error', 'version', `its root Entity ${root} is not a class`);
    else if (raw.classes[root].is_a) add('error', 'version', `its root Entity ${model.label(root)} has a parent`);
    if (raw.version.defaultVerb && !raw.verbs?.[raw.version.defaultVerb]) add('error', 'version', `its default verb ${model.label(raw.version.defaultVerb)} is not one of its verbs`);
    /** A model name every serialization derives from must be written in words. */
    const inWords = ((id, where) => {
        if (raw.terms[id] && !isWords(raw.terms[id].label)) add('warning', where, `its name "${raw.terms[id].label}" is not written in words, so the names derived from it may not be what is meant`);
    });

    /** Every class a row's type names. */
    const heldClasses = new Set(model.everyRow().flatMap(model.classTypes));
    const subsets = raw.version.subsets ?? {};
    const hasSubsets = Object.keys(subsets).length > 0;
    Object.entries(subsets).forEach(([name, subset]) => {
        if (subset.parent === undefined) return;
        if (!subsets[subset.parent]) {
            add('error', `subset ${name}`, `sits inside ${subset.parent}, which the Version does not declare`);
            return;
        }
        const seen = new Set([name]);
        for (let at = subset.parent; at !== undefined && subsets[at]; at = subsets[at].parent) {
            if (seen.has(at)) {
                add('error', `subset ${name}`, 'sits inside itself');
                break;
            }
            seen.add(at);
        }
    });
    /** Each subset a part is filed in must be one the Version declares. */
    const filed = ((part, where) => (part.inSubset ?? []).forEach((name) => {
        if (!subsets[name]) add('error', where, `is in the subset ${name}, which the Version does not declare`);
    }));
    [['property', raw.properties], ['vocabulary', raw.vocabularies], ['datatype', raw.datatypes]]
        .forEach(([kind, section]) => Object.entries(section).forEach(([id, part]) => filed(part, `${kind} ${id}`)));

    Object.entries(raw.classes).forEach(([id, c]) => {
        needTerm(id, `class ${id}`);
        inWords(id, `class ${id}`);
        if (c.is_a && !raw.classes[c.is_a]) add('error', `class ${id}`, `is_a ${c.is_a} is not a class`);
        // A class that only leads into a cycle is not reported: each class in the cycle is.
        if (model.ancestors(id).includes(id)) add('error', `class ${id}`, 'is its own ancestor');
        filed(c, `class ${id}`);
        if (hasSubsets && !c.inSubset?.length) add('warning', `class ${id}`, `${model.label(id)} is in no subset`);
        // A Property class is used through a property holding it, or one beneath it a Type chooses.
        if (model.kindOf(id) === 'propertyClass' && !c.is_a && ![id, ...model.descendants(id)].some((one) => heldClasses.has(one))) {
            add('warning', `class ${id}`, `${model.label(id)} is held by no property`);
        }
        if (c.presentation && !model.isEntity(id)) add('error', `class ${id}`, 'has a presentation, which only an Entity has');
        // What a row holds is said on the row, so it is checked where the row is the class's own.
        model.ownRows(id).forEach((row) => {
            const where = `class ${id}`;
            const name = model.label(row.property);
            row.types.forEach((type) => {
                const classId = model.classIdOf(type);
                const named = model.datatypeIdOf(type);
                if (classId && !raw.classes[classId]) add('error', where, `${name}: type ${type} is not a class`);
                if (named && !raw.datatypes[named]) add('error', where, `${name}: type ${type} is not a datatype of this Version`);
            });
            if (row.vocabulary && !raw.vocabularies[row.vocabulary]) add('error', where, `${name}: vocabulary ${row.vocabulary} is missing`);
            if (row.vocabulary && model.valueTypes(row).some((one) => one.base !== 'string')) add('error', where, `${name}: a vocabulary value is a string`);
            // A row holds a relationship to Entities, a structured value, or a value: never two of them.
            const classes = model.classTypes(row);
            const datatypes = model.valueTypes(row).map((one) => one.type);
            if (classes.length && datatypes.length) add('error', where, `${name} holds both classes and datatypes (${datatypes.join(', ')})`);
            // A named datatype beside its own base is a union accepting every value of the base.
            model.valueTypes(row).filter((one) => one.datatype && row.types.includes(one.base)).forEach((one) => {
                add('warning', where, `${name} holds ${one.base} and ${model.label(one.datatype)}, which restricts ${one.base}: any ${one.base} passes, so the restriction does nothing`);
            });
            if (classes.some(model.isEntity) && classes.some((classId) => raw.classes[classId] && !model.isEntity(classId))) {
                add('error', where, `${name} holds both Entities and Property classes: a relationship to an Entity, or a structured value, not both`);
            }
        });
        const seen = new Set();
        model.allRows(id).forEach((row) => {
            if (seen.has(row.property)) add('error', `class ${id}`, `has ${model.label(row.property)} twice, counting inherited rows`);
            seen.add(row.property);
            const range = row.cardinality;
            if (range && range.maxItems !== null && range.minItems > range.maxItems) {
                add('error', `class ${id}`, `${model.label(row.property)}: its list holds at least ${range.minItems} but at most ${range.maxItems}`);
            }
        });
        settled(id, `class ${id}`);
    });

    const booleans = new Set(model.everyRow().filter((row) => row.types.includes('boolean')).map((row) => row.property));
    model.usedProperties().forEach((id) => {
        needTerm(id, `property ${id}`);
        inWords(id, `property ${id}`);
        if (booleans.has(id) && raw.terms[id] && !/^Is\b/.test(raw.terms[id].label)) {
            add('warning', `property ${id}`, `a boolean's name starts with "Is": "${raw.terms[id].label}"`);
        }
        settled(id, `property ${id}`);
    });
    Object.keys(raw.properties).filter((id) => !model.holders(id).length).forEach((id) => {
        needTerm(id, `property ${id}`);
        add('warning', `property ${id}`, `${model.label(id)} is on no class`);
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
        if (!model.rowsOfDatatype(id).length) add('warning', `datatype ${id}`, 'No property currently uses this datatype');
        settled(id, `datatype ${id}`);
    });

    Object.entries(raw.vocabularies).forEach(([id, vocabulary]) => {
        needTerm(id, `vocabulary ${id}`);
        inWords(id, `vocabulary ${id}`);
        // A Version importing from a view takes every Controlled Vocabulary's values from it; a frozen
        // Version and its Patches keep the values they copied, so their own are no finding.
        if (raw.version.vocabularyView && !vocabulary.imported && vocabulary.values.length) {
            add('warning', `vocabulary ${id}`, `${model.label(id)} holds values of its own: its values belong in the vocabulary, arranged under it and placed in the Version's view`);
        }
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

    // Verbs: each a term named in camelCase, as every serialization writes it, its pair a verb that pairs back.
    Object.entries(raw.verbs).forEach(([id, v]) => {
        needTerm(id, `verb ${id}`);
        const name = raw.terms[id]?.label;
        if (name !== undefined && camel(name) !== name) add('warning', `verb ${id}`, `its name "${name}" is not written in camelCase (${camel(name)})`);
        filed(v, `verb ${id}`);
        settled(id, `verb ${id}`);
        if (v.pair === undefined) return;
        if (!raw.verbs[v.pair]) add('error', `verb ${id}`, `its pair ${v.pair} is not a verb`);
        else if (raw.verbs[v.pair].pair !== id) add('warning', `verb ${id}`, `pairs with ${model.label(v.pair)}, which does not pair back`);
    });

    // Edges: between two Entities, each direction held by its start as an intrinsic property it reaches or a verb.
    const edgeIds = new Set();
    raw.edges.forEach((edge) => {
        const where = `edge ${edge.id} ${model.label(edge.domain)} → ${model.label(edge.range)}`;
        if (edgeIds.has(edge.id)) add('error', where, 'the id is held by two edges');
        edgeIds.add(edge.id);
        [edge.domain, edge.range].forEach((id) => {
            if (!model.isEntity(id)) add('error', where, `${id} is not an Entity`);
        });
        filed(edge, where);
        if (!model.reverseOf(edge)) add('warning', where, 'has no inverse');
        ['domain', 'range'].forEach((at) => {
            (edge.except?.[at] ?? []).forEach((id) => {
                if (!model.descendants(edge[at]).includes(id)) add('error', where, `excepts ${model.label(id)}, which is not beneath ${model.label(edge[at])}`);
            });
            const value = edge.narrow?.[at];
            if (value === undefined) return;
            if (!model.narrowingOf(edge[at], value)) {
                add('error', where, `narrows ${model.label(edge[at])} to ${model.label(value)}, which is neither a value of a Controlled Vocabulary it holds nor a Subclass of a Property class it holds`);
            }
        });
    });
    const held = new Map();
    model.edgeEnds().forEach(({ edge, end, holder, target }) => {
        const where = `edge ${edge.id} ${model.label(holder)} → ${model.label(target)}`;
        if (end.path) {
            // A path that stopped reaching its target keeps its edge, flagged rather than deleted.
            if (raw.classes[holder] && !model.pathReaches(holder, end.path, target)) {
                add('error', where, `${end.path.map(model.label).join('.')} does not lead from ${model.label(holder)} to ${model.label(target)}`);
            } else if (!model.lastRows(holder, end.path).some(model.isIntrinsic)) {
                add('error', where, `${model.label(end.path[end.path.length - 1])} is not an intrinsic property`);
            }
            return;
        }
        if (!raw.verbs[end.verb]) add('error', where, `${end.verb} is not a verb`);
        // A symmetric edge (related, both ways) holds the same verb at both ends: one edge, not two.
        // Edges narrowed differently are different edges.
        const key = `${holder} ${end.verb} ${target} ${JSON.stringify(edge.narrow ?? null)}`;
        if (held.has(key) && held.get(key) !== edge) add('error', where, `${model.label(end.verb)} to ${model.label(target)} is held by two edges`);
        held.set(key, edge);
    });

    // What each serialization needs of the model; a model it cannot write is refused like any other.
    SERIALIZATIONS.forEach((serialization) => serialization.check(model)
        .forEach((finding) => findings.push({ ...finding, layer: serialization.name })));

    return findings;
}
