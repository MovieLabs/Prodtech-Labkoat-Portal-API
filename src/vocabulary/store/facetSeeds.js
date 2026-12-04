/**
 * The controlled sets a term's labels, notes and examples are classified by.
 *
 * ## The `skos` field is what lets this model exceed SKOS without lying in the output
 *
 * The vocabulary records more than SKOS can express — that a name is an abbreviation rather than a
 * synonym, that a note is creative intent rather than editorial. SKOS has one predicate where we
 * have several, so each value declares **its own projection**: a synonym and an abbreviation both
 * become `skos:altLabel` on export, and stay distinguishable everywhere else.
 *
 * A value with `skos: null` is dropped from SKOS output **by declaration** rather than by accident.
 * That distinction is the whole point: today's serializers silently omit whatever they were not
 * written to handle, and nothing records that a decision was made.
 *
 * ## These are seeds, not a schema
 *
 * A missing facet or value is added and nothing is overwritten, because the lists are meant to be edited
 * in the tool. Adding "trade name" as a kind of label is an editor's job, not a deploy.
 *
 * @module vocabulary/store/facetSeeds
 */

import { DICTIONARY_FACET_ID, LINK_TYPE_FACET_ID } from '../dictionaries.js';
import { TAG_FACET_ID } from '../tags.js';

import { vocabularyWrite } from './vocabularyWrite.js';

/** Who the history says wrote a seed. */
export const SEED_ACTOR = 'seed';

/**
 * @typedef {object} FacetValue
 * @property {object} label - Multilingual display name, keyed by language
 * @property {string|null} [skos] - The SKOS predicate this projects to, or null to drop it
 */

/**
 * The seed facets.
 *
 * `key` names the field each value carries, and it is deliberately the **same name as the field on
 * the term** it fills — a `labelType` value is keyed `labelType`. Nothing has to be translated
 * between the facet and the thing it classifies.
 *
 * @type {Array<object>}
 */
export const FACET_SEEDS = [
    {
        _id: 'facet:labelType',
        appliesTo: 'label',
        key: 'labelType',
        label: { en: 'Label' },
        definition: { en: 'The set of allowed labels.' },
        values: [
            // Exactly one `pref` per language per term — enforced on write, not here. This is the
            // one cost of collapsing prefLabel into the label array, and it is worth paying: a
            // preferred name is a kind of name, not a different field.
            { labelType: 'pref', label: { en: 'Preferred' }, skos: 'skos:prefLabel' },
            { labelType: 'alternate', label: { en: 'Alternate' }, skos: 'skos:altLabel' },
            { labelType: 'synonym', label: { en: 'Synonym' }, skos: 'skos:altLabel' },
            { labelType: 'abbreviation', label: { en: 'Abbreviation' }, skos: 'skos:altLabel' },
            { labelType: 'acronym', label: { en: 'Acronym' }, skos: 'skos:altLabel' },
            // The token OMC-JSON uses for this term — `audio` where the preferred name is `Audio`.
            // A view that publishes controlled values renders from this kind instead of the
            // preferred one.
            //
            // **`skos: null`, so it is omitted from SKOS by declaration.** It was `altLabel`, which
            // is defensible — it is a genuine alternative name — but it put a lowercase echo of the
            // preferred label on nearly every concept, which reads as noise rather than as a name
            // anyone would search for. Declaring the omission is the supported way to say that: the
            // generator drops it silently, where a type missing from the facet altogether is dropped
            // *and reported*, and blocks editing every term still carrying one.
            { labelType: 'omcToken', label: { en: 'OMC Token' }, skos: null },
            // A known-wrong spelling, recorded so a search can find it. `hiddenLabel` is exactly
            // what SKOS provides for this and the old model had no way to say it.
            { labelType: 'misspelling', label: { en: 'Misspelling' }, skos: 'skos:hiddenLabel' },
        ],
    },
    {
        _id: 'facet:noteType',
        appliesTo: 'note',
        key: 'noteType',
        label: { en: 'Note' },
        definition: { en: 'The set of allowed notes.' },
        values: [
            { noteType: 'editorial', label: { en: 'Editorial' }, skos: 'skos:editorialNote' },
            // No SKOS predicate means this; `skos:note` is the general case and the honest choice.
            { noteType: 'creativeIntent', label: { en: 'Creative Intent' }, skos: 'skos:note' },
            { noteType: 'scope', label: { en: 'Scope' }, skos: 'skos:scopeNote' },
            { noteType: 'history', label: { en: 'History' }, skos: 'skos:historyNote' },
            { noteType: 'change', label: { en: 'Change' }, skos: 'skos:changeNote' },
            // An open question about the term, deleted once resolved. Working state, never published.
            { noteType: 'issue', label: { en: 'Issue' }, skos: null },
        ],
    },
    {
        _id: LINK_TYPE_FACET_ID,
        appliesTo: 'link',
        key: 'linkType',
        label: { en: 'Link' },
        definition: { en: 'The kinds of link one term can make to another.' },
        // Kept in the store and not published: no SKOS predicate on any of them. Publishing one
        // (`dct:isReplacedBy`, `skos:closeMatch`) is setting its SKOS predicate in the facet editor.
        values: [
            { linkType: 'replacedBy', label: { en: 'Replaced by' }, skos: null },
            // Recorded so the duplicate check stops pairing two terms that share a name on purpose.
            { linkType: 'distinctFrom', label: { en: 'Distinct from' }, skos: null },
            { linkType: 'closeMatch', label: { en: 'Close match' }, skos: null },
        ],
    },
    {
        _id: DICTIONARY_FACET_ID,
        appliesTo: 'dictionary',
        key: 'dictionary',
        label: { en: 'Dictionaries' },
        definition: {
            en: 'The named sets of terms the vocabulary is organised into, each with its own tags '
                + 'and views.',
        },
        // Seeded empty for the reason the tag list is: a seeded value cannot be deleted.
        values: [],
    },
    {
        _id: 'facet:exampleType',
        appliesTo: 'example',
        key: 'exampleType',
        label: { en: 'Example' },
        definition: { en: 'The set of allowed examples.' },
        values: [
            { exampleType: 'example', label: { en: 'Example' }, skos: 'skos:example' },
            { exampleType: 'url', label: { en: 'URL' }, skos: 'skos:example' },
        ],
    },
    {
        _id: TAG_FACET_ID,
        appliesTo: 'tag',
        key: 'tag',
        label: { en: 'Tags' },
        definition: {
            en: 'The tags a term can be given, each a single word. A view chooses which of these '
                + 'it offers.',
        },
        // **Seeded empty**, because `reconcileFacetValues` puts back any seeded value missing from
        // the store — so a seeded tag could never be deleted. No `skos` either: a tag has no SKOS
        // projection.
        values: [],
    },
    {
        _id: 'facet:status',
        appliesTo: 'status',
        key: 'status',
        label: { en: 'Status' },
        definition: {
            en: 'The set of allowed statuses. How settled a term is; a view publishes some of '
                + 'these and not others.',
        },
        // Held as data for the same reason the rest are: the old serializers each carried their own
        // copy of this list (`const status = ['published','review']`, twice) and an editor could not
        // see it, let alone change it. **Not yet enforced on write** — every migrated term already
        // carries a status, and turning validation on before checking the store against this list
        // would refuse edits to terms nobody has touched.
        values: [
            { status: 'published', label: { en: 'Published' }, skos: null },
            { status: 'review', label: { en: 'In review' }, skos: null },
            { status: 'proposed', label: { en: 'Proposed' }, skos: null },
            { status: 'deprecated', label: { en: 'Deprecated' }, skos: null },
        ],
    },
];

/**
 * Write any seed facet the store is missing, and any seed value a stored facet is missing, as the
 * actor `seed`.
 *
 * **This adds and never removes or rewrites.** The lists are editable in the tool, so a value an
 * editor changed keeps their version; a value they deleted does come back. A whole-facet insert
 * alone would never reach a store that already holds the facet, and a value missing from its set
 * makes the SKOS export drop every label using it and the validator refuse the next edit to any term
 * carrying one.
 *
 * @returns {Promise<{inserted: number, added: Array<{facet: string, value: string}>}>}
 */
export async function ensureFacetSeeds() {
    const work = vocabularyWrite(SEED_ACTOR);
    let inserted = 0;
    const added = [];

    for (const seed of FACET_SEEDS) {
        const held = await work.read('facet', seed._id);
        if (!held) {
            work.create('facet', seed);
            inserted += 1;
            continue;
        }
        const have = new Set((held.values ?? []).map((value) => value[seed.key]));
        const missing = (seed.values ?? []).filter((value) => !have.has(value[seed.key]));
        if (!missing.length) continue;
        missing.forEach((value) => added.push({ facet: seed._id, value: value[seed.key] }));
        await work.change('facet', seed._id, (facet) => ({ ...facet, values: [...(facet.values ?? []), ...missing] }));
    }

    await work.commit();
    return { inserted, added };
}

/**
 * Index the seeds by the value each carries, so a projection can be looked up without a scan.
 *
 * @param {Array<object>} facetDocs - Facet documents, as stored
 * @returns {Map<string, Map<string, (string|null)>>} `appliesTo` → value → SKOS predicate
 */
export function skosProjectionIndex(facetDocs) {
    const byTarget = new Map();
    facetDocs.forEach((facet) => {
        const values = new Map();
        (facet.values ?? []).forEach((value) => {
            values.set(value[facet.key], value.skos ?? null);
        });
        byTarget.set(facet.appliesTo, values);
    });
    return byTarget;
}
