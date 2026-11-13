/**
 * How OMC-RDF names a model. Every name is derived here from a model name, unless the record's
 * `rdf` block overrides it.
 *
 * - **Classes** and value-set classes are named in PascalCase: `Asset Structure` → `AssetStructure`.
 * - **Properties** are `has` and the name in PascalCase (`hasStartDate`, `hasBoundingBox`), except
 *   one whose name already starts with Is or Has, which is camelCase (`isDropFrame`). An edge end
 *   in the edges object is named by the edge record itself (`rdfName`), not here.
 * - **Values** are their own and their broader values' names in PascalCase: `OrganicHair`.
 *
 * @module model/serializations/rdf/openRdf
 */

import { camel, pascal } from '../casing.js';

/** A name that already says what a property is: `Is Drop Frame`, `Has Audio`. */
const PREDICATE = /^(is|has)(\b|[A-Z])/i;

/**
 * @param {object} model - From `openModel`
 * @returns {object}
 */
export function openRdf(model) {
    const derivedClassName = ((classId) => pascal(model.label(classId)));
    const className = ((classId) => model.cls(classId)?.rdf?.name ?? derivedClassName(classId));
    const derivedPropertyName = ((propertyId) => (PREDICATE.test(model.label(propertyId))
        ? camel(model.label(propertyId))
        : `has${pascal(model.label(propertyId))}`));
    const propertyName = ((propertyId) => model.prop(propertyId)?.rdf?.name ?? derivedPropertyName(propertyId));
    /** A property's `rdfs:label`: its name as the predicate reads, `has start date`. */
    const propertyLabel = ((propertyId) => (PREDICATE.test(model.label(propertyId))
        ? model.label(propertyId)
        : `has ${model.label(propertyId).toLowerCase()}`));
    const derivedVocabularyName = ((vocabularyId) => pascal(model.label(vocabularyId)));
    const vocabularyName = ((vocabularyId) => model.raw.vocabularies[vocabularyId]?.rdf?.name ?? derivedVocabularyName(vocabularyId));
    const derivedDatatypeName = ((datatypeId) => pascal(model.label(datatypeId)));
    const datatypeName = ((datatypeId) => model.datatype(datatypeId)?.rdf?.name ?? derivedDatatypeName(datatypeId));
    const valueName = ((vocabularyId, value) => model.valuePath(vocabularyId, value).map((one) => pascal(model.label(one.term))).join('') || 'Value');

    return {
        className, derivedClassName, propertyName, derivedPropertyName, propertyLabel, vocabularyName, derivedVocabularyName, valueName,
        datatypeName, derivedDatatypeName,
    };
}
