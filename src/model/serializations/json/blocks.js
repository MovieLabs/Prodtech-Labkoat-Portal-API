/**
 * The shape of the `json` block a record may carry: what OMC-JSON needs that the model does not
 * say. `format.js` puts each into model.json's shape.
 *
 * @module model/serializations/json/blocks
 */

const POINTER = { type: 'string', pattern: '^#/\\$defs/' };
/** A JSON name: a key, a definition's name, or one segment of a Type value. */
const NAME = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9-]*$' };

export const blocks = {
    line: {
        required: true,
        schema: {
            type: 'object',
            required: ['schemaVersion'],
            additionalProperties: false,
            properties: {
                schemaVersion: { type: 'string', format: 'uri' },
                layout: {
                    description: 'Where this Line\'s schema keeps definitions that consumers follow by $ref path. Absent: every class at $defs/<Name>.',
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                        reference: POINTER,
                        rootEntity: { ...POINTER, description: 'Where the definition accepting any one Entity goes. Absent: it is written at the top level.' },
                        entityMap: { ...POINTER, description: 'Where the entity map goes: an object of arrays, one per Entity. Absent: no entity map.' },
                        edges: { ...POINTER, description: 'Where the one edges object every Entity shares goes. Absent: each Entity has its own, holding only its own edges.' },
                        classes: { type: 'object', additionalProperties: POINTER },
                        properties: { type: 'object', additionalProperties: POINTER },
                    },
                },
            },
        },
    },
    class: {
        schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
                name: { ...NAME, description: 'Overrides the class\'s JSON name: its definition\'s name, or, for a class a Type chooses, its segment of the Type value. Listed by the JSON check.' },
                typeField: {
                    description: 'JSON chooses among this class and its Subclasses with a `<name>Type` value, their own properties in an open `<name>Properties`.',
                    type: 'object',
                    required: ['required'],
                    additionalProperties: false,
                    properties: { required: { type: 'boolean' } },
                },
            },
        },
    },
    property: {
        schema: {
            type: 'object',
            additionalProperties: false,
            properties: { name: { ...NAME, description: 'Overrides the JSON key. Listed by the JSON check.' } },
        },
    },
    value: {
        schema: {
            type: 'object',
            additionalProperties: false,
            properties: { name: { type: 'string', minLength: 1, description: 'Overrides the value as JSON writes it. Listed by the JSON check.' } },
        },
    },
};
