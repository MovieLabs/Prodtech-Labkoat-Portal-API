/**
 * How OMC-JSON writes a model: its names, and the structures JSON alone has. Every JSON name is
 * derived here from a model name, unless the record's `json` block overrides it.
 *
 * - **Keys.** A row's key is its property's model name in camelCase, Capitalised when it holds
 *   references to Entities (an intrinsic edge): `Asset Name` → `assetName`, `Asset Structure` →
 *   `AssetStructure`. A map's key is not Capitalised: its value is an object. So one property can
 *   take two keys, `includes` where a row is a map and `Includes` where it is an array.
 * - **Definitions.** A class is named in PascalCase: `Asset Structure` → `AssetStructure`. An Entity's
 *   `entityType` is that name.
 * - **Type fields.** A class whose block sets `typeField` chooses among itself and its Subclasses
 *   with `<name>Type`; its Subclasses' own properties go in an open `<name>Properties`, and so do
 *   the root's own rows its block lists in `inPropertiesObject` (`topRows`, `bagRows`). A value is
 *   the class's segment (its model name in camelCase), joined with its parents' below the root:
 *   `digital.visual.image`. The root's own value is its name in camelCase. Each segment leaves out
 *   the words of the classes above it, below the root (Digital Image under Digital Object is
 *   `image`), unless the Type field turns short segments off. A Version writing subtypes by label
 *   gives each class its model name in camelCase alone, `digitalImage`, or its name override. Only a
 *   class not abstract is a value, and a document always gives the Type.
 * - **Values.** A value is written as its model name in camelCase, or as written where the name is a
 *   single code rather than words (`ADR`, `he/him`). A Version writing dotted values joins it to its
 *   broader values with dots: `organic.hair`. Only the values its vocabulary lists are written.
 * - **Concrete classes.** JSON has no classes, so an abstract Entity is written as the Entities a
 *   document holds beneath it. A list row over one is a map, an object keyed by entityType holding
 *   an array of each (`entityMap` for the root Entity, `<name>Map` for another); anything else naming
 *   one is one of them (`rootEntity`, `root<Name>`). A row over named concrete classes is an array.
 *
 * @module model/serializations/json/openJson
 */

import {
    camel, lowerFirst, pascal, words,
} from '../casing.js';

/** A name that is one code rather than words: no spaces, and not a capitalised word or two run together. */
export const isCode = ((name) => /^\S+$/.test(name) && !/^[A-Z][a-z]+(?:[A-Z][a-z]+)*$/.test(name));

/**
 * @param {object} model - From `openModel`
 * @returns {object}
 */
export function openJson(model) {
    const { raw } = model;
    const classBlock = ((id) => model.cls(id)?.json ?? {});
    const propertyBlock = ((id) => model.prop(id)?.json ?? {});

    /** The class whose Type field chooses this one: the nearest ancestor (or itself) that has one, or null. */
    const typeRoot = ((classId) => [classId, ...model.ancestors(classId)].find((id) => classBlock(id).typeField) ?? null);
    /** A class a Type value chooses, written inside its root's definition rather than as its own. */
    const isTyped = ((classId) => Boolean(typeRoot(classId)) && typeRoot(classId) !== classId);

    /** A class's segment of its root's Type values, before any override. */
    const segment = ((classId) => {
        const root = typeRoot(classId);
        const own = words(model.label(classId));
        if (classBlock(root).typeField.shortSegments === false) return camel(model.label(classId));
        const above = model.ancestors(classId);
        const theirs = new Set(above.slice(0, above.indexOf(root)).flatMap((id) => words(model.label(id)).map((word) => word.toLowerCase())));
        const kept = own.filter((word) => !theirs.has(word.toLowerCase()));
        return camel((kept.length ? kept : own).join(' '));
    });
    /** The JSON name a class's name override replaces. */
    const derivedClassName = ((classId) => (isTyped(classId) ? segment(classId) : pascal(model.label(classId))));
    /** A class's JSON name: its definition's name, or, for a class a Type chooses, its segment. */
    const className = ((classId) => classBlock(classId).name ?? derivedClassName(classId));
    const subsets = raw.version.subsets ?? {};
    const byRank = ((a, b) => (subsets[a]?.rank ?? Infinity) - (subsets[b]?.rank ?? Infinity));
    /** The subset a class is grouped under: its lowest-ranked one, or else its nearest ancestor's; null where none has one. */
    const groupOf = ((classId) => [classId, ...model.ancestors(classId)]
        .map((id) => [...(model.cls(id)?.inSubset ?? [])].sort(byRank)[0]).find(Boolean) ?? null);
    /** Where a class's definition sits in the schema: by kind, then by its group, then by name. */
    const definitionPath = ((classId) => {
        const group = groupOf(classId);
        return `#/$defs/${model.isEntity(classId) ? 'entities' : 'propertyClasses'}/properties/${group ? `${group}/properties/` : ''}${className(classId)}`;
    });
    /**
     * Whether JSON writes a class as its concrete classes: an abstract Entity no Type field holds, so
     * no definition of its own is written.
     */
    const isExpanded = ((classId) => model.isEntity(classId) && Boolean(model.cls(classId)?.abstract) && !typeRoot(classId));
    /** Whether a row is written as a map of concrete classes: a list whose range names a class JSON expands. */
    const isMapRow = ((row) => Boolean(row.cardinality) && model.classTypes(row).some(isExpanded));
    /**
     * Whether a property's own key, the one the editor names it by, is written as a relationship's:
     * some row of it holds Entities and none is a map. Each row's key is `rowKey`.
     */
    let relationships;
    const isRelationship = ((propertyId) => {
        relationships ??= (() => {
            const rows = model.everyRow().filter(model.isIntrinsic);
            const mapped = new Set(rows.filter(isMapRow).map((row) => row.property));
            return new Set(rows.map((row) => row.property).filter((id) => !mapped.has(id)));
        })();
        return relationships.has(propertyId);
    });
    /** The key a property's key override replaces. */
    const derivedKey = ((propertyId) => (isRelationship(propertyId) ? pascal : camel)(model.label(propertyId)));
    const jsonKey = ((propertyId) => propertyBlock(propertyId).name ?? derivedKey(propertyId));
    /** The key an override on a row's property replaces: Capitalised where the row holds references to Entities. */
    const derivedRowKey = ((row) => ((model.isIntrinsic(row) && !isMapRow(row)) ? pascal : camel)(model.label(row.property)));
    /** The key a row is written under: its property's override, else `derivedRowKey`. */
    const rowKey = ((row) => propertyBlock(row.property).name ?? derivedRowKey(row));
    const rowsOf = ((propertyId) => model.everyRow().filter((row) => row.property === propertyId));
    /** Every key a property's rows are written under, in the order first met. */
    const keysOf = ((propertyId) => [...new Set(rowsOf(propertyId).map(rowKey))]);
    /** Every key a property's rows would be written under without its override. */
    const derivedKeysOf = ((propertyId) => [...new Set(rowsOf(propertyId).map(derivedRowKey))]);
    /** A verb's key in an `edges` object: its name in camelCase, `featuresIn`. */
    const derivedVerbKey = ((verbId) => camel(model.label(verbId)));
    const verbKey = ((verbId) => model.verb(verbId)?.json?.name ?? derivedVerbKey(verbId));

    /** The value of its root's Type field that chooses a class. */
    const typeValue = ((classId) => {
        const root = typeRoot(classId);
        if (!root || root === classId) return lowerFirst(className(classId));
        if (raw.version.json?.labelSubtypes) return classBlock(classId).name ?? camel(model.label(classId));
        const below = [classId, ...model.ancestors(classId)];
        return below.slice(0, below.indexOf(root)).reverse().map(className).join('.');
    });
    const typeKey = ((rootId) => `${lowerFirst(className(rootId))}Type`);
    const bagKey = ((rootId) => `${lowerFirst(className(rootId))}Properties`);
    /** Every value of a root's Type field: its own first, then its Subclasses' in order; an abstract class has none. */
    const typeValues = ((rootId) => {
        const below = model.descendants(rootId).filter((id) => !model.cls(id).abstract).map(typeValue).sort();
        return model.cls(rootId).abstract ? below : [typeValue(rootId), ...below];
    });
    const typeRoots = (() => Object.keys(raw.classes).filter((id) => classBlock(id).typeField));

    /** Whether JSON writes a row of a class inside its Type root's properties object: the root's block lists it. */
    const isBagged = ((classId, propertyId) => {
        const root = typeRoot(classId);
        return Boolean(root) && (classBlock(root).inPropertiesObject ?? []).includes(propertyId);
    });
    /** The rows JSON writes at a class's top level: every row, but those its Type root writes in its properties object. */
    const topRows = ((classId) => model.allRows(classId).filter((row) => !isBagged(classId, row.property)));
    /** What a Type root's properties object holds: its own rows it writes there, then the rows only some of its Subclasses have. */
    const bagRows = ((rootId) => [
        ...model.ownRows(rootId).filter((row) => isBagged(rootId, row.property)),
        ...model.subclassOnlyRows(rootId),
    ]);

    const valueSegment = ((value) => (isCode(model.label(value.term)) ? model.label(value.term) : camel(model.label(value.term))));
    /**
     * A value as JSON writes it: its own segment, or with dotted values its broader value's name, a
     * dot, and its own segment. A name override a value already carries replaces what is made up to it.
     */
    const valueName = ((vocabularyId, value) => {
        // A broader chain that loops (which the model check reports) is named from where it loops.
        const path = raw.version.json?.dottedValues ? model.valuePath(vocabularyId, value) : [value];
        let name = '';
        path.forEach((one) => {
            const made = name ? `${name}.${valueSegment(one)}` : valueSegment(one);
            name = one.json?.name ?? made;
        });
        return name;
    });

    /** Classes a JSON document holds as objects of their own: Entities no Type chooses, and not abstract unless a Type root, whose definition holds its Subclasses. */
    const jsonEntities = (() => Object.keys(raw.classes).filter((id) => model.isEntity(id) && (!model.cls(id).abstract || typeRoot(id) === id) && !isTyped(id)));
    const jsonPropertyClasses = (() => Object.keys(raw.classes).filter((id) => model.kindOf(id) === 'propertyClass' && !isTyped(id)));
    /** The class JSON writes an Entity as: itself, or the nearest class above it that a document holds. */
    const jsonEntityOf = ((classId) => [classId, ...model.ancestors(classId)].find((id) => jsonEntities().includes(id)) ?? null);

    /**
     * The property ids a path of JSON keys names from a class, or null where a key is not there.
     * The open object a Type root keeps its Subclasses' properties in is not a step.
     *
     * @param {string} from - Class id
     * @param {string[]} keys - As JSON writes them: `['versionInfo', 'Revision']`
     * @returns {string[]|null}
     */
    const resolvePath = ((from, keys) => {
        let at = [from];
        const ids = [];
        for (const key of keys) {
            const bag = at.find((id) => typeRoot(id) === id && bagKey(id) === key);
            if (bag) {
                at = model.descendants(bag);
            } else {
                const row = model.withSubclasses(at).flatMap(model.allRows)
                    .find((one) => rowKey(one) === key && !at.some((id) => typeRoot(id) === id && isBagged(id, one.property)));
                if (!row) return null;
                ids.push(row.property);
                at = model.heldAt(at, row.property);
            }
        }
        return ids;
    });

    /**
     * The JSON keys a path of property ids takes from a class, with a Type root's properties object
     * where a step is written there: the inverse of `resolvePath`.
     *
     * @param {string} from - Class id
     * @param {string[]} path - Property ids
     * @param {string} [writing] - The class a document writes, where `from` is the Type root it is
     *   written in: its row gives the first key
     * @returns {string[]}
     */
    const keysAlong = ((from, path, writing = from) => {
        let at = [from];
        return path.flatMap((propertyId, step) => {
            const direct = at.flatMap(topRows).some((row) => row.property === propertyId);
            const root = at.find((id) => typeRoot(id) === id);
            const own = step === 0 ? model.allRows(writing) : at.flatMap(model.allRows);
            const key = rowKey(own.find((row) => row.property === propertyId) ?? model.rowsAt(at, propertyId)[0]);
            at = model.heldAt(at, propertyId);
            return !direct && root ? [bagKey(root), key] : [key];
        });
    });

    /** The concrete classes of some Entities: each Entity a document holds at or beneath them, in `jsonEntities` order. */
    const concreteClasses = ((classIds) => {
        const reached = new Set(model.withSubclasses(classIds.filter(model.isEntity)).map(jsonEntityOf));
        return jsonEntities().filter((id) => reached.has(id));
    });
    const isRootEntity = ((classId) => classId === raw.version.entity);
    /** The definition a map of a class's concrete classes is written as: `entityMap` for the root Entity, else `<name>Map`. */
    const mapName = ((classId) => (isRootEntity(classId) ? 'entityMap' : `${camel(model.label(classId))}Map`));
    /** The definition "one of a class's concrete classes" is written as: `rootEntity` for the root Entity, else `root<Name>`. */
    const oneOfName = ((classId) => (isRootEntity(classId) ? 'rootEntity' : `root${pascal(model.label(classId))}`));

    /** Whether a path from a class ends on a row written as a map of concrete classes. */
    const endsOnMap = ((from, path) => model.lastRows(from, path).some(isMapRow));
    /**
     * The JSON keys a document stores one target of a path at: `keysAlong`, then, where the path ends
     * on a map row, the key of the entityType the target is written as.
     *
     * @param {string} from - Class id
     * @param {string[]} path - Property ids
     * @param {string} entityType - The target's entityType, as `className` names it
     * @param {string} [at] - The class whose rows decide whether the path ends on a map; `from` unless
     *   `from` is the Type root a Subclass is written in
     * @returns {string[]}
     */
    const storedKeys = ((from, path, entityType, at = from) => [...keysAlong(from, path, at), ...(endsOnMap(at, path) ? [entityType] : [])]);

    /**
     * The subclass table as JSON reads it: for each class a Type chooses, the value choosing it and
     * the keys allowed on it, inherited ones included.
     */
    const subclassTable = (() => typeRoots().map((rootId) => ({
        class: rootId,
        typeKey: typeKey(rootId),
        propertiesKey: bagKey(rootId),
        values: [rootId, ...model.descendants(rootId)].filter((id) => !model.cls(id).abstract).map((id) => ({
            value: typeValue(id),
            class: id,
            generic: model.isGeneric(id),
            keys: model.allRows(id).map((row) => ({
                key: rowKey(row),
                required: row.required,
                // A map is one object, whatever the row's cardinality.
                cardinality: isMapRow(row) ? null : row.cardinality ?? null,
                inherited: row.inherited,
                inPropertiesObject: isBagged(rootId, row.property) || !model.allRows(rootId).some((one) => one.property === row.property),
            })),
        })),
    })));

    return {
        typeRoot, isTyped, className, derivedClassName, groupOf, definitionPath, jsonKey, rowKey, keysOf, derivedKeysOf, derivedKey, verbKey, derivedVerbKey, typeValue, typeKey, bagKey, typeValues, typeRoots, valueName,
        isBagged, topRows, bagRows, jsonEntities, jsonPropertyClasses, jsonEntityOf, resolvePath, keysAlong, subclassTable,
        isExpanded, isMapRow, concreteClasses, mapName, oneOfName, endsOnMap, storedKeys,
    };
}
