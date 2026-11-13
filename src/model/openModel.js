/**
 * A Line's model.json, wrapped in the questions asked of the model itself: its classes and their
 * hierarchy, inherited properties, Mixins, and edges. Nothing here names anything for JSON or RDF:
 * each serialization derives its names in its own module (`serializations/`), and reads only its
 * own block on a record.
 *
 * Keys follow LinkML's where the meaning is the same: is_a, mixins, abstract, minimum_value /
 * maximum_value. `format.js` assembles the file's shape.
 *
 * @module model/openModel
 */

/** The base datatypes a named datatype may narrow. */
export const NARROWABLE = ['string', 'integer', 'number', 'boolean'];
/** The base datatypes a property may hold: those a named datatype narrows, and any. */
export const BASE_DATATYPES = [...NARROWABLE, 'any'];

/** A property type naming a class, as model.json writes it. */
export const classType = ((classId) => `class:${classId}`);
/** A property type naming a named datatype, as model.json writes it. */
export const datatypeType = ((datatypeId) => `datatype:${datatypeId}`);
/** The class a property type names, or null. */
export const classIdOf = ((type) => (type.startsWith('class:') ? type.slice('class:'.length) : null));
/** The named datatype a property type names, or null. */
export const datatypeIdOf = ((type) => (type.startsWith('datatype:') ? type.slice('datatype:'.length) : null));

/** A function of one id, its answers kept: for questions whose answer a model does not change. */
const keptPerId = ((answer) => {
    const kept = new Map();
    return ((id) => {
        if (!kept.has(id)) kept.set(id, answer(id));
        return kept.get(id);
    });
});

/**
 * Wrap a parsed model.json in the questions asked of the model.
 *
 * The class hierarchy is read once, so a model is opened on a model.json whose classes no longer
 * change; the hierarchy's answers are shared arrays, and callers copy before changing one.
 *
 * @param {object} raw - A model.json, already parsed
 * @returns {object}
 */
export function openModel(raw) {
    const term = ((id) => raw.terms[id]);
    const cls = ((id) => raw.classes[id]);
    const prop = ((id) => raw.properties[id]);
    /** A thing's model name: its term's preferred label. */
    const label = ((id) => term(id)?.label ?? id);

    const classTypes = ((propertyId) => (prop(propertyId)?.types ?? []).map(classIdOf).filter(Boolean));
    const datatype = ((id) => raw.datatypes?.[id]);
    /** The base datatype a property type is, named or not; null for a class. */
    const baseOf = ((type) => {
        if (classIdOf(type)) return null;
        const named = datatypeIdOf(type);
        return named ? (datatype(named)?.base ?? null) : type;
    });
    /** The datatypes a property holds, base and named, with each one's base. */
    const valueTypes = ((propertyId) => (prop(propertyId)?.types ?? []).filter((type) => !classIdOf(type))
        .map((type) => ({ type, base: baseOf(type), datatype: datatypeIdOf(type) })));

    /** Each class's direct Subclasses, in model order. */
    const childrenOf = new Map();
    Object.entries(raw.classes).forEach(([id, c]) => {
        if (c.is_a && c.is_a !== id) childrenOf.set(c.is_a, [...(childrenOf.get(c.is_a) ?? []), id]);
    });

    // Both stop at a cycle or a missing class, which the model check reports, so a broken model can
    // still be checked.
    const ancestors = keptPerId((classId) => {
        const out = [];
        for (let at = cls(classId)?.is_a; at && cls(at) && !out.includes(at); at = cls(at).is_a) out.push(at);
        return out;
    });

    /**
     * What a class is, from where it sits: an Entity when it is the Line's root Entity or beneath it,
     * a Mixin when it says it is one, and otherwise a Utility class (a structured value).
     *
     * @param {string} classId
     * @returns {'entity'|'mixin'|'utility'|null} Null for an id that is not a class
     */
    const kindOf = ((classId) => {
        if (!cls(classId)) return null;
        if (cls(classId).mixin) return 'mixin';
        const root = raw.line.entity;
        return classId === root || ancestors(classId).includes(root) ? 'entity' : 'utility';
    });
    const isEntity = ((classId) => kindOf(classId) === 'entity');
    /** A property whose value is an Entity: stored as an edge. */
    const isIntrinsic = ((propertyId) => classTypes(propertyId).some(isEntity));
    /** Whether a row holds a list of values rather than one. */
    const isList = ((row) => Boolean(row.cardinality));
    const subclasses = ((classId) => childrenOf.get(classId) ?? []);
    /** Every class beneath one, depth first; a cycle is walked once. */
    const descendants = keptPerId((classId) => {
        const seen = new Set([classId]);
        const walk = ((id) => subclasses(id).filter((one) => !seen.has(one)).flatMap((one) => {
            seen.add(one);
            return [one, ...walk(one)];
        }));
        return walk(classId);
    });

    /**
     * The top of the concrete hierarchy a class sits in: its furthest ancestor (or itself) reached
     * without passing an abstract class. Asset Structure for Digital Image; Asset for Asset.
     */
    const hierarchyRoot = ((classId) => [classId, ...ancestors(classId)]
        .find((id, at, chain) => !chain[at + 1] || cls(chain[at + 1]).abstract) ?? classId);
    /** Whether a class sits in a concrete hierarchy of more than one class. */
    const inHierarchy = ((classId) => !cls(hierarchyRoot(classId))?.abstract && descendants(hierarchyRoot(classId)).length > 0);
    /** A class that can be used as it is but has Subclasses: valid, with advice to narrow it. */
    const isGeneric = ((classId) => !cls(classId)?.abstract && subclasses(classId).length > 0);

    /** A class's own rows, after those of the Mixins it takes in, each marked with where it came from. */
    const ownRows = ((classId) => (cls(classId)
        ? [
            ...cls(classId).mixins.flatMap((mixinId) => (cls(mixinId)?.properties ?? []).map((row) => ({ ...row, from: classId, mixin: mixinId }))),
            ...cls(classId).properties.map((row) => ({ ...row, from: classId, mixin: null })),
        ]
        : []));
    /** Every row a class has: inherited first, from the root down, then its own. */
    const allRows = ((classId) => [...new Set([...ancestors(classId)].reverse().concat(classId))].flatMap(ownRows)
        .map((row) => ({ ...row, inherited: row.from !== classId })));

    /** The rows only some of a class's Subclasses have, in class order. */
    const subclassOnlyRows = ((rootId) => {
        const seen = new Map();
        descendants(rootId).forEach((id) => cls(id).properties.forEach((row) => {
            if (!seen.has(row.property)) seen.set(row.property, { ...row, from: id, classes: [] });
            seen.get(row.property).classes.push(id);
        }));
        return [...seen.values()];
    });

    /**
     * The subclass table: every class in a concrete hierarchy of more than one class, with its root
     * and every property allowed on it, inherited ones included. The SHACL generator and the
     * validator read it; a serialization adds how it names each class.
     */
    const subclassTable = (() => Object.keys(raw.classes).filter(inHierarchy).map((id) => ({
        class: id,
        root: hierarchyRoot(id),
        generic: isGeneric(id),
        rows: allRows(id),
    })));

    /** The classes whose rows a step from these classes can use: the classes, and every Subclass of each. */
    const withSubclasses = ((ids) => [...new Set(ids.flatMap((id) => [id, ...descendants(id)]))]);

    /**
     * Where a path of property ids stops being rows from a class: each step a row of the classes the
     * one before holds (or of a Subclass of one), the first a row of the class itself.
     *
     * @param {string} from - Class id
     * @param {string[]} path - Property ids
     * @returns {number} The first step that is not a row where it is taken, or -1 when every step is
     */
    const missedStep = ((from, path) => {
        let at = [from];
        for (const [step, propertyId] of path.entries()) {
            if (!withSubclasses(at).flatMap(allRows).some((row) => row.property === propertyId)) return step;
            at = classTypes(propertyId);
        }
        return -1;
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

    /** Each end of each edge, with the Entity holding it and the one it reaches. */
    const edgeEnds = (() => raw.edges.flatMap((edge) => [
        { edge, end: edge.forward, holder: edge.domain, target: edge.range },
        ...(edge.reverse ? [{ edge, end: edge.reverse, holder: edge.range, target: edge.domain }] : []),
    ]));

    /** Classes that take in a Mixin, directly. */
    const includers = ((mixinId) => Object.keys(raw.classes).filter((id) => cls(id).mixins.includes(mixinId)));
    /** The classes whose own rows hold a property. */
    const holders = ((propertyId) => Object.keys(raw.classes).filter((id) => cls(id).properties.some((row) => row.property === propertyId)));
    /** The classes a property's rows sit on, with a Mixin's row given to every class taking it in. */
    const domains = ((propertyId) => [...new Set(holders(propertyId).flatMap((id) => (kindOf(id) === 'mixin' ? includers(id) : [id])))]);
    /** The properties a named datatype is a type of. */
    const propertiesOfDatatype = ((datatypeId) => Object.keys(raw.properties).filter((id) => prop(id).types.includes(datatypeType(datatypeId))));
    /** The properties whose values come from a vocabulary. */
    const propertiesUsing = ((vocabularyId) => Object.keys(raw.properties).filter((id) => prop(id).vocabulary === vocabularyId));

    /** A value and the values broader than it, from the top of its vocabulary down to it. */
    const valuePath = ((vocabularyId, value) => {
        const values = raw.vocabularies[vocabularyId]?.values ?? [];
        const path = [value];
        for (let at = value; at.broader;) {
            const next = values.find((one) => one.term === at.broader);
            if (!next || path.includes(next)) break;
            path.unshift(next);
            at = next;
        }
        return path;
    });

    return {
        raw, term, cls, prop, label, classIdOf, classTypes, datatypeIdOf, datatype, valueTypes, kindOf, isEntity, isIntrinsic, isList,
        ancestors, subclasses, descendants, hierarchyRoot, inHierarchy, isGeneric, ownRows, allRows,
        subclassOnlyRows, subclassTable, withSubclasses, missedStep, pathReaches, edgeEnds, includers, holders, domains, valuePath,
        propertiesOfDatatype, propertiesUsing,
    };
}
