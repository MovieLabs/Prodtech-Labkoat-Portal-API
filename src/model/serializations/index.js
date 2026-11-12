/**
 * Every serialization of the model. Each names itself, says what its block on each kind of record
 * holds, and checks what it needs of the model. Adding one here adds its blocks to model.json's
 * shape and its check to the model check; the model's own part of the format is unchanged.
 *
 * @module model/serializations
 */

import { json } from './json/index.js';
import { rdf } from './rdf/index.js';

export const SERIALIZATIONS = [json, rdf];
