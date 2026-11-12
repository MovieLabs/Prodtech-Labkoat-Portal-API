/**
 * OMC-JSON as a serialization of the model: the `json` block it reads, its check, and its generators.
 *
 * @module model/serializations/json
 */

import { blocks } from './blocks.js';
import { checkJson } from './check.js';

export { openJson } from './openJson.js';
export { genJsonSchema, genSubclassTable } from './schema.js';

export const json = { name: 'json', label: 'JSON', blocks, check: checkJson };
