/**
 * The shape of the `json` block a record may carry: what OMC-JSON needs that the model does not
 * say. `format.js` puts each into model.json's shape.
 *
 * @module model/serializations/json/blocks
 */

import { TERM_ID } from '../../terms.js';

const POINTER = { type: 'string', pattern: '^#/\\$defs/' };
/** A JSON name: a key, a definition's name, or one segment of a Type value. */
const NAME = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9-]*$' };

export const blocks = {
    version: {
        required: true,
        schema: {
            type: 'object',
            required: ['schemaVersion'],
            additionalProperties: false,
            properties: {
                schemaVersion: { type: 'string', format: 'uri', title: 'Schema version', description: 'The generated schema\'s $id, and the schemaVersion every document gives.' },
                referenceProperty: {
                    type: 'string',
                    pattern: TERM_ID.source,
                    title: 'Reference property',
                    description: 'The term id of the row every Entity has that a reference to an Entity holds, written {key: value}: in OMC, Identifier.',
                },
                labelSubtypes: {
                    type: 'boolean',
                    title: 'Subtypes by label',
                    description: 'Each Type value is its class\'s model name in camelCase (digitalAudio), not the segments below its root joined with dots (digital.audio). Segment overrides and short segments then do not apply.',
                },
                dottedValues: {
                    type: 'boolean',
                    title: 'Dotted values',
                    description: 'Each Controlled Vocabulary value is joined to its broader values with dots (organic.hair), not written alone (hair).',
                },
                layout: {
                    title: 'Layout',
                    description: 'Where this Version\'s schema keeps definitions that consumers follow by $ref path. Absent: every class at $defs/<Name>.',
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
            // Only a class with a Type field has a properties object; an editor offers the field once it has one.
            dependentRequired: { inPropertiesObject: ['typeField'] },
            properties: {
                name: { ...NAME, title: 'Name override', description: 'Overrides the class\'s JSON name: a Property class\'s definition name, or, for a class a Type chooses, its Type value (its segment of it, with dotted values). An Entity\'s name is its entityType and is not overridden. Listed by the JSON check.' },
                typeField: {
                    title: 'Subclasses by Type',
                    description: 'JSON chooses among this class and its Subclasses with a `<name>Type` value, their own properties in an open `<name>Properties`. A document always gives the Type, so Subclasses added later break none.',
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                        shortSegments: {
                            type: 'boolean',
                            title: 'Short segments',
                            description: 'With dotted values, each Subclass\'s segment leaves out the words of the classes above it (Digital Image under Digital Object is image); false keeps them. Absent is true.',
                        },
                    },
                },
                inPropertiesObject: {
                    title: 'In the properties object',
                    description: 'Rows of this class, which has a Type field, that JSON writes inside its `<name>Properties` with its Subclasses\' rows, rather than at the top level: keys any of its kinds may carry.',
                    type: 'array',
                    minItems: 1,
                    uniqueItems: true,
                    items: { $ref: '#/$defs/classRow' },
                },
                mergeKey: {
                    title: 'Merge key',
                    description: 'An Entity\'s values that are unique within a project, so a tool merging data from several sources can take two documents with the same values as one Entity. Each part is a value reached through the rows; several parts are one key, in order.',
                    type: 'array',
                    minItems: 1,
                    items: { $ref: '#/$defs/rowPath' },
                },
            },
        },
    },
    property: {
        schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
                name: { ...NAME, title: 'Key override', description: 'Overrides the JSON key. Listed by the JSON check.' },
                entityMap: {
                    type: 'boolean',
                    title: 'Entity map',
                    description: 'A row of it holding Entities is written as an entity map, an object keyed by entityType with an array of references under each, rather than an array of references. Every row of it must hold Entities.',
                },
            },
        },
    },
    verb: {
        schema: {
            type: 'object',
            additionalProperties: false,
            properties: { name: { type: 'string', pattern: '^[a-z][A-Za-z0-9]*$', title: 'Key override', description: 'Overrides the verb\'s key in an edges object. Listed by the JSON check.' } },
        },
    },
    datatype: {
        schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
                format: {
                    type: 'string',
                    title: 'Format',
                    description: 'The JSON Schema format the value is also checked by: date, date-time, duration, uri, email.',
                },
            },
        },
    },
    value: {
        schema: {
            type: 'object',
            additionalProperties: false,
            properties: { name: { type: 'string', minLength: 1, title: 'Value override', description: 'Overrides the value as JSON writes it. Listed by the JSON check.' } },
        },
    },
};
