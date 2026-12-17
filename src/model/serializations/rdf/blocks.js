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
        properties: { name: { ...NAME, title: 'Name override', description: `Overrides the RDF ${what} name. Listed by the RDF check.` } },
    },
}));

const direction = {
    type: 'object',
    additionalProperties: false,
    properties: { name: { ...NAME, title: 'Name', description: 'The RDF name the direction takes in place of its generated one. Listed by the RDF check.' } },
};

export const blocks = {
    verb: named('verb'),
    edge: {
        schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
                forward: { ...direction, title: 'Override the forward direction', description: 'Overrides the forward direction\'s generated name ({verb}{Range}).' },
                reverse: { ...direction, title: 'Override the reverse direction', description: 'Overrides the reverse direction\'s generated name ({verb}{Range}).' },
            },
        },
    },
    version: {
        required: true,
        schema: {
            type: 'object',
            required: ['namespace', 'vocabularyBase', 'ontology', 'versionIRI', 'versionInfo'],
            additionalProperties: false,
            properties: {
                namespace: { ...URI, title: 'Namespace', description: 'Where classes and properties are named: the omc: prefix.' },
                vocabularyBase: { ...URI, title: 'Vocabulary base', description: 'Where each Controlled Vocabulary\'s values are named.' },
                ontology: { ...URI, title: 'Ontology', description: 'The ontology\'s own IRI.' },
                versionIRI: { ...URI, title: 'Version IRI' },
                versionInfo: { type: 'string', title: 'Version' },
            },
        },
    },
    class: named('class'),
    property: named('property'),
    vocabulary: named('value-set class'),
    datatype: named('datatype'),
};
