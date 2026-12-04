/**
 * Migration 0002: organise the vocabulary into Dictionaries.
 *
 * - A store with no Dictionaries gets the four below, OMC-Model's tag set being every tag there is.
 * - A view with no Dictionary gets the one `VIEW_DICTIONARY` names for it; one not named there
 *   refuses the migration. A view with a Dictionary already is left alone.
 * - Every plain-string tag becomes an OMC-Model tag.
 * - Membership follows from the views, as in every commit.
 *
 * Only what is missing is added, so the migration changes nothing in a store organised already,
 * including one whose Dictionaries have since been edited.
 *
 * Not compatible: code from before Dictionaries reads only plain-string tags.
 *
 * @module vocabulary/migrations/0002-dictionaries
 */

import { ValidationError } from '../../concurrency.js';
import { DICTIONARY_FACET_ID, LEGACY_TAG_DICTIONARY, prepareDictionaryValues } from '../dictionaries.js';
import { FACET_SEEDS } from '../store/facetSeeds.js';
import { tagKeys } from '../tags.js';

/** The Dictionaries a store without any is given, in the order the list shows them. */
const DICTIONARIES = [
    { dictionary: 'omc', label: { en: 'OMC' } },
    { dictionary: LEGACY_TAG_DICTIONARY, label: { en: 'OMC-Model' } },
    { dictionary: 'security', label: { en: 'Security' } },
    { dictionary: 'creative', label: { en: 'Creative' } },
];

/** The Dictionary each view without one is given. */
const VIEW_DICTIONARY = {
    'view:entity-structure': LEGACY_TAG_DICTIONARY,
    'view:media-creation': 'omc',
    'view:media-creation-v3-0': 'omc',
    'view:asset-structure-v30': 'omc',
    'view:asset-function-values': 'omc',
    'view:narrative-entities': LEGACY_TAG_DICTIONARY,
    'view:omc-properties': 'omc',
    'view:omc-controlled-vocabularies': 'omc',
    'view:coll-testing': 'omc',
    'view:creative-vocab': 'creative',
    'view:security': 'security',
};

export default {
    id: '0002-dictionaries',
    title: 'Organise the vocabulary into Dictionaries',
    compatible: false,
    async up({ work }) {
        const facets = await work.find('facet', {});
        const known = tagKeys(facets);
        const stored = facets.find((facet) => facet._id === DICTIONARY_FACET_ID);

        let dictionariesAdded = 0;
        if (!(stored?.values ?? []).length) {
            const values = DICTIONARIES.map((value) => ({
                ...value, tags: value.dictionary === LEGACY_TAG_DICTIONARY ? [...known] : [],
            }));
            const prepared = prepareDictionaryValues(values, known);
            if (prepared.errors.length) throw new ValidationError(prepared.errors);
            const base = stored ?? FACET_SEEDS.find((facet) => facet._id === DICTIONARY_FACET_ID);
            await work.put('facet', { ...base, values: prepared.values });
            dictionariesAdded = values.length;
        }

        const views = (await work.find('view', {})).filter((view) => !view.dictionary);
        const unmapped = views.filter((view) => !VIEW_DICTIONARY[view._id]).map((view) => view._id);
        if (unmapped.length) {
            throw new ValidationError([`These views have no Dictionary, and none is named for them: ${unmapped.join(', ')}`]);
        }
        for (const view of views) {
            await work.change('view', view._id, (doc) => {
                const { tags: _offeredByTheDictionary, ...rest } = doc;
                return { ...rest, dictionary: VIEW_DICTIONARY[view._id] };
            });
        }

        const plain = await work.find('term', { tag: { $type: 'string' } });
        for (const term of plain) {
            await work.change('term', term._id, (doc) => ({
                ...doc,
                tag: doc.tag.map((entry) => (typeof entry === 'string' ? { dictionary: LEGACY_TAG_DICTIONARY, tag: entry } : entry)),
            }));
        }

        return { dictionariesAdded, viewsGiven: views.length, termsRetagged: plain.length };
    },
};
