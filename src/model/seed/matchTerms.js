/**
 * Which vocabulary term each class and each row of a read schema is.
 *
 * A class is matched by name: the Entity Structure's class of that name first, then any term whose
 * label or token gives the name. A row is matched by its key: among the terms placed under its
 * class's term first, then any term whose authored token is the key, then any term whose label
 * gives it. Every match records how it was made, and a key that several terms could be is reported
 * with all of them, so a person settles it. Nothing is guessed silently.
 *
 * @module model/seed/matchTerms
 */

import { labelOfType, prefLabel, tokenFromName } from '../../vocabulary/store/read.js';
import { lowerFirst, upperFirst } from '../serializations/casing.js';

/** The tags that make a placement in the Entity Structure a class, as OMC-Development's `RDF-Testing/generate.js` reads them. */
const CLASS_TAGS = ['RDF-Entity', 'RDF-Abstract'];

/**
 * A class's RDF local name from its label, as `RDF-Testing/generate.js` derives it:
 * "Narrative Set Dressing" → `NarrativeSetDressing`, "Digital Audio-Visual" → `DigitalAudioVisual`.
 *
 * @param {string} label
 * @returns {string}
 */
export const className = ((label) => String(label ?? '')
    .replace(/[^A-Za-z0-9 _]/g, '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(''));

/** The authored token, or null. A derived one is a guess, and is matched as a label. */
const authoredToken = ((term) => (term.label ?? []).find((entry) => entry.labelType === 'omcToken')?.value ?? null);

/**
 * @typedef {object} Match
 * @property {string|null} id - The term, or null when none or several fit
 * @property {string} how - `structure`, `token`, `label`, `none` or `several`
 * @property {string[]} candidates - Every term that fit, when there was a choice
 */

/**
 * Match a read schema's classes and rows to terms.
 *
 * @param {object} read - From `readSchema`
 * @param {Array<object>} terms - Every vocabulary term
 * @param {object} structure - The Entity Structure view, from `toViewJson`
 * @returns {{classes: Map<string, Match>, rows: Map<string, Match>, index: object}} Rows are keyed
 *   `Class.key`. `index` says what is placed under a term (`under`, `subtree`) and a term's token.
 */
export function matchTerms(read, terms, structure) {
    const byId = new Map(terms.map((term) => [term._id, term]));
    const index = ((keyOf) => {
        const map = new Map();
        terms.forEach((term) => [keyOf(term)].flat().filter(Boolean).forEach((key) => {
            if (!map.has(key)) map.set(key, []);
            map.get(key).push(term._id);
        }));
        return map;
    });
    const byToken = index(authoredToken);
    const byLabelToken = index((term) => tokenFromName(prefLabel(term)));
    const byClassName = index((term) => className(prefLabel(term)));

    // The Entity Structure: its classes by name, and the terms placed under each term.
    const viewId = structure.view.id;
    const structureClasses = new Map();
    const under = new Map();
    const walk = ((nodes, parent) => nodes.forEach((node) => {
        if (node.collection === viewId || (node.tags ?? []).some((tag) => CLASS_TAGS.includes(tag))) {
            const name = className(node.label);
            if (!structureClasses.has(name)) structureClasses.set(name, new Set());
            structureClasses.get(name).add(node.id);
        }
        if (parent) {
            [under, structureUnder].forEach((map) => {
                if (!map.has(parent)) map.set(parent, new Set());
                map.get(parent).add(node.id);
            });
        }
        walk(node.children ?? [], node.id);
    }));
    // The Entity Structure's placements alone, before the terms' own arrangements are added.
    const structureUnder = new Map();
    walk(structure.tree, null);
    // A term's own arrangements place terms under it too.
    terms.forEach((term) => (term.fork ?? []).forEach((fork) => (fork.member ?? []).forEach((member) => {
        if (!under.has(term._id)) under.set(term._id, new Set());
        under.get(term._id).add(member.term);
    })));

    /** The one candidate, or a choice reported as several. */
    const decide = ((how, ids) => {
        const unique = [...new Set(ids)].filter((id) => byId.has(id));
        if (unique.length === 1) return { id: unique[0], how, candidates: unique };
        if (unique.length > 1) {
            const published = unique.filter((id) => byId.get(id).status === 'published');
            if (published.length === 1) return { id: published[0], how, candidates: unique };
            return { id: null, how: 'several', candidates: unique };
        }
        return null;
    });

    const classes = new Map();
    read.classes.forEach((cls) => {
        if (classes.has(cls.name)) return;
        classes.set(cls.name, decide('structure', [...(structureClasses.get(cls.name) ?? [])])
        ?? decide('token', byToken.get(lowerFirst(cls.name)) ?? [])
        ?? decide('label', byClassName.get(cls.name) ?? [])
        ?? { id: null, how: 'none', candidates: [] });
    });

    /** Whether a term answers to a key: its authored token, its label's token, or (for an edge) its class name. */
    const answers = ((id, key) => {
        const term = byId.get(id);
        if (!term) return false;
        const token = authoredToken(term) ?? tokenFromName(prefLabel(term));
        return token === key || token === lowerFirst(key) || upperFirst(token) === key
            || className(labelOfType(term)) === key;
    });

    /** Every term placed below a term, nearest first: in the Entity Structure alone, or with the terms' own arrangements. */
    const subtree = ((id, structureOnly = false) => {
        const map = structureOnly ? structureUnder : under;
        const seen = new Set();
        const queue = [...(map.get(id) ?? [])];
        while (queue.length) {
            const next = queue.shift();
            if (!seen.has(next) && next !== id) {
                seen.add(next);
                queue.push(...(map.get(next) ?? []));
            }
        }
        return [...seen];
    });

    // An inline class with no term of its own (a `…Properties` object) is searched under the term
    // of the class that holds it.
    const holder = new Map();
    read.classes.forEach((cls) => cls.rows.forEach((row) => row.value.types
        .filter((type) => typeof type !== 'string' && !row.value.edge && !holder.has(type.class))
        .forEach((type) => holder.set(type.class, cls.name))));
    const searchRoot = ((name, seen = new Set()) => {
        if (classes.get(name)?.id) return classes.get(name).id;
        if (seen.has(name) || !holder.has(name)) return null;
        seen.add(name);
        return searchRoot(holder.get(name), seen);
    });

    const rows = new Map();
    read.classes.forEach((cls) => cls.rows.forEach((row) => {
        const owner = searchRoot(cls.name);
        const near = owner ? [...(under.get(owner) ?? [])].filter((id) => answers(id, row.key)) : [];
        const below = owner && !near.length ? subtree(owner).filter((id) => answers(id, row.key)) : [];
        rows.set(`${cls.name}.${row.key}`, decide('structure', near) ?? decide('structure', below)
        ?? decide('token', [...(byToken.get(row.key) ?? []), ...(byToken.get(lowerFirst(row.key)) ?? [])])
        ?? decide('label', [...(byLabelToken.get(lowerFirst(row.key)) ?? [])])
        ?? { id: null, how: 'none', candidates: [] });
    }));

    const tokenOf = ((id) => {
        const term = byId.get(id);
        return term ? (authoredToken(term) ?? tokenFromName(prefLabel(term))) : null;
    });
    return { classes, rows, index: { byId, under, structureUnder, subtree, tokenOf } };
}
