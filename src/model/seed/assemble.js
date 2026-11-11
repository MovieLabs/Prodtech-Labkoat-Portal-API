/**
 * A Line's model.json assembled from a read schema and its term matches, with every decision the
 * assembly had to take listed for a person to settle.
 *
 * - **Terms.** A matched term keeps its id; a class, key or value with none gets a Draft term
 *   (`draft:…`), labelled from the schema's title.
 * - **Properties.** One record per term. A term used with two shapes, or under two keys, is split:
 *   the first use keeps the term, each other gets a Draft term, and the split is listed.
 * - **Names.** Where a term's token does not give the schema's name, the record carries an override
 *   (`class_uri`, `alias`), which the model check lists.
 * - **Subclasses.** A class with a `…Type` value list and a `…Properties` object beside it selects
 *   Subclasses: each value names one, the notation's dots give the hierarchy, and each key of the
 *   object goes on the Subclasses whose term the Entity Structure files it under. A key filed under
 *   none goes on every first-level Subclass, and is listed. A selector with only its own value
 *   selects nothing, and its object stays an ordinary row.
 * - **Entities** are Subclasses of the root Entity, which takes in the Entity Properties Mixin.
 *
 * @module model/seed/assemble
 */

import { prefLabel } from '../../vocabulary/store/read.js';

import { upperFirst } from './readSchema.js';

const lowerFirst = ((s) => s[0].toLowerCase() + s.slice(1));

/** A Draft term id from any text: `digital.visual` → `draft:digitalVisual`. */
const draftToken = ((text) => {
    const words = String(text).split(/[^A-Za-z0-9]+/).filter(Boolean);
    const camel = words.map((word, at) => (at ? upperFirst(word) : lowerFirst(word))).join('');
    return /^[A-Za-z]/.test(camel) ? camel : `v${camel}`;
});

const STATUS = { published: 'published', deprecated: 'deprecated' };

/**
 * @param {object} read - From `readSchema`
 * @param {object} matched - From `matchTerms`
 * @param {object} line - The Line record: id, label, json.schemaVersion, rdf
 * @param {string} rootEntityId - The term of the root Entity class
 * @returns {{raw: object, decisions: Array<{kind: string, where: string, message: string}>}}
 */
export function assemble(read, matched, line, rootEntityId) {
    const { index } = matched;
    const decisions = [];
    const decide = ((kind, where, message) => decisions.push({ kind, where, message }));

    const terms = {};
    const usedIds = new Set();
    /** Copy a vocabulary term into the model. */
    const useTerm = ((id) => {
        if (!terms[id]) {
            const term = index.byId.get(id);
            terms[id] = {
                label: prefLabel(term),
                definition: term.definition?.en ?? '',
                omcToken: index.tokenOf(id),
                status: STATUS[term.status] ?? 'draft',
            };
        }
        return id;
    });
    /** A new Draft term, its id unique in this model; its token is the last part of the text unless given. */
    const draft = ((text, label, definition = '', omcToken = null) => {
        let token = draftToken(text);
        for (let n = 2; terms[`draft:${token}`] || usedIds.has(`draft:${token}`); n += 1) token = `${draftToken(text)}${n}`;
        const id = `draft:${token}`;
        terms[id] = { label: label || text, definition, omcToken: omcToken ?? draftToken(text.split('.').pop()), status: 'draft' };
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

    const readByName = new Map(read.classes.map((cls) => [cls.name, cls]));
    const classes = {};
    const classIdOf = new Map();
    const classHolders = new Set();

    // Selection roots first, so their `…Properties` objects are known before classes are made.
    const roots = new Map();
    read.classes.forEach((cls) => {
        const selector = cls.rows.find((row) => row.key === `${lowerFirst(cls.name)}Type` && row.value.values);
        const bagRow = cls.rows.find((row) => row.key === `${lowerFirst(cls.name)}Properties`);
        const bag = bagRow && readByName.get(bagRow.value.types.find((type) => typeof type !== 'string')?.class);
        const own = lowerFirst(cls.name);
        if (selector && bagRow && selector.value.values.some((value) => value !== own)) roots.set(cls.name, { selector, bagRow, bag });
    });
    const bags = new Set([...roots.values()].map((root) => root.bag?.name).filter(Boolean));

    // ---- classes ----
    const rootEntity = useTerm(rootEntityId);
    classHolders.add(rootEntity);
    const mixinCls = read.classes.find((cls) => cls.kind === 'mixin');
    const mixinId = claim(matched.classes.get(mixinCls?.name), classHolders) ?? draft('entityProperties', 'Entity Properties', 'The properties every Entity has.');
    classes[rootEntity] = { kind: 'entity', abstract: true, is_a: null, mixins: [mixinId], closed: false, properties: [], status: terms[rootEntity].status };
    classIdOf.set(mixinCls?.name, mixinId);

    read.classes.filter((cls) => cls.kind !== 'mixin' && !bags.has(cls.name)).forEach((cls) => {
        const id = claim(matched.classes.get(cls.name), classHolders) ?? draft(lowerFirst(cls.name), cls.title ?? cls.name, cls.description ?? '');
        classIdOf.set(cls.name, id);
        classes[id] = {
            kind: cls.kind,
            abstract: false,
            is_a: cls.kind === 'entity' ? rootEntity : null,
            mixins: [],
            closed: cls.closed,
            properties: [],
            status: terms[id].status,
        };
        if (upperFirst(terms[id].omcToken) !== cls.name) {
            classes[id].class_uri = `omc:${cls.name}`;
            decide('name', cls.name, `its term ${id} "${terms[id].label}" has token ${terms[id].omcToken}, so the record names the class ${cls.name}`);
        }
    });
    classes[mixinId] = { kind: 'mixin', abstract: false, is_a: null, mixins: [], closed: false, properties: [], status: terms[mixinId].status };

    // ---- properties ----
    const properties = {};
    const vocabularies = {};
    const propertyHolders = new Set();
    const shapeKey = ((row) => JSON.stringify([row.key, row.value.types, row.value.edge, row.value.values ?? null, row.value.format ?? null, row.value.pattern ?? null]));
    const bySignature = new Map();
    const firstUse = new Map();

    /** The vocabulary for a row's value list, its values matched under the property's term. */
    const vocabularyFor = ((propertyId, row, where) => {
        const searched = index.byId.has(propertyId) ? index.subtree(propertyId) : [];
        const values = row.value.values.map((notation) => ({ notation, term: valueTerm(notation, searched) }));
        const termOf = new Map(values.map((value) => [value.notation, value.term]));
        vocabularies[propertyId] = {
            strictness: row.value.strictness,
            status: terms[propertyId].status,
            values: values.map(({ notation, term }) => {
                const parent = notation.split('.').slice(0, -1).join('.');
                return { term: term ?? draft(`${terms[propertyId].omcToken}.${notation}`, notation), notation, broader: termOf.get(parent) ?? null, selects: null };
            }),
        };
        // A value's term could not be given twice in one list.
        const fixed = vocabularies[propertyId].values;
        fixed.forEach((value, at) => {
            if (fixed.findIndex((other) => other.term === value.term) !== at) {
                value.term = draft(`${terms[propertyId].omcToken}.${value.notation}`, value.notation);
                decide('value', where, `${value.notation} matched a term another value of this list has; given a Draft term`);
            }
        });
        fixed.forEach((value) => {
            const parent = value.notation.split('.').slice(0, -1).join('.');
            value.broader = fixed.find((other) => other.notation === parent)?.term ?? null;
            if (!index.byId.has(value.term)) return;
            useTerm(value.term);
        });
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
     * The class term for a selector value, not yet a class: by the tokens its notation could give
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
            id = draft(`${lowerFirst(cls.name)}${upperFirst(row.key)}`, row.title ?? row.key, row.description ?? '', lowerFirst(row.key));
            decide('split', `${cls.name}.${row.key}`, `${match.id} "${terms[match.id]?.label ?? match.id}" is already the property ${firstUse.get(match.id)}, with another shape or key; given a Draft term`);
        }
        if (!id) id = bySignature.get(`draft|${signature}`) ?? draft(row.key, row.title ?? row.key, row.description ?? '');
        if (properties[id]) return id;
        bySignature.set(`${match?.id ?? 'draft'}|${signature}`, id);
        firstUse.set(match?.id ?? id, `${cls.name}.${row.key}`);

        const types = row.value.types.map((type) => {
            if (typeof type === 'string') return type;
            const classId = classIdOf.get(type.class);
            if (!classId) {
                decide('type', `${cls.name}.${row.key}`, `type ${type.class} is not a class of the model; written as any`);
                return 'any';
            }
            return `class:${classId}`;
        });
        const record = { types: [...new Set(types)], status: terms[id].status };
        if (row.value.format) record.format = row.value.format;
        if (row.value.pattern) record.pattern = row.value.pattern;
        if (row.value.minimum !== undefined) record.minimum_value = row.value.minimum;
        if (row.value.maximum !== undefined) record.maximum_value = row.value.maximum;
        properties[id] = record;
        if (row.value.values) record.vocabulary = vocabularyFor(id, row, `${cls.name}.${row.key}`);
        return id;
    }

    /** A row record, with the JSON key the schema uses kept by an alias where the token differs. */
    const rowFor = ((cls, row) => {
        const property = propertyFor(cls, row);
        return { property, min: row.min, max: row.max, key: row.key };
    });

    read.classes.filter((cls) => !bags.has(cls.name)).forEach((cls) => {
        const id = classIdOf.get(cls.name);
        const root = roots.get(cls.name);
        classes[id].properties = cls.rows.filter((row) => !(root && row === root.bagRow)).map((row) => rowFor(cls, row));
    });

    // ---- Subclasses ----
    roots.forEach(({ selector, bag }, name) => {
        const rootId = classIdOf.get(name);
        const own = lowerFirst(name);
        const vocabularyId = classes[rootId].properties.find((row) => row.key === selector.key).property;
        const vocabulary = vocabularies[vocabularyId];
        const known = index.byId.has(rootId);
        // The Entity Structure's classes first; the terms' own arrangements (flat value lists) after.
        const searches = known ? [index.subtree(rootId, true), index.subtree(rootId)] : [];
        const classOfNotation = new Map([[own, rootId]]);
        const subclassValues = vocabulary.values.filter((value) => value.notation !== own);

        // First pass: a value's term by token: `digital.audio` is `digitalAudio` or `audio`.
        const found = new Map();
        subclassValues.forEach((value) => {
            const id = subclassTerm(value.notation, searches);
            if (id) {
                found.set(value.notation, id);
                classHolders.add(id);
            }
        });
        // Second pass: a value none matched whose children did is their shared parent there
        // (`digital` is Digital Object, the parent of Digital Audio).
        subclassValues.filter((value) => !found.has(value.notation)).forEach((value) => {
            const children = subclassValues.filter((other) => other.notation.startsWith(`${value.notation}.`)
                && other.notation.split('.').length === value.notation.split('.').length + 1 && found.has(other.notation));
            const parents = children.map((child) => [...(index.structureUnder.entries())]
                .filter(([, below]) => below.has(found.get(child.notation))).map(([parent]) => parent));
            const shared = parents.length ? parents.reduce((a, b) => a.filter((id) => b.includes(id))) : [];
            const id = shared.find((one) => !classHolders.has(one) && one !== rootId && searches[0].includes(one));
            if (id) {
                found.set(value.notation, id);
                classHolders.add(id);
            }
        });

        vocabulary.values.forEach((value) => {
            if (value.notation === own) {
                value.term = rootId;
                value.selects = rootId;
                return;
            }
            let id = found.get(value.notation);
            if (id) {
                useTerm(id);
            } else {
                id = draft(`${own}.${value.notation}`, value.notation.split('.').pop());
                decide('subclass', `${name} ${value.notation}`, 'no unused class in the Entity Structure matches it; given a Draft term');
            }
            const parent = value.notation.split('.').slice(0, -1).join('.');
            classOfNotation.set(value.notation, id);
            classes[id] = {
                kind: classes[rootId].kind,
                abstract: false,
                is_a: classOfNotation.get(parent) ?? rootId,
                mixins: [],
                closed: false,
                properties: [],
                status: terms[id].status,
            };
            value.term = id;
            value.selects = id;
        });
        vocabulary.values.forEach((value) => {
            const parent = value.notation.split('.').slice(0, -1).join('.');
            // A top-level value sits under the root's own value; the root's value is the top.
            const top = value.selects === rootId ? null : rootId;
            value.broader = parent ? (classOfNotation.get(parent) ?? null) : top;
        });

        // Each key of the object on the Subclasses whose term files it.
        const subclassIds = [...classOfNotation.values()].filter((id) => id !== rootId);
        const firstLevel = subclassIds.filter((id) => classes[id].is_a === rootId);
        (bag?.rows ?? []).forEach((row) => {
            const placed = rowFor(bag, row);
            const filedUnder = subclassIds.filter((id) => index.under.get(id)?.has(placed.property));
            const on = filedUnder.length ? filedUnder : firstLevel;
            if (!filedUnder.length) decide('subclass key', `${name}.${row.key}`, 'filed under no Subclass in the Entity Structure; put on every first-level Subclass');
            on.forEach((id) => classes[id].properties.push({ ...placed }));
        });
    });

    // ---- names: an alias wherever the token does not give the schema's key ----
    Object.values(classes).forEach((cls) => cls.properties.forEach((row) => {
        const property = properties[row.property];
        const token = terms[row.property].omcToken;
        const edge = property.types.some((type) => type.startsWith('class:') && classes[type.slice(6)]?.kind === 'entity');
        const natural = edge ? upperFirst(token) : lowerFirst(token);
        if (natural !== row.key && property.alias === undefined) {
            property.alias = row.key;
            decide('name', row.key, `its term ${row.property} "${terms[row.property].label}" has token ${token}, so the record names the key ${row.key}`);
        } else if (property.alias !== undefined && property.alias !== row.key) {
            decide('name', row.key, `${row.property} is also the key ${property.alias}; one property has one key`);
        }
        delete row.key;
    }));

    // A vocabulary is Published only when every value's term is.
    Object.values(vocabularies).forEach((vocabulary) => {
        if (vocabulary.status === 'published' && vocabulary.values.some((value) => terms[value.term].status !== 'published')) {
            vocabulary.status = 'draft';
        }
    });

    const raw = {
        $comment: `Seeded from ${line.json.schemaVersion}. Ids starting draft: are proposed terms.`,
        modelFormat: 1,
        line,
        terms,
        classes,
        properties,
        vocabularies,
        edges: [],
        rules: [],
    };
    return { raw, decisions };
}
