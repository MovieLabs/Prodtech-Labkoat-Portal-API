/**
 * The OMC model documents as a serialization of the model: how they write a class's attributes.
 * Its block on a subset names the document that subset is (`blocks.js`). It asks nothing of the model
 * beyond what the model check does.
 *
 * @module model/serializations/docs
 */

import { blocks } from './blocks.js';
import { docsNames, docsView } from './view.js';

export const docs = {
    name: 'docs', label: 'Docs', blocks, check: (() => []), names: docsNames, view: docsView,
};
