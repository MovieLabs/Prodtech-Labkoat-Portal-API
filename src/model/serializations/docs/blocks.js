/**
 * The shape of the `docs` block a record may carry: what the model documents need that the model
 * does not say. `format.js` puts each into model.json's shape.
 *
 * @module model/serializations/docs/blocks
 */

export const blocks = {
    subset: {
        schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
                path: {
                    type: 'string',
                    pattern: '^[^/].*\\.md$',
                    title: 'Document',
                    description: 'The document this subset is, from the docs project\'s root; its subsets are the document\'s sections. Absent for a subset that is only a grouping.',
                },
            },
        },
    },
};
