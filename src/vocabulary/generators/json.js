/**
 * A view as a shaped JSON document.
 *
 * Deliberately **not** the resolution this service works in. A consumer that reads the internal
 * shape is coupled to how resolution happens to be implemented; this is a document with a stated
 * shape that can stay stable while the inside changes.
 *
 * Nested, because a taxonomy read by a person or drawn by a UI wants nesting, and because the flat
 * placement list exists precisely so the nesting can be rebuilt to order.
 *
 * @module vocabulary/generators/json
 */

import {
    schemeHeads, schemesOf, tagsFor, topConceptOf,
} from '../resolve.js';
import { ontologyFor } from '../store/ids.js';
import { localised, otherLabels, prefLabel } from '../store/read.js';
import { tagWords } from '../tags.js';

/**
 * One term, as this view presents it.
 *
 * Labels keep their types — that is the whole point of the model, and flattening them here would
 * throw away in the output the distinction the store went to trouble to record.
 *
 * @param {object} resolution
 * @param {object} placement
 * @param {Map<string, string>} words - Tag key to the word it is published as
 * @returns {object}
 */
function node(resolution, placement, words) {
    const term = resolution.terms.get(placement.termId);
    const { language } = resolution;

    const entry = {
        id: placement.termId,
        label: placement.display,
        prefLabel: prefLabel(term, language),
        definition: localised(term.definition, language),
        status: term.status,
        // Which collection declares this placement, as distinct from the schemes enclosing it: a
        // fork repoints one collection's placements, so an editor forking a term needs it.
        collection: placement.collectionId,
        mid: placement.mid,
        children: [],
    };

    const alternates = otherLabels(term);
    if (alternates.length) {
        entry.labels = alternates.map((label) => ({
            value: label.value,
            type: label.labelType,
            language: label.language,
        }));
    }

    if (term.note?.length) {
        entry.notes = term.note.map((n) => ({ value: n.value, type: n.noteType, language: n.language }));
    }
    if (term.example?.length) {
        entry.examples = term.example.map((e) => ({ value: e.value, type: e.exampleType, language: e.language }));
    }

    const tags = tagsFor(resolution, placement.termId);
    if (tags.length) entry.tags = tags.map((key) => words.get(key) ?? key);

    const schemes = schemesOf(placement);
    if (schemes.length) entry.inCollections = schemes;

    const tops = topConceptOf(placement);
    if (tops.length) entry.topOf = tops;

    return entry;
}

/**
 * The view as a nested document.
 *
 * @param {object} resolution
 * @param {Array<object>} [facets] - The controlled sets, for the word each tag is called by
 * @returns {object}
 */
export function toViewJson(resolution, facets = []) {
    const { view, language } = resolution;
    const words = tagWords(facets, language);

    // Rebuild the nesting from the flat list, keyed by path rather than term id, so each copy of a
    // term keeps its own children. Two placements of one term under one parent share a path.
    const byPath = new Map();
    const roots = [];
    const heads = schemeHeads(resolution);

    const pathKey = ((entries) => entries.map((entry) => entry.id).join('>'));

    resolution.placements.forEach((placement) => {
        const entry = node(resolution, placement, words);
        entry.kind = 'term';
        // The scheme this term heads, where a view attaches it: the same id the SKOS gives.
        if (!placement.path.length && heads.has(placement.termId)) {
            entry.scheme = heads.get(placement.termId);
        }
        byPath.set(pathKey([...placement.path, { id: placement.termId }]), entry);

        const parent = placement.path.length ? byPath.get(pathKey(placement.path)) : null;
        (parent ?? { children: roots }).children.push(entry);
    });

    return {
        view: {
            id: view._id,
            label: prefLabel(view, language),
            definition: localised(view.definition, language),
            // The ontology this view publishes under, as `ontologyFor` gives it for the SKOS too,
            // whether or not the view states one.
            publishedAs: ontologyFor(view),
            labelStyle: view.labelStyle ?? 'plain',
            status: resolution.status,
        },
        generated: null, // Stamped by the caller; this module must stay deterministic
        // Two counts: a term in three collections is one term and three placements.
        terms: new Set(resolution.placements.map((placement) => placement.termId)).size,
        placements: resolution.placements.length,
        tree: roots,
    };
}
