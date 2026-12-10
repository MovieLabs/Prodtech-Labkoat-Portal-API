/**
 * The shape of the `docs` block a record may carry: what the model documents need that the model
 * does not say. `format.js` puts each into model.json's shape.
 *
 * @module model/serializations/docs/blocks
 */

export const blocks = {
    vocabulary: {
        schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
                narrowMark: {
                    enum: ['square', 'angle'],
                    title: 'Narrowing mark',
                    description: 'How an edge end narrowed to one of its values is written: Asset[Script] (square, the default) or Asset<Digital Moving Image> (angle).',
                },
            },
        },
    },
    edge: {
        schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
                note: {
                    type: 'string',
                    minLength: 1,
                    title: 'Note',
                    description: 'Markdown, written in the Notes cell of the edge\'s row in a relationships table.',
                },
            },
        },
    },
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
