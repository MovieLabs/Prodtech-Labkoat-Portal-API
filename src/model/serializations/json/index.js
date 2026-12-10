/**
 * OMC-JSON as a serialization of the model: the `json` block it reads, its check, how it shows a
 * record, and its generators.
 *
 * @module model/serializations/json
 */

import { blocks } from './blocks.js';
import { checkJson } from './check.js';
import { jsonNames, jsonView } from './view.js';

export { genGeneralConfig } from './generalConfig.js';
export { openJson } from './openJson.js';
export { genJsonSchema, genSubclassTable } from './schema.js';

export const json = {
    name: 'json', label: 'JSON', settingsTitle: 'JSON-Schema Settings', namesEntityTypes: true, blocks, check: checkJson, names: jsonNames, view: jsonView,
};
