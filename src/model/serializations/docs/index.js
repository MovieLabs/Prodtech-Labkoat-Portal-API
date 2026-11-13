/**
 * The OMC model documents as a serialization of the model: how they write a class's attributes.
 * It keeps no block on any record and asks nothing of the model beyond what the model check does.
 *
 * @module model/serializations/docs
 */

import { docsNames, docsView } from './view.js';

export { openDocs } from './openDocs.js';

export const docs = {
    name: 'docs', label: 'Docs', blocks: {}, check: (() => []), names: docsNames, view: docsView,
};
