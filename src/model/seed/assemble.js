/**
 * A Version's model.json assembled from a read schema and its term matches, with every decision the
 * assembly had to take listed for a person to settle.
 *
 * - **Terms.** A matched term keeps its id; a class, key or value with none gets a local term
 *   (`local:…`), named in words from the schema's title or key (`lastUpdateOn` → `Last Update On`).
 *   A boolean's local name starts with Is, as its key does.
 * - **Properties.** One record per term. A term used with two shapes, or under two keys, is split:
 *   the first use keeps the term, each other gets a local term, and the split is listed.
 * - **Type fields.** A class with a `<name>Type` key and a `<name>Properties` object beside it gets a
 *   Type field in its `json` block, required as the schema has it, and neither key is a property of
 *   the model. Each value names a Subclass, its dots giving the hierarchy, and each key of the object
 *   goes on the Subclasses whose term the Entity Structure files it under. A key filed under none
 *   is any kind's to carry: it goes on the class itself once, its `json` block listing it in
 *   `inPropertiesObject` so JSON still writes it inside the object, and it is listed.
 * - **Names.** The JSON name the schema uses for each class, key and value is compared with the one
 *   the JSON serialization derives from the model name, and the record's `json` block overrides it
 *   where they differ, which the JSON check lists.
 * - **Entities** are Subclasses of the root Entity, which the Version names. The definition every v3.0
 *   Entity takes in by `allOf` (`baseEntity`) is the root Entity's own rows, so being an Entity is
 *   being beneath it.
 * - **Rows** say whether they are required and, for a list, its minItems and maxItems; a list of at
 *   most one is one value.
 * - **Deprecated** is copied from the vocabulary's term onto the record.
 * - **A constrained value** (a pattern, a range, a format) is a named datatype, one for each distinct
 *   constraint: named as `datatypes.js` names v3.0's patterns, or after the property it narrows.
 *
 * @module model/seed/assemble
 */

import {
    NARROWABLE, classType, datatypeType, openModel,
} from '../openModel.js';
import {
    isWords, lowerFirst, upperFirst, wordsOf,
} from '../serializations/casing.js';
import { openJson } from '../serializations/json/openJson.js';
import { MODEL_FORMAT, termIdsIn } from '../store/records.js';
import {
    isLocal, localId, termEntry,
} from '../terms.js';

import { V3_0_DATATYPES } from './datatypes.js';

/** A local term's token from any text: `digital.visual` → `digitalVisual`. */
const localToken = ((text) => {
    const words = String(text).split(/[^A-Za-z0-9]+/).filter(Boolean);
    const camel = words.map((word, at) => (at ? upperFirst(word) : lowerFirst(word))).join('');
    return /^[A-Za-z]/.test(camel) ? camel : `v${camel}`;
});

/** A local term's name, in words: the schema's title where it is written so, otherwise made from the title or key. */
const nameOf = ((title, key) => (title && isWords(title) ? title : wordsOf(title ?? key)));

/**
 * @param {object} read - From `readSchema`
 * @param {object} matched - From `matchTerms`
 * @param {object} version - The Version record: id, label, json.schemaVersion, rdf
 * @param {string} rootEntityId - The term of the root Entity class
 * @returns {{raw: object, decisions: Array<{kind: string, where: string, message: string}>}}
 */
export function assemble(read, matched, version, rootEntityId) {
    const { index } = matched;
    const decisions = [];
    const decide = ((kind, where, message) => decisions.push({ kind, where, message }));

    const terms = {};
    const usedIds = new Set();
    /** Copy a vocabulary term into the model. */
    const useTerm = ((id) => {
        if (!terms[id]) terms[id] = termEntry(index.byId.get(id));
        return id;
    });
    /** A new local term, its id unique in this model, named in words from the last part of the text unless given a name. */
    const localTerm = ((text, label, definition = '') => {
        let token = localToken(text);
        for (let n = 2; terms[localId(token)] || usedIds.has(localId(token)); n += 1) token = `${localToken(text)}${n}`;
        const id = localId(token);
        terms[id] = { label: label || wordsOf(text.split('.').pop()), definition };
        return id;
    });
    /** The term a match names, unless another record already holds it. */
    const claim = ((match, holders) => {
        if (match?.id && !holders.has(match.id)) {
            holders.add(match.id);
            usedIds.add(match.id);
            return useTerm(match.id);
        }
        return null;
    });

    // The name the schema gives each class, key and value, for the JSON overrides at the end.
    const wanted = { classes: new Map(), keys: new Map(), values: new Map() };

    const readByName = new Map(read.classes.map((cls) => [cls.name, cls]));
    /** The record's own flag, where its term is deprecated in the vocabulary. */
    const deprecation = ((id) => (terms[id]?.status === 'deprecated' ? { deprecated: true } : {}));
    const classes = {};
    const classIdOf = new Map();
    const classHolders = new Set();

    // Type roots first, so their `…Properties` objects are known before classes are made.
    const roots = new Map();
    read.classes.forEach((cls) => {
        const selector = cls.rows.find((row) => row.key === `${lowerFirst(cls.name)}Type`);
        const bagRow = cls.rows.find((row) => row.key === `${lowerFirst(cls.name)}Properties`);
        const bag = bagRow && readByName.get(bagRow.value.types.find((type) => typeof type !== 'string')?.class);
        if (selector && bagRow) roots.set(cls.name, { selector, bagRow, bag });
    });
    const bags = new Set([...roots.values()].map((root) => root.bag?.name).filter(Boolean));

    // ---- classes ----
    const rootEntity = useTerm(rootEntityId);
    classHolders.add(rootEntity);
    classes[rootEntity] = {
        abstract: true, is_a: null, properties: [], ...deprecation(rootEntity),
    };
    // What every v3.0 Entity takes in is the root Entity's own: its rows are filed there.
    const entityProperties = read.classes.find((cls) => cls.kind === 'base');
    if (entityProperties) {
        classIdOf.set(entityProperties.name, rootEntity);
        decide('base', entityProperties.name, `the rows every Entity takes in are ${terms[rootEntity].label}'s own`);
    }

    read.classes.filter((cls) => cls.kind !== 'base' && !bags.has(cls.name)).forEach((cls) => {
        const id = claim(matched.classes.get(cls.name), classHolders) ?? localTerm(lowerFirst(cls.name), nameOf(cls.title, cls.name), cls.description ?? '');
        classIdOf.set(cls.name, id);
        classes[id] = {
            abstract: false,
            is_a: cls.kind === 'entity' ? rootEntity : null,
            properties: [],
            ...deprecation(id),
        };
        wanted.classes.set(id, cls.name);
        const root = roots.get(cls.name);
        if (root) classes[id].json = { typeField: { required: root.selector.min > 0 } };
    });

    // ---- properties ----
    const properties = {};
    const vocabularies = {};
    const datatypes = {};
    const datatypeOf = new Map();
    /** The named datatype for a base and a constraint, made on first use. */
    const datatypeFor = ((base, constraint, propertyLabel) => {
        const key = JSON.stringify([base, constraint]);
        if (datatypeOf.has(key)) return datatypeOf.get(key);
        const known = V3_0_DATATYPES.find((one) => one.pattern === constraint.pattern);
        const label = known?.label ?? propertyLabel;
        const id = localTerm(label, label, known?.definition ?? `The values ${propertyLabel} may take.`);
        datatypes[id] = {
            base,
            ...(constraint.pattern !== undefined ? { pattern: constraint.pattern } : {}),
            ...(constraint.minimum !== undefined ? { minimum_value: constraint.minimum } : {}),
            ...(constraint.maximum !== undefined ? { maximum_value: constraint.maximum } : {}),
            ...(constraint.format !== undefined ? { json: { format: constraint.format } } : {}),
        };
        datatypeOf.set(key, id);
        decide('datatype', label, known ? `v3.0's pattern, named ${label}` : `${propertyLabel}'s constraint, a datatype named after it`);
        return id;
    });
    const propertyHolders = new Set();
    const shapeKey = ((row) => JSON.stringify([row.key, row.value.types, row.value.edge, row.value.values ?? null, row.value.format ?? null, row.value.pattern ?? null]));
    const bySignature = new Map();
    const firstUse = new Map();

    /** The vocabulary for a row's value list, its values matched under the property's term. */
    const vocabularyFor = ((propertyId, row, where) => {
        const searched = index.byId.has(propertyId) ? index.subtree(propertyId) : [];
        const valueLocal = ((notation) => localTerm(`${row.key}.${notation}`, notation.split('.').pop()));
        const values = row.value.values.map((notation) => ({ notation, term: valueTerm(notation, searched) ?? valueLocal(notation) }));
        // A value's term could not be given twice in one list.
        values.forEach((value, at) => {
            if (values.findIndex((other) => other.term === value.term) !== at) {
                value.term = valueLocal(value.notation);
                decide('value', where, `${value.notation} matched a term another value of this list has; given a local term`);
            }
        });
        const termOf = new Map(values.map((value) => [value.notation, value.term]));
        vocabularies[propertyId] = {
            strictness: row.value.strictness,
            ...deprecation(propertyId),
            values: values.map(({ notation, term }) => {
                if (index.byId.has(term)) useTerm(term);
                return { term, broader: termOf.get(notation.split('.').slice(0, -1).join('.')) ?? null };
            }),
        };
        wanted.values.set(propertyId, termOf);
        return propertyId;
    });

    /** The term for a notation among the terms searched: its last part's token, with the part before it as a tie-break. */
    function valueTerm(notation, searched) {
        const parts = notation.split('.');
        const last = parts[parts.length - 1];
        const hits = searched.filter((id) => index.tokenOf(id) === last);
        if (hits.length === 1) return hits[0];
        if (hits.length > 1 && parts.length > 1) {
            const parentToken = parts[parts.length - 2];
            const placed = hits.filter((id) => searched.some((parent) => index.tokenOf(parent) === parentToken && index.under.get(parent)?.has(id)));
            if (placed.length === 1) return placed[0];
        }
        return null;
    }

    /**
     * The class term for a Type value, not yet a class: by the tokens its notation could give
     * (`digital.audio` → `digitalAudio`, then `audio`), in each search in turn.
     *
     * @param {string} notation
     * @param {string[][]} searches
     * @returns {string|null}
     */
    function subclassTerm(notation, searches) {
        const parts = notation.split('.');
        const last = parts[parts.length - 1];
        const tokens = [...new Set([...parts.slice(0, -1).reverse().map((part) => `${part}${upperFirst(last)}`), last])];
        for (const searched of searches) {
            for (const token of tokens) {
                const hits = searched.filter((id) => index.tokenOf(id) === token && !classHolders.has(id));
                if (hits.length === 1) return hits[0];
            }
        }
        return null;
    }

    /** The property record for a row, made on first use. */
    function propertyFor(cls, row) {
        const signature = shapeKey(row);
        const match = matched.rows.get(`${cls.name}.${row.key}`);
        const known = match?.id && bySignature.get(`${match.id}|${signature}`);
        if (known) return known;
        let id = claim(match, propertyHolders);
        if (!id && match?.id) {
            id = localTerm(`${lowerFirst(cls.name)}${upperFirst(row.key)}`, nameOf(row.title, row.key), row.description ?? '');
            decide('split', `${cls.name}.${row.key}`, `${match.id} "${terms[match.id]?.label ?? match.id}" is already the property ${firstUse.get(match.id)}, with another shape or key; given a local term`);
        }
        if (!id) id = bySignature.get(`local|${signature}`) ?? localTerm(row.key, nameOf(row.title, row.key), row.description ?? '');
        if (properties[id]) return id;
        bySignature.set(`${match?.id ?? 'local'}|${signature}`, id);
        firstUse.set(match?.id ?? id, `${cls.name}.${row.key}`);

        const types = row.value.types.map((type) => {
            if (typeof type === 'string') return type;
            const classId = classIdOf.get(type.class);
            if (!classId) {
                decide('type', `${cls.name}.${row.key}`, `type ${type.class} is not a class of the model; written as any`);
                return 'any';
            }
            return classType(classId);
        });
        const record = { types: [...new Set(types)], ...deprecation(id) };
        const constraint = {
            pattern: row.value.pattern || undefined, minimum: row.value.minimum, maximum: row.value.maximum, format: row.value.format || undefined,
        };
        const base = record.types.find((type) => NARROWABLE.includes(type));
        if (base && Object.values(constraint).some((value) => value !== undefined)) {
            const named = datatypeType(datatypeFor(base, constraint, terms[id].label));
            record.types = record.types.map((type) => (type === base ? named : type));
        }
        properties[id] = record;
        if (row.value.values) record.vocabulary = vocabularyFor(id, row, `${cls.name}.${row.key}`);
        // A local boolean is named as its key is: `isDropFrame` is Is Drop Frame.
        if (isLocal(id) && record.types.includes('boolean') && /^is[A-Z]/.test(row.key) && !/^Is\b/.test(terms[id].label)) {
            terms[id].label = wordsOf(row.key);
        }
        return id;
    }

    /** A row record, the key the schema uses it under kept for the JSON names. A list of at most one is one value. */
    const rowFor = ((cls, row) => {
        const property = propertyFor(cls, row);
        if (!wanted.keys.has(property)) wanted.keys.set(property, row.key);
        else if (wanted.keys.get(property) !== row.key) decide('name', row.key, `${property} is also the key ${wanted.keys.get(property)}; one property has one key`);
        const list = row.array && row.max !== 1;
        const { types, vocabulary } = properties[property];
        return {
            property, types, ...(vocabulary ? { vocabulary } : {}), required: row.required, ...(list ? { cardinality: { minItems: row.minItems ?? 0, maxItems: row.max } } : {}),
        };
    });

    read.classes.filter((cls) => !bags.has(cls.name)).forEach((cls) => {
        const id = classIdOf.get(cls.name);
        const root = roots.get(cls.name);
        classes[id].properties = cls.rows.filter((row) => !(root && (row === root.bagRow || row === root.selector))).map((row) => rowFor(cls, row));
    });

    // ---- Subclasses ----
    roots.forEach(({ selector, bag }, name) => {
        const rootId = classIdOf.get(name);
        const own = lowerFirst(name);
        const known = index.byId.has(rootId);
        // The Entity Structure's classes first; the terms' own arrangements (flat value lists) after.
        const searches = known ? [index.subtree(rootId, true), index.subtree(rootId)] : [];
        const classOfNotation = new Map([[own, rootId]]);
        const notations = (selector.value.values ?? []).filter((notation) => notation !== own);

        // First pass: a value's term by token: `digital.audio` is `digitalAudio` or `audio`.
        const found = new Map();
        notations.forEach((notation) => {
            const id = subclassTerm(notation, searches);
            if (id) {
                found.set(notation, id);
                classHolders.add(id);
            }
        });
        // Second pass: a value none matched whose children did is their shared parent there
        // (`digital` is Digital Object, the parent of Digital Audio).
        notations.filter((notation) => !found.has(notation)).forEach((notation) => {
            const children = notations.filter((other) => other.startsWith(`${notation}.`)
                && other.split('.').length === notation.split('.').length + 1 && found.has(other));
            const parents = children.map((child) => [...(index.structureUnder.entries())]
                .filter(([, below]) => below.has(found.get(child))).map(([parent]) => parent));
            const shared = parents.length ? parents.reduce((a, b) => a.filter((id) => b.includes(id))) : [];
            const id = shared.find((one) => !classHolders.has(one) && one !== rootId && searches[0].includes(one));
            if (id) {
                found.set(notation, id);
                classHolders.add(id);
            }
        });

        notations.forEach((notation) => {
            let id = found.get(notation);
            if (id) {
                useTerm(id);
            } else {
                id = localTerm(`${own}.${notation}`);
                decide('subclass', `${name} ${notation}`, 'no unused class in the Entity Structure matches it; given a local term');
            }
            const parent = notation.split('.').slice(0, -1).join('.');
            classOfNotation.set(notation, id);
            classes[id] = {
                abstract: false,
                is_a: classOfNotation.get(parent) ?? rootId,
                properties: [],
                ...deprecation(id),
            };
            wanted.classes.set(id, notation.split('.').pop());
        });

        // Each key of the object on the Subclasses whose term files it.
        const subclassIds = [...classOfNotation.values()].filter((id) => id !== rootId);
        (bag?.rows ?? []).forEach((row) => {
            const placed = rowFor(bag, row);
            const filedUnder = subclassIds.filter((id) => index.under.get(id)?.has(placed.property));
            if (filedUnder.length) {
                filedUnder.forEach((id) => classes[id].properties.push({ ...placed }));
                return;
            }
            // A key no Subclass claims is any kind's to carry: the root's own row, written in the object.
            classes[rootId].properties.push({ ...placed });
            classes[rootId].json.inPropertiesObject = [...(classes[rootId].json.inPropertiesObject ?? []), placed.property];
            decide('subclass key', `${name}.${row.key}`, `filed under no Subclass in the Entity Structure; on ${name} itself, written in ${own}Properties`);
        });
    });

    const raw = {
        $comment: `Seeded from ${version.json.schemaVersion}. Ids starting local: are local terms.`,
        modelFormat: MODEL_FORMAT,
        version: { ...version, entity: rootEntity },
        terms,
        classes,
        properties,
        vocabularies,
        datatypes,
        edges: [],
        verbs: {},
        rules: [],
    };

    // ---- JSON names: an override wherever the derived name is not the schema's ----
    const json = openJson(openModel(raw));
    const override = ((record, name) => {
        record.json = { ...(record.json ?? {}), name };
    });
    // A Type field takes short segments where they leave fewer of its Subclasses needing an override.
    const model = openModel(raw);
    json.typeRoots().forEach((rootId) => {
        const misses = (() => model.descendants(rootId).filter((id) => wanted.classes.get(id) !== json.className(id)).length);
        const full = misses();
        classes[rootId].json.typeField.shortSegments = true;
        const short = misses();
        if (short < full) {
            decide('name', json.typeKey(rootId), `short segments leave ${short} of its Subclasses needing an override, where full ones leave ${full}`);
        } else {
            delete classes[rootId].json.typeField.shortSegments;
        }
    });
    wanted.classes.forEach((name, id) => {
        const derived = json.className(id);
        if (derived === name) return;
        override(classes[id], name);
        decide('name', name, `${id} "${terms[id].label}" gives the JSON ${json.isTyped(id) ? 'Type segment' : 'name'} ${derived}, so its record names it ${name}`);
    });
    wanted.keys.forEach((key, id) => {
        const derived = json.jsonKey(id);
        if (derived === key) return;
        override(properties[id], key);
        decide('name', key, `${id} "${terms[id].label}" gives the JSON key ${derived}, so its record names it ${key}`);
    });
    // Values from the top of each vocabulary down, so a value is named after its broader one's override.
    wanted.values.forEach((termOf, vocabularyId) => {
        const notationOf = new Map([...termOf].map(([notation, term]) => [term, notation]));
        const vocabulary = vocabularies[vocabularyId];
        [...vocabulary.values].sort((a, b) => notationOf.get(a.term).split('.').length - notationOf.get(b.term).split('.').length)
            .forEach((value) => {
                const derived = json.valueName(vocabularyId, value);
                if (derived === notationOf.get(value.term)) return;
                value.json = { name: notationOf.get(value.term) };
                decide('name', notationOf.get(value.term), `the value ${value.term} "${terms[value.term].label}" gives the JSON value ${derived}, so it is named ${notationOf.get(value.term)}`);
            });
    });

    // What a row holds is the row's (ADR-0010): a property record keeps only what is said of the term
    // wherever it is used, and one saying nothing is dropped.
    Object.entries(properties).forEach(([id, record]) => {
        delete record.types;
        delete record.vocabulary;
        if (!Object.keys(record).length) delete properties[id];
    });

    // A value's local term is dropped when nothing names it any more.
    const used = termIdsIn(raw);
    raw.terms = Object.fromEntries(Object.entries(terms).filter(([id]) => used.has(id)));
    return { raw, decisions };
}
