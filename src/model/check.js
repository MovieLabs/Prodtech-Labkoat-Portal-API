/**
 * The model check: the shape of a model.json, the rules the model holds itself to, then what each
 * serialization needs of it.
 *
 * Each finding is `{severity, where, about, message, layer}` (`serializations/findings.js`), `layer`
 * being `model` or the serialization that raised it. `error` refuses a Build; `warning` is listed; `release` is refused only at the
 * release cut: a vocabulary term the vocabulary has not Published, since a Version releases only
 * settled ones. A local term is the Version's own, complete as it is.
 *
 * @module model/check
 */

import Ajv2019 from 'ajv/dist/2019.js';
import addFormats from 'ajv-formats';

import { formatSchema } from './format.js';
import { camel, isWords } from './serializations/casing.js';
import { findingsList, on } from './serializations/findings.js';
import { SERIALIZATIONS } from './serializations/index.js';
import { SECTION } from './store/records.js';
import { isLocal, isSettled } from './terms.js';
import { isBeneath } from './vocabularyRules.js';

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

/** The kind of record held in each of model.json's keyed sections, terms aside. */
const KIND_IN = Object.fromEntries(Object.entries(SECTION).filter(([kind]) => kind !== 'term').map(([kind, section]) => [section, kind]));

/**
 * The records a path into model.json falls in: an edge by its place in the list; a term by the
 * records of this Version keyed by it, or the classes whose rows hold it; the Version's settings for
 * anything else, an edge with no id among them.
 */
const recordAtPath = ((raw, path) => {
    const [section, key] = path.split('/').slice(1).map((step) => step.replaceAll('~1', '/').replaceAll('~0', '~'));
    if (section === 'edges' && raw.edges?.[key]?.id) return on('edge', raw.edges[key].id, path).about;
    if (KIND_IN[section] && key !== undefined) return on(KIND_IN[section], key, path).about;
    if (section === 'terms' && key !== undefined) {
        const keyed = Object.entries(KIND_IN).filter(([name]) => Object.hasOwn(raw[name] ?? {}, key)).map(([, kind]) => ({ kind, key }));
        const holding = Object.entries(raw.classes ?? {}).filter(([, c]) => c.properties?.some((row) => row.property === key))
            .map(([id]) => ({ kind: 'class', key: id }));
        if (keyed.length || holding.length) return [...keyed, ...holding];
    }
    return on('version').about;
});

/** Where a path of rows from a class stops leading to its target, in words. */
const pathBreak = ((model, holder, path, target) => {
    const said = model.pathLabel(path);
    let at = [holder];
    for (const [step, propertyId] of path.entries()) {
        if (!model.rowsAt(at, propertyId).length) {
            return `${at.map(model.label).join(', ')} ${at.length > 1 ? 'have' : 'has'} no row ${model.label(propertyId)} (step ${step + 1} of the path ${said})`;
        }
        at = model.heldAt(at, propertyId);
    }
    return `the path ${said} leads from ${model.label(holder)} to ${at.map(model.label).join(', ') || 'nothing'}, not to ${model.label(target)}`;
});

/**
 * Check a model.json's shape alone: what a store refuses to save.
 *
 * @param {object} raw - A model.json
 * @returns {Array<{severity: 'error', where: string, about: Array<object>, message: string, layer: 'model'}>}
 */
export function checkShape(raw) {
    const validate = shapeValidator();
    if (validate(raw)) return [];
    return validate.errors.map((err) => ({
        severity: 'error', where: err.instancePath || '/', about: recordAtPath(raw, err.instancePath), message: `shape: ${err.message}`, layer: 'model',
    }));
}

/**
 * Check a model. A model whose shape is wrong is reported on its shape alone.
 *
 * @param {object} model - From `openModel`
 * @returns {Array<{severity: 'error'|'warning'|'release', where: string, about: Array<object>, message: string, layer: string}>}
 */
export function checkModel(model) {
    const { findings, add } = findingsList({ layer: 'model' });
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

    // The model refers to a class, vocabulary, datatype or verb by its term alone, so a term naming two could mean either.
    const KIND_WORDS = {
        class: 'a class', vocabulary: 'a Controlled Vocabulary', datatype: 'a datatype', verb: 'a verb',
    };
    Object.keys(raw.terms).forEach((id) => {
        const kinds = model.referencedAs(id);
        if (kinds.length < 2) return;
        add('error', on(kinds[0], id), `the term ${model.label(id)} (${id}) is ${kinds.map((kind) => KIND_WORDS[kind]).join(' and ')}: the model refers to each by its term, so each needs a term of its own`);
    });

    const root = raw.version.entity;
    if (!raw.classes[root]) add('error', on('version'), `its root Entity ${root} is not a class`);
    else if (raw.classes[root].is_a) add('error', on('version'), `its root Entity ${model.label(root)} has a parent`);
    if (raw.version.defaultVerb && !raw.verbs?.[raw.version.defaultVerb]) add('error', on('version'), `its default verb ${model.label(raw.version.defaultVerb)} is not one of its verbs`);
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
            add('error', on('version', undefined, `subset ${name}`), `sits inside ${subset.parent}, which the Version does not declare`);
            return;
        }
        const seen = new Set([name]);
        for (let up = subset.parent; up !== undefined && subsets[up]; up = subsets[up].parent) {
            if (seen.has(up)) {
                add('error', on('version', undefined, `subset ${name}`), 'sits inside itself');
                break;
            }
            seen.add(up);
        }
    });
    /** Each subset a part is filed in must be one the Version declares. */
    const filed = ((part, where) => (part.inSubset ?? []).forEach((name) => {
        if (!subsets[name]) add('error', where, `is in the subset ${name}, which the Version does not declare`);
    }));
    [['property', raw.properties], ['vocabulary', raw.vocabularies], ['datatype', raw.datatypes]]
        .forEach(([kind, section]) => Object.entries(section).forEach(([id, part]) => filed(part, on(kind, id))));

    /** Each Specialization must be of a row the class has, to a class the row holds, narrowed as an edge's end may be. */
    const checkSpecializations = ((id, where) => {
        const seen = new Set();
        (raw.classes[id].specializations ?? []).forEach((one) => {
            const said = `specializes ${model.label(one.property)} to ${model.label(one.range)}`;
            const row = model.allRows(id).find((each) => each.property === one.property);
            if (!row) {
                add('error', where, `${said}, but has no ${model.label(one.property)} row, its own or inherited`);
                return;
            }
            if (!model.withSubclasses(model.classTypes(row)).includes(one.range)) {
                add('error', where, `${said}, which is not a class the row holds or a Subclass of one`);
            } else if (one.narrow !== undefined && !model.narrowingOf(one.range, one.narrow)) {
                add('error', where, `${said} narrowed to ${model.label(one.narrow)}, which is neither a value of a Controlled Vocabulary it holds nor a Subclass of a Property class it holds`);
            }
            const key = JSON.stringify([one.property, one.range, one.narrow ?? null]);
            if (seen.has(key)) add('warning', where, `${said}${one.narrow ? ` narrowed to ${model.label(one.narrow)}` : ''} twice`);
            seen.add(key);
        });
    });

    Object.entries(raw.classes).forEach(([id, c]) => {
        needTerm(id, on('class', id));
        inWords(id, on('class', id));
        if (c.is_a && !raw.classes[c.is_a]) add('error', on('class', id), `is_a ${c.is_a} is not a class`);
        // A class that only leads into a cycle is not reported: each class in the cycle is.
        if (model.ancestors(id).includes(id)) add('error', on('class', id), 'is its own ancestor');
        filed(c, on('class', id));
        if (hasSubsets && !c.inSubset?.length) add('warning', on('class', id), `${model.label(id)} is in no subset`);
        // A Property class is used through a property holding it, or one beneath it a Type chooses.
        if (model.kindOf(id) === 'propertyClass' && !c.is_a && ![id, ...model.descendants(id)].some((one) => heldClasses.has(one))) {
            add('warning', on('class', id), `${model.label(id)} is held by no property`);
        }
        if (c.presentation && !model.isEntity(id)) add('error', on('class', id), 'has a presentation, which only an Entity has');
        // What a row holds is said on the row, so it is checked where the row is the class's own.
        model.ownRows(id).forEach((row) => {
            const where = on('class', id);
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
        model.heldTwice(id).forEach((property) => add('error', on('class', id), `has ${model.label(property)} twice, counting inherited rows`));
        model.allRows(id).forEach((row) => {
            const range = row.cardinality;
            if (range && range.maxItems !== null && range.minItems > range.maxItems) {
                add('error', on('class', id), `${model.label(row.property)}: its list holds at least ${range.minItems} but at most ${range.maxItems}`);
            }
        });
        checkSpecializations(id, on('class', id));
        settled(id, on('class', id));
    });

    const booleans = new Set(model.everyRow().filter((row) => row.types.includes('boolean')).map((row) => row.property));
    model.usedProperties().forEach((id) => {
        needTerm(id, on('property', id));
        inWords(id, on('property', id));
        if (booleans.has(id) && raw.terms[id] && !/^Is\b/.test(raw.terms[id].label)) {
            add('warning', on('property', id), `a boolean's name starts with "Is": "${raw.terms[id].label}"`);
        }
        settled(id, on('property', id));
    });
    Object.keys(raw.properties).filter((id) => !model.holders(id).length).forEach((id) => {
        needTerm(id, on('property', id));
        add('warning', on('property', id), `${model.label(id)} is on no class`);
    });

    Object.entries(raw.datatypes).forEach(([id, d]) => {
        needTerm(id, on('datatype', id));
        inWords(id, on('datatype', id));
        if (d.pattern !== undefined && d.base !== 'string') add('error', on('datatype', id), 'a pattern is for a string');
        const ranged = d.minimum_value !== undefined || d.maximum_value !== undefined;
        if (ranged && !['integer', 'number'].includes(d.base)) add('error', on('datatype', id), 'a value range needs an integer or a number');
        if (d.minimum_value !== undefined && d.maximum_value !== undefined && d.minimum_value > d.maximum_value) {
            add('error', on('datatype', id), `its least value ${d.minimum_value} is above its most, ${d.maximum_value}`);
        }
        if (!model.rowsOfDatatype(id).length) add('warning', on('datatype', id), 'No property currently uses this datatype');
        settled(id, on('datatype', id));
    });

    Object.entries(raw.vocabularies).forEach(([id, vocabulary]) => {
        needTerm(id, on('vocabulary', id));
        inWords(id, on('vocabulary', id));
        // A Version importing from a view takes every Controlled Vocabulary's values from it; a frozen
        // Version and its Patches keep the values they copied, so their own are no finding.
        if (raw.version.vocabularyView && !vocabulary.imported && vocabulary.values.length) {
            add('warning', on('vocabulary', id), `${model.label(id)} holds values of its own: its values belong in the vocabulary, arranged under it and placed in the Version's view`);
        }
        const terms = new Set();
        vocabulary.values.forEach((value) => {
            needTerm(value.term, on('vocabulary', id));
            if (terms.has(value.term)) add('error', on('vocabulary', id), `${model.label(value.term)} is a value twice`);
            terms.add(value.term);
        });
        vocabulary.values.forEach((value) => {
            if (value.broader && !terms.has(value.broader)) add('error', on('vocabulary', id), `${model.label(value.term)}: broader ${value.broader} is not a value here`);
            if (value.broader && isBeneath(vocabulary.values, value.broader, value.term)) add('error', on('vocabulary', id), `${model.label(value.term)} is broader than itself`);
            settled(value.term, on('vocabulary', id));
        });
        settled(id, on('vocabulary', id));
    });

    // Verbs: each a term named in camelCase, as every serialization writes it, its pair a verb that pairs back.
    Object.entries(raw.verbs).forEach(([id, v]) => {
        needTerm(id, on('verb', id));
        const name = raw.terms[id]?.label;
        if (name !== undefined && camel(name) !== name) add('warning', on('verb', id), `its name "${name}" is not written in camelCase (${camel(name)})`);
        filed(v, on('verb', id));
        settled(id, on('verb', id));
        if (v.pair === undefined) return;
        if (!raw.verbs[v.pair]) add('error', on('verb', id), `its pair ${v.pair} is not a verb`);
        else if (raw.verbs[v.pair].pair !== id) add('warning', on('verb', id), `pairs with ${model.label(v.pair)}, which does not pair back`);
    });

    // Edges: between two Entities, each direction held by its start as an intrinsic property it reaches or a verb.
    // A row reached from an Entity that holds an Entity is an edge between the two, so an edge records it.
    model.unrecordedLinks().forEach(({
        holder, path, owner, property, target,
    }) => {
        const from = path.length > 1 ? ` from ${model.label(holder)} (${model.pathLabel(path)})` : '';
        add('error', on('class', owner), `${model.label(property)} holds ${model.label(target)}, an Entity, and no edge records it${from}`);
    });
    const edgeIds = new Set();
    raw.edges.forEach((edge) => {
        const where = on('edge', edge.id, `${edge.id} ${model.label(edge.domain)} → ${model.label(edge.range)}`);
        if (edgeIds.has(edge.id)) add('error', where, 'the id is held by two edges');
        edgeIds.add(edge.id);
        [edge.domain, edge.range].forEach((id) => {
            if (!model.isEntity(id)) add('error', where, `${id} is not an Entity`);
        });
        filed(edge, where);
        if (!model.reverseOf(edge)) add('warning', where, 'has no inverse');
        ['domain', 'range'].forEach((end) => {
            (edge.except?.[end] ?? []).forEach((id) => {
                if (!model.descendants(edge[end]).includes(id)) add('error', where, `excepts ${model.label(id)}, which is not beneath ${model.label(edge[end])}`);
            });
            const value = edge.narrow?.[end];
            if (value === undefined) return;
            if (!model.narrowingOf(edge[end], value)) {
                add('error', where, `narrows ${model.label(edge[end])} to ${model.label(value)}, which is neither a value of a Controlled Vocabulary it holds nor a Subclass of a Property class it holds`);
            }
        });
    });
    const held = new Map();
    /** An edge as it is drawn: its domain to its range, and the verb or path its forward runs along. */
    const runs = ((edge) => (edge.forward.path
        ? `${model.label(edge.domain)} → ${model.label(edge.range)} along ${model.pathLabel(edge.forward.path)}`
        : `${model.label(edge.domain)} ${model.label(edge.forward.verb)} ${model.label(edge.range)}`));
    model.edgeEnds().forEach(({
        edge, side, end, holder, target,
    }) => {
        const where = on('edge', edge.id, `${edge.id} ${model.label(holder)} → ${model.label(target)}`);
        if (end.path) {
            // A path that stopped reaching its target keeps its edge, flagged rather than deleted.
            if (raw.classes[holder] && !model.pathReaches(holder, end.path, target)) {
                add('error', where, pathBreak(model, holder, end.path, target));
            } else if (!model.lastRows(holder, end.path).some(model.isIntrinsic)) {
                add('error', where, `${model.label(end.path[end.path.length - 1])} is not an intrinsic property`);
            }
            return;
        }
        if (!raw.verbs[end.verb]) add('error', where, `${end.verb} is not a verb`);
        // A symmetric edge (related, both ways) holds the same verb at both ends: one edge, not two.
        // Edges narrowed differently are different edges.
        const key = `${holder} ${end.verb} ${target} ${JSON.stringify(edge.narrow ?? null)}`;
        const other = held.get(key);
        if (other && other.edge !== edge) {
            add('error', { where: `${edge.id} ${runs(edge)}`, about: [...where.about, { kind: 'edge', key: other.edge.id }] },
                `its ${side}, ${model.label(holder)} ${model.label(end.verb)} ${model.label(target)}, is also the ${other.side} of ${other.edge.id}, ${runs(other.edge)}: `
                + 'JSON and RDF cannot tell the two apart');
        }
        held.set(key, { edge, side });
    });

    // What each serialization needs of the model; a model it cannot write is refused like any other.
    SERIALIZATIONS.forEach((serialization) => serialization.check(model)
        .forEach((finding) => findings.push({ ...finding, layer: serialization.name })));

    return findings;
}
