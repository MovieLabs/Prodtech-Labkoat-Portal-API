/**
 * A Line's model.json, wrapped in the questions every generator asks of it: names, inherited
 * properties, Mixins, and which value selects which Subclass.
 *
 * Keys follow LinkML's where the meaning is the same: is_a, mixins, abstract, alias, class_uri /
 * slot_uri, minimum_value / maximum_value. `format.schema.json` is the file's shape.
 *
 * @module model/openModel
 */

// A term with no omcToken has no name; '?' keeps a broken model checkable, and the check reports it.
export const upperFirst = ((s) => (s ? s[0].toUpperCase() + s.slice(1) : '?'));
export const lowerFirst = ((s) => (s ? s[0].toLowerCase() + s.slice(1) : '?'));

export const DATATYPES = ['string', 'integer', 'number', 'boolean', 'date', 'dateTime', 'uri', 'any'];

/** The local name of an `omc:` CURIE override. */
const localName = ((curie) => curie.replace(/^omc:/, ''));

/**
 * Wrap a parsed model.json in the questions the generators ask of it.
 *
 * @param {object} raw - A model.json, already parsed
 * @returns {object}
 */
export function openModel(raw) {
    const term = ((id) => raw.terms[id]);
    const cls = ((id) => raw.classes[id]);
    const prop = ((id) => raw.properties[id]);
    const label = ((id) => term(id)?.label ?? id);
    const token = ((id) => term(id)?.omcToken);

    const classIdOf = ((type) => (type.startsWith('class:') ? type.slice('class:'.length) : null));
    const classTypes = ((propertyId) => (prop(propertyId)?.types ?? []).map(classIdOf).filter(Boolean));
    const isEntity = ((classId) => cls(classId)?.kind === 'entity');
    /** A property whose value is an Entity: stored as an edge. */
    const isIntrinsic = ((propertyId) => classTypes(propertyId).some(isEntity));

    // Names. A token is cased by its use: Capitalised for a class or an intrinsic edge, camelCase
    // for a value. `alias` overrides the JSON name, `class_uri` / `slot_uri` the RDF one.
    const className = ((classId) => (cls(classId)?.class_uri ? localName(cls(classId).class_uri) : upperFirst(token(classId))));
    const jsonKey = ((propertyId) => prop(propertyId).alias
        ?? (isIntrinsic(propertyId) ? upperFirst(token(propertyId)) : lowerFirst(token(propertyId))));
    const rdfPropertyName = ((propertyId) => {
        const p = prop(propertyId);
        if (p.slot_uri) return localName(p.slot_uri);
        const object = classTypes(propertyId).length > 0 || Boolean(p.vocabulary);
        return object ? `has${upperFirst(token(propertyId))}` : lowerFirst(token(propertyId));
    });

    // Both stop at a cycle or a missing class, which the model check reports, so a broken model can
    // still be checked.
    const ancestors = ((classId) => {
        const out = [];
        for (let at = cls(classId)?.is_a; at && cls(at) && !out.includes(at); at = cls(at).is_a) out.push(at);
        return out;
    });
    const subclasses = ((classId) => Object.keys(raw.classes).filter((id) => cls(id).is_a === classId && id !== classId));
    const descendants = ((classId, seen = new Set([classId])) => subclasses(classId).filter((id) => !seen.has(id))
        .flatMap((id) => {
            seen.add(id);
            return [id, ...descendants(id, seen)];
        }));

    /** A class's own rows, after those of the Mixins it takes in, each marked with where it came from. */
    const ownRows = ((classId) => (cls(classId)
        ? [
            ...cls(classId).mixins.flatMap((mixinId) => (cls(mixinId)?.properties ?? []).map((row) => ({ ...row, from: classId, mixin: mixinId }))),
            ...cls(classId).properties.map((row) => ({ ...row, from: classId, mixin: null })),
        ]
        : []));
    /** Every row a class has: inherited first, from the root down, then its own. */
    const allRows = ((classId) => [...new Set([...ancestors(classId).reverse(), classId])].flatMap(ownRows)
        .map((row) => ({ ...row, inherited: row.from !== classId })));

    /** The vocabulary of a property whose values select Subclasses, or null. */
    const selectorVocabulary = ((propertyId) => {
        const vocabularyId = prop(propertyId)?.vocabulary;
        const vocabulary = vocabularyId && raw.vocabularies[vocabularyId];
        return vocabulary?.values.some((value) => value.selects) ? vocabularyId : null;
    });
    /** The class's own property that selects among its Subclasses, or null. */
    const selectorOf = ((classId) => (cls(classId)?.properties ?? []).map((row) => row.property).find(selectorVocabulary) ?? null);
    /** The class whose selector picked this one: the nearest ancestor (or itself) with a selector. */
    const selectionRoot = ((classId) => [classId, ...ancestors(classId)].find((id) => selectorOf(id)) ?? null);
    const selectingValue = ((classId) => {
        const root = selectionRoot(classId);
        if (!root) return null;
        return raw.vocabularies[selectorVocabulary(selectorOf(root))].values.find((value) => value.selects === classId) ?? null;
    });
    /** A class a value can select that has Subclasses of its own: valid, with advice to narrow it. */
    const isGeneric = ((classId) => Boolean(selectionRoot(classId)) && !cls(classId).abstract && subclasses(classId).length > 0);

    /**
     * The subclass table: for each class a selector can pick, the value that picks it and every
     * property allowed on it, inherited ones included. omc-util and the SHACL generator read this.
     */
    const subclassTable = (() => Object.keys(raw.classes).filter((id) => selectionRoot(id)).map((id) => ({
        class: id,
        root: selectionRoot(id),
        value: selectingValue(id)?.notation ?? null,
        generic: isGeneric(id),
        rows: allRows(id),
    })));

    /** Classes a JSON document holds as objects of their own: Entities that no value selects. */
    const jsonEntities = (() => Object.keys(raw.classes).filter((id) => isEntity(id) && !cls(id).abstract
        && !(selectionRoot(id) && selectionRoot(id) !== id)));
    const jsonUtilities = (() => Object.keys(raw.classes).filter((id) => cls(id).kind === 'utility'
        && !(selectionRoot(id) && selectionRoot(id) !== id)));
    /** The properties only some of a selection root's Subclasses have, in class order. */
    const subclassOnlyRows = ((rootId) => {
        const seen = new Map();
        descendants(rootId).forEach((id) => cls(id).properties.forEach((row) => {
            if (!seen.has(row.property)) seen.set(row.property, { ...row, from: id, classes: [] });
            seen.get(row.property).classes.push(id);
        }));
        return [...seen.values()];
    });
    /** The classes whose rows a step from these classes can use: the classes, and every Subclass of each. */
    const withSubclasses = ((ids) => [...new Set(ids.flatMap((id) => [id, ...descendants(id)]))]);

    /**
     * The property ids a path of JSON keys names from a class, or null where a key is not there.
     * The open object a selection root keeps its Subclasses' properties in is not a step.
     *
     * @param {string} from - Class id
     * @param {string[]} keys - As JSON writes them: `['versionInfo', 'Revision']`
     * @returns {string[]|null}
     */
    const resolvePath = ((from, keys) => {
        let at = [from];
        const ids = [];
        for (const key of keys) {
            const bag = at.find((id) => selectionRoot(id) === id && `${lowerFirst(className(id))}Properties` === key);
            if (bag) {
                at = descendants(bag);
            } else {
                const row = withSubclasses(at).flatMap(allRows).find((one) => jsonKey(one.property) === key);
                if (!row) return null;
                ids.push(row.property);
                at = classTypes(row.property);
            }
        }
        return ids;
    });

    /** Whether a path of property ids leads from a class, row by row, to a property reaching the target. */
    const pathReaches = ((from, path, target) => {
        let at = [from];
        for (const propertyId of path) {
            if (!withSubclasses(at).flatMap(allRows).some((row) => row.property === propertyId)) return false;
            at = classTypes(propertyId);
        }
        return withSubclasses(at).includes(target) || ancestors(target).some((id) => at.includes(id));
    });

    /** The class JSON writes an Entity as: itself, or the nearest class above it that a document holds. */
    const jsonEntityOf = ((classId) => [classId, ...ancestors(classId)].find((id) => jsonEntities().includes(id)) ?? null);

    /** Each end of each edge, with the Entity holding it and the one it reaches. */
    const edgeEnds = (() => raw.edges.flatMap((edge) => [
        { edge, end: edge.forward, holder: edge.domain, target: edge.range },
        ...(edge.reverse ? [{ edge, end: edge.reverse, holder: edge.range, target: edge.domain }] : []),
    ]));

    /** Classes that take in a Mixin, directly. */
    const includers = ((mixinId) => Object.keys(raw.classes).filter((id) => cls(id).mixins.includes(mixinId)));
    /** The classes a property's rows sit on, with a Mixin's row given to every class taking it in. */
    const domains = ((propertyId) => [...new Set(Object.keys(raw.classes)
        .filter((id) => cls(id).properties.some((row) => row.property === propertyId))
        .flatMap((id) => (cls(id).kind === 'mixin' ? includers(id) : [id])))]);

    return {
        raw, term, cls, prop, label, token, classIdOf, classTypes, isEntity, isIntrinsic,
        className, jsonKey, rdfPropertyName, ancestors, subclasses, descendants, ownRows, allRows,
        selectorVocabulary, selectorOf, selectionRoot, selectingValue, isGeneric, subclassTable,
        jsonEntities, jsonUtilities, subclassOnlyRows, includers, domains, edgeEnds, resolvePath, pathReaches, jsonEntityOf,
    };
}
