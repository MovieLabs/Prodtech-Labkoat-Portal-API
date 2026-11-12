/**
 * The shape of the `rdf` block a record may carry: what OMC-RDF needs that the model does not say.
 * `format.js` puts each into model.json's shape.
 *
 * @module model/serializations/rdf/blocks
 */

const URI = { type: 'string', format: 'uri' };
/** A local name in the `omc:` namespace. */
const NAME = { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9]*$' };
const named = ((what) => ({
    schema: {
        type: 'object',
        additionalProperties: false,
        properties: { name: { ...NAME, description: `Overrides the RDF ${what} name. Listed by the RDF check.` } },
    },
}));

export const blocks = {
    line: {
        required: true,
        schema: {
            type: 'object',
            required: ['namespace', 'vocabularyBase', 'ontology', 'versionIRI', 'versionInfo'],
            additionalProperties: false,
            properties: {
                namespace: URI,
                vocabularyBase: URI,
                ontology: URI,
                versionIRI: URI,
                versionInfo: { type: 'string' },
            },
        },
    },
    class: named('class'),
    property: named('property'),
    vocabulary: named('value-set class'),
};
