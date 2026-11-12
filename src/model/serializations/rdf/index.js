/**
 * OMC-RDF as a serialization of the model: the `rdf` block it reads, its check, and its generators.
 *
 * @module model/serializations/rdf
 */

import { blocks } from './blocks.js';
import { checkRdf } from './check.js';

export { openRdf } from './openRdf.js';
export { genOntology, genShapes } from './ontology.js';
export { jsonToRdf } from './fromJson.js';

export const rdf = { name: 'rdf', label: 'RDF', blocks, check: checkRdf };
