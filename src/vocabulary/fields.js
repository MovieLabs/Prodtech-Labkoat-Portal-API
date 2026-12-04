/**
 * What a column can hold, and how it is filled.
 *
 * A tabular profile names its columns by a **source** — `id`, `definition`, `label:acronym`. This
 * module owns both halves of that: which sources exist, and what each one produces for a term.
 *
 * ## A source is written the way the model is
 *
 * `label:acronym`, `note:editorial`, `example:url`. The prefix is the array on the term and the
 * suffix is the type within it, so a source says where its value comes from without anybody having
 * to learn a second vocabulary for it.
 *
 * **Every typed source names a type the controlled set declares, and nothing else**: there is no
 * aggregate source standing for several types at once.
 *
 * A source that is not one of the typed arrays is written plainly: `id`, `status`, `broader`,
 * `tags` — one column, since there is one tag list and a view decides which of it applies. There
 * is no source for the name a view renders a term under, the dotted compound the graph draws: a
 * term has labels, of the types the controlled set declares, and nothing else.
 *
 * ## Why the catalogue is computed and served
 *
 * Half the sources are not knowable in advance. `label:acronym` exists because somebody added
 * *acronym* to the label set, and adding *trade name* makes `label:tradeName` selectable with no
 * deploy. So the catalogue is derived from the facets and handed to clients, rather than restated
 * in each of them.
 *
 * ## Every source returns an array
 *
 * Even the single-valued ones. A tabular format joins them with the profile's separator, a workbook
 * might not, and a caller that receives a string cannot tell an empty cell from a term with no
 * acronym. Joining is a formatting decision and belongs to the format.
 *
 * @module vocabulary/fields
 */

import { broaderOf, displayName, schemeHeads, schemesOf, tagsFor } from './resolve.js';
import { derivedLabel, labelOfType, localised, prefLabel } from './store/read.js';
import { tagWords } from './tags.js';

/**
 * Scheme identifier to the preferred label of the term heading it.
 *
 * A scheme id is derived (`mlv:c-0001a7` heads `mlv:s-media-creation.0001a7` in the view that
 * attaches it) and legible to nobody, so a column of
 * them says nothing a reader can use. Cached per resolution because every row asks, and the answer
 * is the same for all of them.
 *
 * @type {WeakMap<object, Map<string, string>>}
 */
const schemeLabelCache = new WeakMap();

/**
 * @param {object} resolution
 * @param {string} language
 * @returns {Map<string, string>}
 */
function schemeLabels(resolution, language) {
    const held = schemeLabelCache.get(resolution);
    if (held) return held;

    const labels = new Map();
    schemeHeads(resolution).forEach((schemeId, termId) => {
        const head = resolution.terms.get(termId);
        // The identifier where the head is missing: a view attaches a term that no longer exists.
        labels.set(schemeId, head ? prefLabel(head, language) : schemeId);
    });

    schemeLabelCache.set(resolution, labels);
    return labels;
}

/**
 * The sources that exist whatever the controlled sets say.
 *
 * `heading` is what a column of this becomes in an export unless somebody renames it, and `describes`
 * is what the source means, for a reader choosing between thirty of them. Neither is a second name
 * for the source — the source names itself.
 *
 * @type {Array<{source: string, describes: string, group: string, multi: boolean}>}
 */
const STRUCTURAL = [
    { source: 'id', heading: 'id', describes: 'The term identifier', group: 'Structure', multi: false },
    { source: 'definition', heading: 'definition', describes: 'The definition', group: 'Structure', multi: false },
    { source: 'status', heading: 'status', describes: 'The term status', group: 'Structure', multi: false },
    { source: 'scheme', heading: 'scheme', describes: 'The schemes it is published under, by label', group: 'Structure', multi: true },
    { source: 'collections', heading: 'collections', describes: 'Collections using it', group: 'Structure', multi: true },
    { source: 'broader', heading: 'broader', describes: 'The term it sits under', group: 'Structure', multi: true },
    { source: 'placements', heading: 'placements', describes: 'How many times it is placed', group: 'Structure', multi: false },
    { source: 'tags', heading: 'tags', describes: 'Its tags, of those this view offers', group: 'Tags', multi: true },
];

/**
 * Every source a column may name, this vocabulary's own types included.
 *
 * @param {Array<object>} facetDocs - Facet documents, as stored
 * @returns {Array<{source: string, describes: string, group: string, multi: boolean}>}
 */
export function fieldCatalogue(facetDocs = []) {
    const typed = facetDocs.flatMap((facet) => {
        const prefix = { label: 'label', note: 'note', example: 'example' }[facet.appliesTo];
        if (!prefix) return [];

        return (facet.values ?? []).map((value) => {
            const type = value[facet.key];
            return {
                source: `${prefix}:${type}`,
                // A value's heading in the controlled set is a column's default name, so renaming
                // it there renames it in every export that has not overridden it.
                heading: value.label?.en ?? type,
                describes: `${facet.label?.en ?? facet.appliesTo}: ${value.label?.en ?? type}`,
                group: { label: 'Labels', note: 'Notes', example: 'Examples' }[facet.appliesTo],
                multi: true,
            };
        });
    });

    return [...STRUCTURAL, ...typed];
}

/** Whether a source is one this vocabulary offers. */
export const isField = ((source, facetDocs) => fieldCatalogue(facetDocs)
    .some((entry) => entry.source === source));

/**
 * What a source produces for one term.
 *
 * @param {string} source
 * @param {object} context
 * @param {object} context.term - The term document
 * @param {Array<object>} context.placements - The placements this row covers. One for a placement
 *   row; every placement of the term for a term row
 * @param {object} context.resolution
 * @param {Array<object>} context.facets - Needed by `tags`, for the word each tag is called by.
 *   The resolution does not carry them
 * @param {string} context.language
 * @returns {Array<string>}
 */
export function valueAt(source, { term, placements, resolution, facets = [], language }) {
    const unique = ((values) => [...new Set(values.filter((value) => value !== null && value !== undefined && value !== ''))]);

    switch (source) {
        case 'id': return [term._id];
        case 'definition': return [localised(term.definition, language) ?? ''];
        case 'status': return [term.status ?? ''];
        case 'scheme': {
            const labels = schemeLabels(resolution, language);
            return unique(placements.flatMap((placement) => schemesOf(placement))
                .map((schemeId) => labels.get(schemeId) ?? schemeId));
        }
        case 'collections': return unique(placements.map((placement) => placement.collectionId));
        case 'broader': return unique(placements.map((placement) => broaderOf(placement)));
        case 'placements': return [String(placements.length)];
        // Published by word, never by key: a key keeps the spelling a tag was created with.
        case 'tags': {
            const words = tagWords(facets, language);
            return tagsFor(resolution, term._id).map((key) => words.get(key) ?? key);
        }

        default: break;
    }

    const [prefix, type] = source.split(/:(.*)/s);

    // A column states a property, so it never falls back to the preferred label as `labelOfType`
    // does; a derived label (`omcToken`) is still used.
    if (prefix === 'label') {
        const view = resolution?.view ?? {};
        const names = view.labelType ?? 'pref';

        // The label type this view names terms by is rendered as the view renders it (dotted per
        // `labelStyle`, as the graph draws it), one value per placement.
        if ((type || 'pref') === names) {
            return unique(placements.map((placement) => displayName(
                placement, resolution.terms, view.labelStyle ?? 'plain', names, language,
            )));
        }

        // Exactly one preferred label per language, so it is asked for by name.
        if (!type || type === 'pref') return [labelOfType(term, 'pref', language)];

        // Every label of the type, not the first: a term with three synonyms has three.
        const carried = (term?.label ?? [])
            .filter((entry) => entry.labelType === type)
            .filter((entry) => !entry.language || entry.language === language)
            .map((entry) => entry.value)
            .filter(Boolean);
        if (carried.length) return carried;

        const derived = derivedLabel(term, type);
        return derived ? [derived] : [];
    }
    if (prefix === 'note') {
        return (term.note ?? []).filter((entry) => entry.noteType === type).map((entry) => entry.value);
    }
    if (prefix === 'example') {
        return (term.example ?? []).filter((entry) => entry.exampleType === type).map((entry) => entry.value);
    }
    // A set value removed after the profile was saved. Empty rather than thrown, so the export
    // still runs; it is reported alongside.
    return [];
}
