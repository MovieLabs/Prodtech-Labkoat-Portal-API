/**
 * The OMC model documents laid over a seeded v3.0, which they win against: what the documents say a
 * class's parent, rows and relationships are becomes what the model says, and every change, and
 * every thing the documents say that could not be placed, is listed for the seed's report.
 *
 * - **Classes** are found by their name (letters and digits, case aside). A Subclass's parent is the
 *   one its caption names, where both are classes of the same kind.
 * - **Subsets:** each Part is a subset, the document it is, filed after the seed's own subsets; each
 *   class its attributes table is in joins it, and siblings are ranked in the order the documents
 *   give them.
 * - **Rows:** a row the documents give a class takes their `[…]` (a list) or its absence (one value);
 *   a row they give that the class lacks is added where a property of that name exists. Rows the
 *   class has that the documents leave out are only listed: the documents leave out what every
 *   class inherits.
 * - **Edges:** an attribute's back edge (`←for`) and every relationships row become the model's
 *   edge between those classes, made where none is: its verbs (made where the Version has none of
 *   that name), a narrowed end (`narrowingOf`, or a Subclass of the end named so), and its note. A
 *   relationship's `[…]` makes that direction a list; its absence changes nothing, since the
 *   documents leave it off relationships that plainly hold many. Verbs the documents pair are paired
 *   where neither has a pair.
 *
 * Pure: it is given the seeded model.json and the read documents, and returns a changed copy.
 *
 * @module model/seed/applyDocs
 */

import { openModel } from '../openModel.js';
import { camel } from '../serializations/casing.js';
import { localId } from '../terms.js';

import { endsOf, readAttribute, readRelationship } from './readDocs.js';

/** A name as two spellings of it compare: letters and digits only, case aside. */
const key = ((name) => String(name ?? '').toLowerCase().replace(/[^a-z0-9]/g, ''));
const LIST = { minItems: 0, maxItems: null };

/**
 * @param {object} seeded - A seeded model.json
 * @param {{parts: Array<object>, tables: Array<object>}} docs - From `readDocs`
 * @returns {{raw: object, changes: Array<{kind: string, where: string, message: string, applied: boolean}>}}
 */
export function applyDocs(seeded, docs) {
    const raw = structuredClone(seeded);
    const changes = [];
    const note = ((kind, where, message, applied = true) => changes.push({
        kind, where, message, applied,
    }));
    let model = openModel(raw);
    const label = ((id) => model.label(id));

    const classByName = (() => {
        const byName = new Map();
        Object.keys(raw.classes).forEach((id) => {
            if (!byName.has(key(label(id)))) byName.set(key(label(id)), id);
        });
        return byName;
    });
    let classes = classByName();
    const classOf = ((name) => classes.get(key(name)) ?? null);

    // ---- parents ----
    docs.tables.filter((table) => table.kind === 'attributes' && table.parent).forEach((table) => {
        const id = classOf(table.subject.name);
        const parent = classOf(table.parent);
        const where = `${table.file}:${table.line} ${table.subject.name}`;
        if (!id || !parent) {
            if (!id) note('class', where, `${table.subject.name} is not a class of the model`, false);
            else note('class', where, `its parent ${table.parent} is not a class of the model`, false);
            return;
        }
        if (raw.classes[id].is_a === parent) return;
        if (model.kindOf(id) !== model.kindOf(parent) || model.ancestors(parent).includes(id) || parent === id) {
            note('class', where, `the documents make it a Subclass of ${table.parent}, which would change what kind of class it is or loop; left under ${raw.classes[id].is_a ? label(raw.classes[id].is_a) : 'nothing'}`, false);
            return;
        }
        note('class', where, `parent ${raw.classes[id].is_a ? label(raw.classes[id].is_a) : 'none'} → ${label(parent)}`);
        raw.classes[id].is_a = parent;
    });
    model = openModel(raw);

    // ---- subsets, and each class's place among its siblings ----
    const ranks = Object.values(raw.version.subsets ?? {}).map((one) => one.rank);
    let nextRank = (ranks.length ? Math.max(...ranks) : -1) + 1;
    raw.version.subsets ??= {};
    const partSubset = new Map();
    docs.parts.forEach((part) => {
        const number = /Pt(\w+?)_/.exec(part.file)?.[1] ?? part.file;
        const name = `Part${number}`;
        raw.version.subsets[name] = { title: part.title || name, rank: nextRank, docs: { path: part.file } };
        nextRank += 1;
        partSubset.set(part.file, name);
        note('subset', name, `the document ${part.file}`);
    });
    const order = [];
    docs.tables.filter((table) => table.kind === 'attributes').forEach((table) => {
        const id = classOf(table.subject.name);
        if (!id) return;
        const subset = partSubset.get(table.file);
        const c = raw.classes[id];
        if (!(c.inSubset ?? []).includes(subset)) c.inSubset = [...(c.inSubset ?? []), subset];
        if (!order.includes(id)) order.push(id);
    });
    const siblings = new Map();
    order.forEach((id) => {
        const parent = raw.classes[id].is_a ?? '';
        siblings.set(parent, [...(siblings.get(parent) ?? []), id]);
    });
    siblings.forEach((ids) => ids.forEach((id, rank) => {
        raw.classes[id].rank = rank;
    }));

    // ---- rows ----
    // A row added from the documents holds what the property's first row elsewhere holds.
    const rowByName = new Map();
    model.everyRow().forEach((row) => {
        if (!rowByName.has(key(label(row.property)))) rowByName.set(key(label(row.property)), row);
    });
    const backEdges = [];
    docs.tables.filter((table) => table.kind === 'attributes').forEach((table) => {
        const classId = classOf(table.subject.name);
        if (!classId) return;
        const c = raw.classes[classId];
        const seen = new Set();
        table.rows.forEach((cells) => {
            const attribute = readAttribute(cells[0]);
            if (attribute.grouped || !attribute.name) return;
            const where = `${table.file}:${table.line} ${table.subject.name}.${attribute.name}`;
            // A Subclass's table restates its inherited name as its own: Narrative Prop Name.
            if (/ Name$/.test(attribute.name) && model.allRows(classId).some((one) => one.inherited && / Name$/.test(label(one.property)))) return;
            const inherited = model.allRows(classId).find((row) => row.inherited && key(label(row.property)) === key(attribute.name));
            let row = c.properties.find((one) => key(label(one.property)) === key(attribute.name));
            if (!row && inherited) return;
            if (!row) {
                const like = rowByName.get(key(attribute.name));
                const propertyId = like?.property;
                if (!propertyId) {
                    note('row', where, 'no property of that name in the model', false);
                    return;
                }
                row = {
                    property: propertyId, types: like.types, ...(like.vocabulary ? { vocabulary: like.vocabulary } : {}), required: false, ...(attribute.many ? { cardinality: { ...LIST } } : {}),
                };
                c.properties.push(row);
                note('row', where, `added ${label(propertyId)}${attribute.many ? ' […]' : ''}`);
                // A row given to a class is the Subclasses' by inheritance, not their own as well.
                model.descendants(classId).forEach((id) => {
                    const own = raw.classes[id].properties;
                    if (!own.some((one) => one.property === propertyId)) return;
                    raw.classes[id].properties = own.filter((one) => one.property !== propertyId);
                    note('row', where, `taken off ${label(id)}, which now inherits it`);
                });
            } else if (attribute.relationship && !model.isIntrinsic(row)) {
                // `includes→[…]` on an object holding a list per entityType: the […] is the entities'.
                note('row', where, `a relationship written on ${label(row.property)}, which holds a structure, not an Entity; its cardinality is left`, false);
            } else if (attribute.many && !row.cardinality) {
                row.cardinality = { minItems: row.required ? 1 : 0, maxItems: null };
                note('row', where, 'one value → a list […]');
            } else if (!attribute.many && row.cardinality) {
                delete row.cardinality;
                note('row', where, 'a list → one value');
            }
            seen.add(row.property);
            attribute.back.forEach((verb) => backEdges.push({
                classId, propertyId: row.property, verb, where,
            }));
        });
        c.properties.filter((row) => !seen.has(row.property)).forEach((row) => {
            note('row', `${table.file}:${table.line} ${table.subject.name}.${label(row.property)}`, 'in the model, not in the documents\' table', false);
        });
    });
    model = openModel(raw);
    classes = classByName();

    // ---- verbs ----
    const verbByKey = new Map(Object.keys(raw.verbs).map((id) => [camel(label(id)), id]));
    const verbFor = ((word, where) => {
        if (verbByKey.has(word)) return verbByKey.get(word);
        const id = localId(word);
        raw.terms[id] ??= { label: word, definition: '' };
        raw.verbs[id] = {};
        verbByKey.set(word, id);
        note('verb', where, `new verb ${word}`);
        return id;
    });
    const pairs = [];

    // ---- edges ----
    let made = 0;
    const newId = (() => {
        made += 1;
        return `local:eDocs${made}`;
    });
    /** A narrowed end: a value of a vocabulary its class holds, or a Subclass of that name. */
    const narrowing = ((classId, text, where) => {
        const below = model.descendants(classId).find((id) => key(label(id)) === key(text));
        if (below) return { subclass: below };
        const termId = Object.keys(raw.terms).filter((id) => key(label(id)) === key(text)).find((id) => model.narrowingOf(classId, id));
        if (termId) return { value: termId };
        note('edge', where, `${label(classId)} narrowed to "${text}", which is neither a Subclass of it nor a value or Property-class Subclass it holds`, false);
        return {};
    });

    /**
     * The model's edge between two classes holding a verb from the first, either way round: one
     * narrowed as the documents narrow it, else one not narrowed yet. An edge narrowed otherwise is a
     * different edge.
     */
    const findEdge = ((domain, range, verbId, propertyId, narrow) => {
        const candidates = raw.edges.filter((edge) => model.edgeEnds().filter((one) => one.edge === edge)
            .some(({ end, holder, target }) => holder === domain && target === range
                && (verbId ? end.verb === verbId : end.path?.[end.path.length - 1] === propertyId)));
        const sides = ((edge) => (edge.domain === domain ? narrow : { domain: narrow.range, range: narrow.domain }));
        const same = ((a = {}, b = {}) => (a.domain ?? null) === (b.domain ?? null) && (a.range ?? null) === (b.range ?? null));
        return candidates.find((edge) => same(edge.narrow, sides(edge))) ?? candidates.find((edge) => !edge.narrow);
    });

    backEdges.forEach(({
        classId, propertyId, verb: written, where,
    }) => {
        // Written as its RDF name, the verb and the class it leads to: usedInRealization.
        const ending = label(classId).replace(/[^A-Za-z0-9]/g, '');
        const verb = written.endsWith(ending) && written.length > ending.length ? written.slice(0, -ending.length) : written;
        if (verb !== written) note('verb', where, `←${written} read as the verb ${verb} to ${label(classId)}`);
        const verbId = verbFor(verb, where);
        const edges = raw.edges.filter((edge) => edge.domain === classId && edge.forward.path?.[edge.forward.path.length - 1] === propertyId);
        if (!edges.length) {
            const ranges = model.classTypes(model.rowOf(classId, propertyId)).filter((id) => model.isEntity(id));
            if (!model.isEntity(classId) || !ranges.length) {
                note('edge', where, `back edge ←${verb}: no edge holds this property, and ${label(classId)} is not an Entity holding an Entity`, false);
                return;
            }
            ranges.forEach((range) => {
                const edge = {
                    id: newId(), domain: classId, range, forward: { path: [propertyId] }, reverse: { verb: verbId, cardinality: { ...LIST } },
                };
                raw.edges.push(edge);
                note('edge', where, `new edge ${label(classId)}.${label(propertyId)} → ${label(range)}, back ←${verb}`);
            });
            return;
        }
        edges.forEach((edge) => {
            if (edge.reverse?.verb === verbId) return;
            // A back edge that is the inverse property itself (Revision ←revisionOf) is already said.
            const inverse = edge.reverse?.path?.[edge.reverse.path.length - 1];
            if (inverse && key(label(inverse)) === key(verb)) return;
            let was = 'none';
            if (edge.reverse?.verb) was = `←${camel(label(edge.reverse.verb))}`;
            else if (inverse) was = `the property ${label(inverse)}`;
            note('edge', where, `back edge ${was} → ←${verb}`);
            edge.reverse = { verb: verbId, cardinality: { ...LIST } };
        });
    });

    docs.tables.filter((table) => table.kind === 'relationships').forEach((table) => {
        let domains = [];
        table.rows.forEach((cells) => {
            const where = `${table.file}:${table.line}`;
            if (cells[0]) domains = endsOf(cells[0]);
            else if (!domains.length && table.subject) domains = [table.subject];
            const { forward, reverse } = readRelationship(cells[1]);
            if (!forward) return;
            const ranges = endsOf(cells[2]);
            domains.forEach((domainAsWritten) => ranges.forEach((rangeAsWritten) => {
                let [domainEnd, rangeEnd] = [domainAsWritten, rangeAsWritten];
                const at = `${where} ${domainEnd.name} ${forward.verb}→ ${rangeEnd.name}`;
                // An end the table's subject narrows (`Production Set` under Asset[Production Set]) is that.
                const subjected = ((end) => (table.subject.narrow && key(end.name) === key(table.subject.narrow)
                    ? { name: table.subject.name, narrow: table.subject.narrow }
                    : end));
                [domainEnd, rangeEnd] = [subjected(domainEnd), subjected(rangeEnd)];
                let domain = classOf(domainEnd.name);
                let range = classOf(rangeEnd.name);
                if (!domain || !range) {
                    note('edge', at, `${!domain ? domainEnd.name : rangeEnd.name} is not a class of the model`, false);
                    return;
                }
                const narrow = {};
                [['domain', domainEnd], ['range', rangeEnd]].forEach(([side, end]) => {
                    if (!end.narrow) return;
                    const found = narrowing(side === 'domain' ? domain : range, end.narrow, at);
                    if (found.subclass && side === 'domain') domain = found.subclass;
                    if (found.subclass && side === 'range') range = found.subclass;
                    if (found.value) narrow[side] = found.value;
                });
                // A relationship the documents write as an attribute is an intrinsic property.
                const propertyId = model.allRows(domain).find((row) => key(label(row.property)) === key(forward.verb) && model.isIntrinsic(row))?.property;
                const verbId = propertyId ? null : verbFor(forward.verb, at);
                const reverseId = reverse ? verbFor(reverse.verb, at) : null;
                if (verbId && reverseId) pairs.push([verbId, reverseId, at]);
                let edge = findEdge(domain, range, verbId, propertyId, narrow);
                if (!edge) {
                    edge = {
                        id: newId(),
                        domain,
                        range,
                        ...(Object.keys(narrow).length ? { narrow: { ...narrow } } : {}),
                        forward: propertyId ? { path: [propertyId] } : { verb: verbId, ...(forward.many ? { cardinality: { ...LIST } } : {}) },
                        reverse: reverseId ? { verb: reverseId, ...(reverse.many ? { cardinality: { ...LIST } } : {}) } : null,
                    };
                    raw.edges.push(edge);
                    note('edge', at, 'new edge');
                } else {
                    // Turned round, the documents' forward is the model's reverse.
                    const turned = edge.domain !== domain;
                    const ours = turned ? 'reverse' : 'forward';
                    const theirs = turned ? 'forward' : 'reverse';
                    /** A direction as the documents give it: their verb, a list where they say so. */
                    const take = ((side, verb, many) => {
                        const was = edge[side];
                        if (was?.path) return;
                        if (!verb) {
                            if (was) note('edge', at, `reverse ${camel(label(was.verb))} → none`);
                            edge[side] = null;
                            return;
                        }
                        const cardinality = many ? { ...LIST } : was?.cardinality;
                        if (was?.verb !== verb) note('edge', at, `${side === ours ? 'forward' : 'reverse'} ${was?.verb ? camel(label(was.verb)) : 'none'} → ${camel(label(verb))}`);
                        else if (many && !was.cardinality) note('edge', at, `${camel(label(verb))}: one → a list`);
                        edge[side] = { verb, ...(cardinality ? { cardinality } : {}) };
                    });
                    if (verbId) take(ours, verbId, forward.many);
                    take(theirs, reverseId, reverse?.many);
                }
                const sides = edge.domain === domain ? narrow : { domain: narrow.range, range: narrow.domain };
                Object.entries(sides).filter(([, value]) => value).forEach(([side, value]) => {
                    if (edge.narrow?.[side] === value) return;
                    edge.narrow = { ...(edge.narrow ?? {}), [side]: value };
                    note('edge', at, `${side} narrowed to ${label(value)}`);
                });
                const text = (cells[3] ?? '').replace(/<br\s*\/?>/gi, ' ').trim();
                if (text && edge.docs?.note !== text) edge.docs = { ...(edge.docs ?? {}), note: text };
            }));
        });
    });

    // Each verb the documents pair, paired where neither already is.
    pairs.forEach(([a, b, where]) => {
        const va = raw.verbs[a];
        const vb = raw.verbs[b];
        if (va.pair === b && vb.pair === a) return;
        if (va.pair || vb.pair) {
            if (va.pair !== b) note('verb', where, `the documents pair ${camel(label(a))} with ${camel(label(b))}; the model pairs it with ${va.pair ? camel(label(va.pair)) : 'none'}`, false);
            return;
        }
        va.pair = b;
        vb.pair = a;
        note('verb', where, `paired ${camel(label(a))} ↔ ${camel(label(b))}`);
    });

    return { raw, changes };
}
