/**
 * A Version's model.json, wrapped in the questions asked of the model itself: its classes and their
 * hierarchy, inherited properties, and edges. Nothing here names anything for JSON or RDF: each
 * serialization derives its names in its own module (`serializations/`), and reads only its own
 * block on a record.
 *
 * Keys follow LinkML's where the meaning is the same: is_a, abstract, minimum_value /
 * maximum_value. `format.js` assembles the file's shape.
 *
 * @module model/openModel
 */

import { listedOf, pathTo } from './vocabularyRules.js';

/** The base datatypes a named datatype may narrow. */
const NARROWABLE = ['string', 'integer', 'number', 'boolean'];
/** The base datatypes a property may hold: those a named datatype narrows, and any. @public */
export const BASE_DATATYPES = [...NARROWABLE, 'any'];

/** A property type naming a named datatype, as model.json writes it. */
const datatypeType = ((datatypeId) => `datatype:${datatypeId}`);
/** The class a property type names, or null. */
export const classIdOf = ((type) => (type.startsWith('class:') ? type.slice('class:'.length) : null));
/** The named datatype a property type names, or null. */
export const datatypeIdOf = ((type) => (type.startsWith('datatype:') ? type.slice('datatype:'.length) : null));

/** The classes a change leaves holding `term` on more than one row, inherited rows counted, that held it once before. */
export const doubledBy = ((before, after, term) => Object.keys(after.raw.classes)
    .filter((id) => after.heldTwice(id).includes(term) && !before.heldTwice(id).includes(term)));

/** A function of one id, its answers kept: for questions whose answer a model does not change. */
const keptPerId = ((answer) => {
    const kept = new Map();
    return ((id) => {
        if (!kept.has(id)) kept.set(id, answer(id));
        return kept.get(id);
    });
});

/** Orders names as a reader does, in English whatever the host, so a Build is the same everywhere. */
const byName = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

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
    /** A path of rows in words, its steps parted by a middle dot: `Participant · Participant Function · Role`. */
    const pathLabel = ((path) => path.map(label).join(' · '));

    /** The classes a row holds. A row says what it holds; its term only names it (ADR-0010). */
    const classTypes = ((row) => (row?.types ?? []).map(classIdOf).filter(Boolean));
    const datatype = ((id) => raw.datatypes?.[id]);
    /** The base datatype a property type is, named or not; null for a class. */
    const baseOf = ((type) => {
        if (classIdOf(type)) return null;
        const named = datatypeIdOf(type);
        return named ? (datatype(named)?.base ?? null) : type;
    });
    /** The datatypes a row holds, base and named, with each one's base. */
    const valueTypes = ((row) => (row?.types ?? []).filter((type) => !classIdOf(type))
        .map((type) => ({ type, base: baseOf(type), datatype: datatypeIdOf(type) })));

    /** Each class's direct Subclasses, by `rank`, those with none last, then by name. */
    const childrenOf = new Map();
    Object.entries(raw.classes).forEach(([id, c]) => {
        if (c.is_a && c.is_a !== id) childrenOf.set(c.is_a, [...(childrenOf.get(c.is_a) ?? []), id]);
    });
    const rankOf = ((id) => raw.classes[id].rank ?? Infinity);
    childrenOf.forEach((ids) => ids.sort((a, b) => rankOf(a) - rankOf(b) || byName.compare(label(a), label(b))));

    // Both stop at a cycle or a missing class, which the model check reports, so a broken model can
    // still be checked.
    const ancestors = keptPerId((classId) => {
        const out = [];
        for (let at = cls(classId)?.is_a; at && cls(at) && !out.includes(at); at = cls(at).is_a) out.push(at);
        return out;
    });

    /**
     * What a class is, from where it sits: an Entity when it is the Version's root Entity or beneath it,
     * and otherwise a Property class (a structured value a property holds).
     *
     * @param {string} classId
     * @returns {'entity'|'propertyClass'|null} Null for an id that is not a class
     */
    const kindOf = ((classId) => {
        if (!cls(classId)) return null;
        const root = raw.version.entity;
        return classId === root || ancestors(classId).includes(root) ? 'entity' : 'propertyClass';
    });
    const isEntity = ((classId) => kindOf(classId) === 'entity');
    /** A row whose value is an Entity: stored as an edge. */
    const isIntrinsic = ((row) => classTypes(row).some(isEntity));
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

    /** A class's own rows, each marked with the class. */
    const ownRows = ((classId) => (cls(classId)?.properties ?? []).map((row) => ({ ...row, from: classId })));
    /** Every row a class has: inherited first, from the root down, then its own. */
    const allRows = ((classId) => [...new Set([...ancestors(classId)].reverse().concat(classId))].flatMap(ownRows)
        .map((row) => ({ ...row, inherited: row.from !== classId })));
    /** The terms a class has on more than one row, counting inherited rows: a class holds a term once. */
    const heldTwice = ((classId) => {
        const seen = new Set();
        const twice = new Set();
        allRows(classId).forEach((row) => (seen.has(row.property) ? twice.add(row.property) : seen.add(row.property)));
        return [...twice];
    });

    /** A class's row for a property, inherited or its own, or undefined. */
    const rowOf = ((classId, propertyId) => allRows(classId).find((row) => row.property === propertyId));
    /** The rows for a property on any of these classes or their Subclasses. */
    const rowsAt = ((classIds, propertyId) => withSubclasses(classIds).flatMap(allRows).filter((row) => row.property === propertyId));
    /** The classes the rows for a property hold, on any of these classes or their Subclasses. */
    const heldAt = ((classIds, propertyId) => [...new Set(rowsAt(classIds, propertyId).flatMap(classTypes))]);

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
            if (!rowsAt(at, propertyId).length) return step;
            at = heldAt(at, propertyId);
        }
        return -1;
    });

    /** The rows a path of property ids ends on, taken row by row from a class; none where it breaks. */
    const lastRows = ((from, path) => {
        let at = [from];
        let rows = [];
        for (const propertyId of path) {
            rows = rowsAt(at, propertyId);
            if (!rows.length) return [];
            at = heldAt(at, propertyId);
        }
        return rows;
    });

    /** Whether a path of property ids leads from a class, row by row, to a property reaching the target. */
    const pathReaches = ((from, path, target) => {
        let at = [from];
        for (const propertyId of path) {
            if (!rowsAt(at, propertyId).length) return false;
            at = heldAt(at, propertyId);
        }
        return withSubclasses(at).includes(target) || ancestors(target).some((id) => at.includes(id));
    });

    /**
     * What a row path from a class may take at each step, for a client building one: the properties of
     * the rows there (those of the classes the steps before hold, or of a Subclass of one), each with
     * whether it holds a class and so leads on. Where a step taken is not among its choices, the steps
     * stop after it.
     *
     * @param {string} from - Class id
     * @param {string[]} path - The property ids taken so far
     * @returns {{choices: Array<Array<{property: string, leadsOn: boolean}>>, ends: boolean}} `ends`
     * when every step was a choice and the last holds no class
     */
    const pathChoices = ((from, path) => {
        const choices = [];
        let at = [from];
        for (let step = 0; step <= path.length && at.length; step += 1) {
            // Each property of the rows here, with the classes its rows hold.
            const held = new Map();
            withSubclasses(at).flatMap(allRows).forEach((row) => held.set(row.property, [...(held.get(row.property) ?? []), ...classTypes(row)]));
            choices.push([...held].map(([property, classes]) => ({ property, leadsOn: classes.length > 0 })));
            if (step === path.length || !held.has(path[step])) break;
            at = [...new Set(held.get(path[step]))];
        }
        return { choices, ends: path.length > 0 && !at.length && choices.length === path.length };
    });

    /** A verb's record, or undefined. */
    const verb = ((verbId) => raw.verbs?.[verbId]);
    /** The most a verb's direction reaches: its cardinality's max; undefined, with none or a max of null, for any number. */
    const verbMax = ((end) => end.cardinality?.maxItems ?? undefined);
    /** An edge's reverse direction: its own, else its forward verb's pair, else null. */
    const reverseOf = ((edge) => {
        if (edge.reverse !== undefined) return edge.reverse;
        const pair = edge.forward.verb ? verb(edge.forward.verb)?.pair : undefined;
        return pair ? { verb: pair } : null;
    });
    /**
     * Each direction of each edge: `holder` is the class at the end it starts from (`from`), `target`
     * the class at the end it leads to (`to`).
     */
    const endsOf = ((edge) => {
        const reverse = reverseOf(edge);
        return [
            {
                edge, side: 'forward', end: edge.forward, holder: edge.domain, target: edge.range, from: 'domain', to: 'range',
            },
            ...(reverse
                ? [{
                    edge, side: 'reverse', end: reverse, holder: edge.range, target: edge.domain, from: 'range', to: 'domain',
                }]
                : []),
        ];
    });
    const edgeEnds = (() => raw.edges.flatMap(endsOf));
    /**
     * Every link: an Entity reaching an Entity along a path of rows, what an edge records. The path
     * starts at one of the Entity's own rows and goes through the Property classes rows hold, each
     * step a row of the class it is on (`owners`); the last row holds the Entity reached. A direct
     * row is a path of one. The link's row is its last: `owner` and `property`. A Property class
     * already on the path is not walked again.
     *
     * @returns {Array<{holder: string, path: string[], owners: string[], owner: string, property: string, target: string}>}
     */
    let allLinks;
    const everyLink = (() => {
        allLinks ??= (() => {
            const found = [];
            const walk = ((holder, rows, owners) => {
                const row = rows[rows.length - 1];
                const path = rows.map((one) => one.property);
                classTypes(row).forEach((held) => {
                    if (isEntity(held)) {
                        found.push({
                            holder, path, owners, owner: owners[owners.length - 1], property: row.property, target: held,
                        });
                        return;
                    }
                    [...new Set([...ancestors(held), ...withSubclasses([held])])].filter((id) => !owners.includes(id))
                        .forEach((id) => ownRows(id).forEach((next) => walk(holder, [...rows, next], [...owners, id])));
                });
            });
            Object.keys(raw.classes).filter(isEntity).forEach((holder) => ownRows(holder).forEach((row) => walk(holder, [row], [holder])));
            return found;
        })();
        return allLinks;
    });
    /**
     * The kinds of record the model refers to by id that a term is the term of: class, vocabulary,
     * datatype, verb. A term should be one of them at most, or a reference to it could mean either.
     * A property and a vocabulary's value are never referred to, so they may share a term with any.
     *
     * @param {string} id
     * @returns {string[]}
     */
    const referencedAs = ((id) => Object.entries({
        class: raw.classes, vocabulary: raw.vocabularies, datatype: raw.datatypes, verb: raw.verbs,
    }).filter(([, section]) => section?.[id]).map(([kind]) => kind));
    /** The Property classes an Entity holds, through its own rows and the Property classes they hold: where a row can make an edge. */
    const heldClasses = (() => {
        const held = new Set();
        const walk = ((ids) => ids.forEach((id) => {
            [...ancestors(id), ...withSubclasses([id])].filter((one) => !held.has(one)).forEach((one) => {
                held.add(one);
                walk(ownRows(one).flatMap(classTypes).filter((type) => !isEntity(type)));
            });
        }));
        walk(Object.keys(raw.classes).filter(isEntity).flatMap((id) => ownRows(id).flatMap(classTypes)).filter((type) => !isEntity(type)));
        return [...held];
    });
    /** The links whose path runs through a class's own rows: those its rows make or carry. */
    const intrinsicLinks = ((classId) => everyLink().filter((link) => link.owners.includes(classId)));
    /** A link as one string, to compare links by. Two routes through different Subclasses along the same rows are one link. */
    const linkKey = (({ holder, path, target }) => `${holder} ${path.join('/')} ${target}`);
    let byKey;
    /** The first link with a key, or undefined. */
    const linkAt = ((key) => {
        byKey ??= new Map([...everyLink()].reverse().map((link) => [linkKey(link), link]));
        return byKey.get(key);
    });
    /**
     * The links an edge records: each direction whose path a link takes from the Entity at its start
     * to the Entity at its end, with `side`, the direction that is the path, and `inverse`, the
     * other direction: a verb id, `'path'`, or `''` for none.
     *
     * @param {object} edge
     * @returns {Array<{holder: string, path: string[], owners: string[], owner: string, property: string, target: string, side: string, inverse: string}>}
     */
    const recordedLinks = ((edge) => endsOf(edge)
        .filter(({ end }) => end.path?.length)
        .flatMap(({
            holder, end, target, side,
        }) => {
            const link = linkAt(linkKey({ holder, path: end.path, target }));
            if (!link) return [];
            const other = side === 'forward' ? reverseOf(edge) : edge.forward;
            return [{ ...link, side, inverse: other?.verb ?? (other?.path ? 'path' : '') }];
        }));
    /** The edges recording a link. */
    const linkEdges = ((link) => raw.edges.filter((edge) => recordedLinks(edge).some((one) => linkKey(one) === linkKey(link))));
    /** Every link that no edge records. */
    const unrecordedLinks = (() => {
        const recorded = new Set(raw.edges.flatMap(recordedLinks).map(linkKey));
        return everyLink().filter((link) => !recorded.has(linkKey(link)));
    });
    /** The inverses the edges recording a class's row take, each once: verb ids, `'path'`, `''`. */
    const rowInverses = ((owner, property) => [...new Set(raw.edges.flatMap(recordedLinks)
        .filter((one) => one.owner === owner && one.property === property).map((one) => one.inverse))]);
    /**
     * The fewest classes whose Subclasses together make up what one end of an edge reaches: its
     * class, or where it has exceptions, the classes beneath it that hold none. What JSON and RDF
     * state an end over, so the two agree; an instance of a class above an exception is not
     * reached, since neither can say "this class but not that one beneath it".
     */
    const edgeCover = ((edge, at) => {
        const excluded = new Set(withSubclasses(edge.except?.[at] ?? []));
        const cover = ((id) => {
            if (excluded.has(id)) return [];
            if (!descendants(id).some((one) => excluded.has(one))) return [id];
            return subclasses(id).flatMap(cover);
        });
        return cover(edge[at]);
    });
    /** Every class one end of an edge reaches: those covering it, and the Subclasses beneath them. */
    const edgeReach = ((edge, at) => withSubclasses(edgeCover(edge, at)));
    /**
     * How an edge's end can be narrowed to a term: a value of a Controlled Vocabulary a property it
     * reaches takes, or a Subclass of a Property class one holds (an Asset whose Asset Function is a
     * Script). The path is the properties from the class to the one holding it.
     *
     * @param {string} classId
     * @param {string} termId
     * @returns {{kind: 'value', vocabulary: string, path: string[]}|{kind: 'class', path: string[]}|null}
     */
    const narrowingOf = ((classId, termId) => {
        const walk = ((ids, path, seen) => {
            for (const row of withSubclasses(ids).flatMap(allRows)) {
                const { property, vocabulary } = row;
                if (seen.has(property)) continue;
                const here = [...path, property];
                if (vocabulary && raw.vocabularies[vocabulary]?.values.some((one) => one.term === termId)) return { kind: 'value', vocabulary, path: here };
                const held = classTypes(row).filter((id) => !isEntity(id));
                if (held.some((id) => descendants(id).includes(termId))) return { kind: 'class', path: here };
                const found = held.length ? walk(held, here, new Set([...seen, property])) : null;
                if (found) return found;
            }
            return null;
        });
        return walk([classId], [], new Set());
    });
    /** The properties a class reaches through its rows and the Property classes they hold, each once. */
    const reachableProperties = ((classId) => {
        const seen = new Set();
        const walk = ((ids) => withSubclasses(ids).flatMap(allRows).forEach((row) => {
            if (seen.has(row.property)) return;
            seen.add(row.property);
            walk(classTypes(row).filter((id) => !isEntity(id)));
        }));
        walk([classId]);
        return [...seen];
    });

    /** The classes whose own rows hold a property. */
    const holders = ((propertyId) => Object.keys(raw.classes).filter((id) => cls(id).properties.some((row) => row.property === propertyId)));
    /** Every class's own rows, each marked with its class. */
    const everyRow = (() => Object.keys(raw.classes).flatMap(ownRows));
    /** The rows a named datatype is a type of, each marked with its class. */
    const rowsOfDatatype = ((datatypeId) => everyRow().filter((row) => (row.types ?? []).includes(datatypeType(datatypeId))));
    /** The rows whose values come from a vocabulary, each marked with its class. */
    const rowsUsing = ((vocabularyId) => everyRow().filter((row) => row.vocabulary === vocabularyId));
    /** The properties some class's row uses, each once. */
    const usedProperties = (() => [...new Set(everyRow().map((row) => row.property))]);
    /** Every property: those rows use, and those with a record of their own. */
    const propertyIds = (() => [...new Set([...usedProperties(), ...Object.keys(raw.properties)])]);

    /** The terms of a vocabulary a value may be, as its `listed` says, in order. */
    const listedValues = ((vocabularyId) => listedOf(raw.vocabularies[vocabularyId]?.values ?? [], raw.vocabularies[vocabularyId]?.listed));
    /** A value and the values broader than it, from the top of its vocabulary down to it. */
    const valuePath = ((vocabularyId, value) => pathTo(raw.vocabularies[vocabularyId]?.values ?? [], value));
    /**
     * The edges a class lists, as each direction starting at it, `{edge, side}` (`side` being
     * `forward` or `reverse`), in three groups, in the order every reader lists them: `intrinsic`, held
     * in one of its rows, in the order of its rows; `verbs`, named by a verb, the reverse said with it;
     * `reverses`, the verb back to it of an intrinsic edge from another class. The last two are in the
     * order the edges are stored.
     *
     * @param {string} classId
     * @returns {{intrinsic: object[], verbs: object[], reverses: object[]}}
     */
    const classEdges = ((classId) => {
        const starting = edgeEnds().filter((one) => one.holder === classId);
        const rowAt = ((one) => (cls(classId)?.properties ?? []).findIndex((row) => row.property === one.end.path[0]));
        const direction = ((one) => ({ edge: one.edge.id, side: one.side }));
        return {
            intrinsic: starting.filter((one) => one.end.path).sort((a, b) => rowAt(a) - rowAt(b)).map(direction),
            verbs: starting.filter((one) => one.side === 'forward' && one.end.verb).map(direction),
            reverses: starting.filter((one) => one.side === 'reverse' && one.end.verb && one.edge.forward.path).map(direction),
        };
    });

    /**
     * What a client needs of the edge rules without holding them: `reach`, each edge's reach at both
     * ends by id, as `edgeReach`; `reverseByVerb`, the reverse an edge named by each verb takes when
     * it states none, as `reverseOf`; `recorded`, the links each edge records, by id, as
     * `recordedLinks`, where it records any; `unrecorded`, as `unrecordedLinks`; `held`, as
     * `heldClasses`; `byClass`, the edges each class lists, as `classEdges`, for a class listing any.
     */
    const edgeFacts = (() => ({
        reach: Object.fromEntries(raw.edges.map((edge) => [edge.id, { domain: edgeReach(edge, 'domain'), range: edgeReach(edge, 'range') }])),
        reverseByVerb: Object.fromEntries(Object.keys(raw.verbs ?? {}).map((id) => [id, reverseOf({ forward: { verb: id } })])),
        recorded: Object.fromEntries(raw.edges.map((edge) => [edge.id, recordedLinks(edge)]).filter(([, links]) => links.length)),
        unrecorded: unrecordedLinks(),
        held: heldClasses(),
        byClass: Object.fromEntries(Object.keys(raw.classes).map((id) => [id, classEdges(id)])
            .filter(([, groups]) => Object.values(groups).some((list) => list.length))),
    }));

    return {
        raw, term, cls, prop, label, pathLabel, classIdOf, classTypes, datatypeIdOf, datatype, valueTypes, kindOf, isEntity, isIntrinsic, isList,
        ancestors, subclasses, descendants, hierarchyRoot, inHierarchy, isGeneric, ownRows, allRows, heldTwice,
        subclassOnlyRows, subclassTable, withSubclasses, missedStep, pathChoices, pathReaches, verb, verbMax, reverseOf, edgeEnds, everyLink, intrinsicLinks, heldClasses, referencedAs, linkKey, recordedLinks, linkEdges, unrecordedLinks, rowInverses, edgeReach, edgeCover, classEdges, edgeFacts, narrowingOf,
        reachableProperties, holders, listedValues, valuePath, rowOf, rowsAt, heldAt, lastRows, everyRow, usedProperties, propertyIds,
        rowsOfDatatype, rowsUsing,
    };
}
