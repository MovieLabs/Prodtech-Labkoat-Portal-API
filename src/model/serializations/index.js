/**
 * Every serialization of the model. Each names itself, says what its block on each kind of record
 * holds, checks what it needs of the model, and shows a record as it writes it (`view`, `names`).
 * Adding one here adds its blocks to model.json's shape, its check to the model check, and a tab to
 * the editor; the model's own part of the format is unchanged.
 *
 * @module model/serializations
 */

import { docs } from './docs/index.js';
import { json } from './json/index.js';
import { rdf } from './rdf/index.js';

export const SERIALIZATIONS = [json, rdf, docs];

/** A serialization by name, or undefined. */
export const serializationNamed = ((name) => SERIALIZATIONS.find((one) => one.name === name));
