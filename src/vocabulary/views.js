/**
 * The views code names by id. Each must exist in the live vocabulary; `npm run check:live` checks.
 *
 * @module vocabulary/views
 */

export const KNOWN_VIEWS = Object.freeze({
    /** Every OMC controlled vocabulary: the drift report's default. */
    controlledVocabularies: 'view:omc-controlled-vocabularies',
    /** The whole Media Creation vocabulary: the SKOS check's default. */
    mediaCreation: 'view:media-creation',
    /** The class hierarchy the edges and the model seed read. */
    entityStructure: 'view:entity-structure',
});
