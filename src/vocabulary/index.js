/**
 * What code outside the vocabulary may use of it: reads only.
 *
 * The edges import nothing else from the vocabulary (ESLint enforces it), so the vocabulary's store
 * can change shape without reaching them. Writes to the vocabulary go through its own routes.
 *
 * @module vocabulary
 */

/** A view resolved to the terms it places, for the statuses asked for. */
export { resolveView } from './resolve.js';

/** A resolved view as a JSON tree, with each term's facets read. */
export { toViewJson } from './generators/json.js';

/** Terms by id, the views, and the facets (the controlled sets terms draw on). */
export { getTerms, listFacets, listViews } from './store/read.js';

/** The tag words the facets define. */
export { tagWords } from './tags.js';

/** The namespace every vocabulary id carries, and that edge and predicate ids share. */
export { NAMESPACE } from './store/ids.js';

/** The views code names by id. */
export { KNOWN_VIEWS } from './views.js';
