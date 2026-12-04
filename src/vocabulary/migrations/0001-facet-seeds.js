/**
 * Migration 0001: the facet seeds, as `FACET_SEEDS` held them when the ledger began.
 *
 * @module vocabulary/migrations/0001-facet-seeds
 */

import { addFacetSeeds } from '../store/facetSeeds.js';

export default {
    id: '0001-facet-seeds',
    title: 'Add the seed facets and their values',
    compatible: true,
    up: ({ work }) => addFacetSeeds(work),
};
