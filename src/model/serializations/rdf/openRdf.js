/**
 * How OMC-RDF names a model. Every name is derived here from a model name, unless the record's
 * `rdf` block overrides it.
 *
 * - **Classes** and value-set classes are named in PascalCase: `Asset Structure` → `AssetStructure`.
 * - **Properties** are `has` and the name in PascalCase (`hasStartDate`, `hasBoundingBox`), except
 *   one whose name already starts with Is or Has, which is camelCase (`isDropFrame`), and one whose
 *   name ends in Of, which is `is` and the name (`isDerivationOf`).
 * - **Verbs** are their name in camelCase (`featuresIn`), the super-property of every edge direction
 *   named by them. **An edge direction** is its property's name when it is intrinsic, and otherwise
 *   its verb and the class it leads to (`featuresInCharacter`); the edge's `rdf` block may override
 *   either direction.
 * - **Values** are their own and their broader values' names in PascalCase: `OrganicHair`.
 *
 * @module model/serializations/rdf/openRdf
 */

import { camel, pascal } from '../casing.js';

/** A name that already says what a property is: `Is Drop Frame`, `Has Audio`. */
const PREDICATE = /^(is|has)(\b|[A-Z])/i;
/** A name saying what its value is the inverse of: `Derivation Of`. */
const OF = /\bOf$/;

/**
 * @param {object} model - From `openModel`
 * @returns {object}
 */
export function openRdf(model) {
    const derivedClassName = ((classId) => pascal(model.label(classId)));
    const className = ((classId) => model.cls(classId)?.rdf?.name ?? derivedClassName(classId));
    const derivedPropertyName = ((propertyId) => {
        const name = model.label(propertyId);
        if (PREDICATE.test(name)) return camel(name);
        return `${OF.test(name) ? 'is' : 'has'}${pascal(name)}`;
    });
    const propertyName = ((propertyId) => model.prop(propertyId)?.rdf?.name ?? derivedPropertyName(propertyId));
    /** A property's `rdfs:label`: its name as the predicate reads, `has start date`. */
    const propertyLabel = ((propertyId) => {
        const name = model.label(propertyId);
        if (PREDICATE.test(name)) return name;
        return `${OF.test(name) ? 'is' : 'has'} ${name.toLowerCase()}`;
    });
    const derivedVocabularyName = ((vocabularyId) => pascal(model.label(vocabularyId)));
    const vocabularyName = ((vocabularyId) => model.raw.vocabularies[vocabularyId]?.rdf?.name ?? derivedVocabularyName(vocabularyId));
    const derivedDatatypeName = ((datatypeId) => pascal(model.label(datatypeId)));
    const datatypeName = ((datatypeId) => model.datatype(datatypeId)?.rdf?.name ?? derivedDatatypeName(datatypeId));
    const valueName = ((vocabularyId, value) => model.valuePath(vocabularyId, value).map((one) => pascal(model.label(one.term))).join('') || 'Value');
    const derivedVerbName = ((verbId) => camel(model.label(verbId)));
    const verbName = ((verbId) => model.verb(verbId)?.rdf?.name ?? derivedVerbName(verbId));
    /**
     * An edge direction's name as generated: a path of one row is its property's; a longer path, its
     * last property's and its target's (`isRevisionOfAsset`); a verb, the verb's and its target's.
     */
    const derivedEndName = (({ end, target }) => {
        if (!end.path) return `${verbName(end.verb)}${className(target)}`;
        const last = propertyName(end.path[end.path.length - 1]);
        return end.path.length > 1 ? `${last}${className(target)}` : last;
    });
    /** The name an edge's own override gives a direction, from `edgeEnds`; undefined for none. */
    const endOverride = ((one) => one.edge.rdf?.[one.side]?.name);
    /** An edge direction's name, from `edgeEnds`. */
    const endName = ((one) => endOverride(one) ?? derivedEndName(one));

    return {
        className, derivedClassName, propertyName, derivedPropertyName, propertyLabel, vocabularyName, derivedVocabularyName, valueName,
        datatypeName, derivedDatatypeName, verbName, derivedVerbName, endName, derivedEndName, endOverride,
    };
}
