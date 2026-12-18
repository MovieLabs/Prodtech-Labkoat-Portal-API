/**
 * model.json → OMC-RDF: the ontology (OWL and SKOS) and its SHACL shapes, as Turtle.
 *
 * Declarations restrict nothing. A property says what it is for with `schema:domainIncludes` and
 * `schema:rangeIncludes`, which infer nothing, and `rdfs:range` only on a datatype property, where it
 * cannot re-type anything; the shapes are what restrict. Class and property IRIs carry no version.
 *
 * - **Classes.** Every class. A Subclass is an `rdfs:subClassOf` its parent, and that is all RDF needs
 *   to say which kind a thing is.
 * - **Vocabularies.** Each is a `skos:ConceptScheme` and a value-set class under
 *   `omc:VocabularyTerm`; its terms sit in its own namespace, each a `skos:Concept` of the scheme
 *   under its broader term, the top ones its top concepts. Only the terms it lists are values: typed
 *   with the value-set class, in the shapes' `sh:in`, and given as `skos:notation` the string OMC-JSON
 *   writes for them.
 * - **Edges.** A verb in the edges object is a property per verb (`omc:has`) with the specific ones
 *   beneath it (`omc:hasNarrativeScene`). An intrinsic end of one row is that row's property. An end
 *   whose path runs through a Property class is a property between the two Entities, defined by the
 *   path (`owl:propertyChainAxiom`): its last row's property has the Property class as its subject,
 *   so it cannot be the inverse of the edge's other end. The two ends of an edge are each other's
 *   `owl:inverseOf`, stated both ways.
 * - **Shapes.** A usage shape per property: where it may be used and what it points at, an untyped
 *   reference passing. A shape per class for cardinality and for keys it does not
 *   have. The Subclass table: a generic class is advice, and a property not allowed on the Subclass a
 *   thing is typed with is a warning.
 *
 * Each file is a list of parts, each block knowing its subject and the records it is about
 * (`about`), so an editor shows one record's Turtle without reading it back out of the file.
 *
 * @module model/serializations/rdf/ontology
 */

import { broaderOf, topValues } from '../../vocabularyRules.js';
import { openJson } from '../json/openJson.js';

import { openRdf } from './openRdf.js';

/** The XSD datatype each base datatype is in RDF; `any` has none. */
export const XSD = {
    string: 'xsd:string', integer: 'xsd:integer', number: 'xsd:decimal', boolean: 'xsd:boolean', any: null,
};

/** A plain literal in English, whitespace collapsed. */
const lit = ((text) => `"${String(text ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\s+/g, ' ').trim()}"@en`);
const str = ((text) => `"${String(text).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`);
const list = ((items) => `( ${items.join(' ')} )`);

/** How a part names a record it is about: `class|mlv:c-000034`. */
export const aboutKey = ((kind, key) => `${kind}|${key}`);

/**
 * One Turtle block: its subject, the records it is about, and its text.
 *
 * @param {string} subject
 * @param {Array<[string, string]|false|null|undefined>} pairs - Predicate and object; falsy ones are left out
 * @param {string[]} [about] - From `aboutKey`
 * @returns {{subject: string, about: string[], text: string}}
 */
const block = ((subject, pairs, about = []) => ({
    subject, about, text: `${subject}\n${pairs.filter(Boolean).map(([p, o]) => `  ${p} ${o}`).join(' ;\n')} .\n`,
}));
/** A part that is only text: a comment, the prefixes. */
const textPart = ((words, about = []) => ({ subject: null, about, text: words }));
/** A file from its parts. */
const fileOf = ((parts) => parts.map((part) => part.text).join('\n'));

/**
 * What both files are built from: every declaration, with each name decided once.
 *
 * @param {object} model - From `openModel`
 * @returns {object}
 */
export function declarations(model) {
    const { raw } = model;
    const rdf = openRdf(model);
    const json = openJson(model);
    const omc = ((name) => `omc:${name}`);
    const classIri = ((id) => omc(rdf.className(id)));

    // Vocabularies: their namespaces and each value's IRI.
    const vocabularies = new Map();
    Object.entries(raw.vocabularies).forEach(([id, vocabulary]) => {
        const name = rdf.vocabularyName(id);
        const base = `${raw.version.rdf.vocabularyBase}${name}`;
        const used = new Set();
        const listed = new Set(model.listedValues(id));
        const values = vocabulary.values.map((value) => {
            let local = rdf.valueName(id, value);
            for (let n = 2; used.has(local); n += 1) local = `${rdf.valueName(id, value)}${n}`;
            used.add(local);
            return {
                ...value, local, listed: listed.has(value), notation: listed.has(value) ? json.valueName(id, value) : null, iri: `<${base}/${local}>`,
            };
        });
        vocabularies.set(id, { id, name, scheme: `<${base}>`, values, strictness: vocabulary.strictness });
    });

    // Properties, by RDF name. An edge end named like a property is that property.
    const properties = new Map();
    const property = ((name) => {
        if (!properties.has(name)) {
            properties.set(name, {
                name, object: false, labels: new Set(), definitions: new Set(), domains: new Set(), ranges: new Set(),
                datatypes: new Set(), subPropertyOf: null, inverseOf: new Set(), vocabulary: null, minimum: undefined,
                maximum: undefined, deprecated: false, ids: new Set(), edges: new Set(), verbs: new Set(), edgeTargets: new Set(), generic: false, patterns: new Set(), named: new Set(),
                plain: false, holdings: new Map(), chains: new Set(),
            });
        }
        return properties.get(name);
    });

    /** What one row holds, as the facts a property's value shape is made from. */
    const holdingOf = ((row) => {
        const classes = model.classTypes(row);
        const held = {
            object: classes.length > 0 || Boolean(row.vocabulary), ranges: new Set(classes.map(classIri)), datatypes: new Set(),
            named: new Set(), patterns: new Set(), plain: false, vocabulary: null, minimum: undefined, maximum: undefined,
            entityRange: classes.some((classId) => model.isEntity(classId)),
        };
        if (row.vocabulary && vocabularies.has(row.vocabulary)) {
            held.ranges.add(omc(vocabularies.get(row.vocabulary).name));
            held.vocabulary = vocabularies.get(row.vocabulary);
        }
        // A named datatype is its base in the data; its pattern and range are what the shapes check.
        model.valueTypes(row).forEach(({ base, datatype }) => {
            if (XSD[base]) held.datatypes.add(XSD[base]);
            held.plain ||= !datatype;
            const d = datatype && model.datatype(datatype);
            if (!d) return;
            held.named.add(omc(rdf.datatypeName(datatype)));
            if (d.pattern !== undefined) held.patterns.add(d.pattern);
            if (d.minimum_value !== undefined) held.minimum = d.minimum_value;
            if (d.maximum_value !== undefined) held.maximum = d.maximum_value;
        });
        return held;
    });
    /** A holding as a key, so rows holding the same thing are one group. */
    const holdingKey = ((held) => JSON.stringify([held.object, held.entityRange, held.plain, held.minimum ?? null, held.maximum ?? null,
        held.vocabulary?.id ?? null, ...[held.ranges, held.datatypes, held.named, held.patterns].map(sorted)]));

    // One term is one RDF property, whichever classes use it: what it holds anywhere is gathered
    // (schema:rangeIncludes infers nothing), and what it holds in each class is kept for the shapes.
    Object.keys(raw.properties).forEach((id) => {
        const one = property(rdf.propertyName(id));
        one.ids.add(id);
        one.deprecated ||= Boolean(model.prop(id).deprecated);
    });
    model.everyRow().forEach((row) => {
        const id = row.property;
        const one = property(rdf.propertyName(id));
        one.ids.add(id);
        one.labels.add(rdf.propertyLabel(id));
        if (model.term(id)?.definition) one.definitions.add(model.term(id).definition);
        one.domains.add(classIri(row.from));
        const held = holdingOf(row);
        one.object ||= held.object;
        one.entityRange ||= held.entityRange;
        one.plain ||= held.plain;
        one.vocabulary ??= held.vocabulary;
        one.minimum ??= held.minimum;
        one.maximum ??= held.maximum;
        ['ranges', 'datatypes', 'named', 'patterns'].forEach((set) => held[set].forEach((value) => one[set].add(value)));
        const key = holdingKey(held);
        if (!one.holdings.has(key)) one.holdings.set(key, { held, classes: new Set() });
        one.holdings.get(key).classes.add(classIri(row.from));
    });

    // Edges: each direction's RDF name, the verb above a verb direction, and the inverse pair. A
    // direction is stated over the classes covering what each end reaches (`edgeCover`), as JSON's is.
    const ends = model.edgeEnds();
    const statedOver = model.edgeCover;
    const verbPairs = new Map();
    ends.forEach((at) => {
        const {
            edge, end, from, to, target,
        } = at;
        const name = rdf.endName(at);
        const one = property(name);
        one.object = true;
        one.edges.add(edge.id);
        if (end.path?.length > 1) {
            // Inferred from the path, never written itself: from the Entity holding it to the one it reaches.
            one.chains.add(list(end.path.map((id) => omc(rdf.propertyName(id)))));
            statedOver(edge, from).forEach((classId) => one.domains.add(classIri(classId)));
            statedOver(edge, to).forEach((classId) => one.ranges.add(classIri(classId)));
            one.entityRange = true;
            const last = end.path[end.path.length - 1];
            one.labels.add(`${rdf.propertyLabel(last)} ${model.label(target).toLowerCase()}`);
            if (model.term(last)?.definition) one.definitions.add(model.term(last).definition);
        }
        if (end.verb) {
            statedOver(edge, from).forEach((classId) => one.domains.add(classIri(classId)));
            statedOver(edge, to).forEach((classId) => {
                one.ranges.add(classIri(classId));
                one.edgeTargets.add(classIri(classId));
            });
            one.entityRange = true;
            const verbName = rdf.verbName(end.verb);
            // A direction named as its own verb is that verb's property, not a narrower one.
            if (verbName !== name) one.subPropertyOf = omc(verbName);
            one.labels.add(`${model.label(end.verb).toLowerCase()} ${model.label(target).toLowerCase()}`);
            const verb = property(verbName);
            verb.verbs.add(end.verb);
            verb.object = true;
            verb.generic = true;
            verb.labels.add(model.label(end.verb).toLowerCase());
        }
        const other = ends.find((next) => next.edge === edge && next !== at);
        if (other) {
            const otherName = rdf.endName(other);
            if (otherName !== name) one.inverseOf.add(otherName);
            if (end.verb && other.end.verb) {
                const verbName = rdf.verbName(end.verb);
                if (!verbPairs.has(verbName)) verbPairs.set(verbName, new Set());
                verbPairs.get(verbName).add(rdf.verbName(other.end.verb));
            }
        }
    });
    // A verb whose edges all reverse to one verb is its inverse.
    verbPairs.forEach((others, verb) => {
        if (others.size === 1 && !others.has(verb)) property(verb).inverseOf.add([...others][0]);
    });
    // Inverses are stated both ways.
    properties.forEach((one) => one.inverseOf.forEach((name) => properties.get(name)?.inverseOf.add(one.name)));

    return {
        omc, classIri, vocabularies, properties, rdf,
    };
}

/**
 * The prefixes both files use.
 *
 * @param {object} model
 * @param {string[]} [extra]
 * @returns {string}
 */
const prefixes = ((model, extra = []) => [
    `@prefix omc:  <${model.raw.version.rdf.namespace}> .`,
    '@prefix owl:  <http://www.w3.org/2002/07/owl#> .',
    '@prefix rdf:  <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .',
    '@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .',
    '@prefix schema: <https://schema.org/> .',
    '@prefix skos: <http://www.w3.org/2004/02/skos/core#> .',
    '@prefix xsd:  <http://www.w3.org/2001/XMLSchema#> .',
    ...extra,
].join('\n'));

const sorted = ((set) => [...set].sort());
/** The records a declared property is about: each model property, edge and verb written as it. */
const propertyAbout = ((one) => [
    ...[...one.ids].map((id) => aboutKey('property', id)),
    ...[...one.edges].map((id) => aboutKey('edge', id)),
    ...[...one.verbs].map((id) => aboutKey('verb', id)),
]);

/**
 * The ontology, as parts.
 *
 * @param {object} model - From `openModel`
 * @param {object} [declared] - From `declarations`, when the caller has it
 * @returns {Array<{subject: string|null, about: string[], text: string}>}
 */
export function ontologyParts(model, declared = declarations(model)) {
    const { raw } = model;
    const {
        classIri, vocabularies, properties, omc, rdf,
    } = declared;
    const aboutVersion = [aboutKey('version', raw.version.id)];
    const out = [
        textPart('# GENERATED from model.json. Do not edit.'),
        textPart(prefixes(model), aboutVersion),
        textPart(''),
        block(`<${raw.version.rdf.ontology}>`, [
            ['rdf:type', 'owl:Ontology'],
            ['rdfs:label', lit(`Ontology for Media Creation ${raw.version.label}`)],
            ['owl:versionIRI', `<${raw.version.rdf.versionIRI}>`],
            ['owl:versionInfo', str(raw.version.rdf.versionInfo)],
        ], aboutVersion),
        textPart('# --- classes ---'),
    ];
    Object.entries(raw.classes).forEach(([id, c]) => {
        out.push(block(classIri(id), [
            ['rdf:type', 'owl:Class'],
            c.is_a && ['rdfs:subClassOf', classIri(c.is_a)],
            ['rdfs:label', lit(model.label(id))],
            model.term(id).definition && ['skos:definition', lit(model.term(id).definition)],
            c.deprecated && ['owl:deprecated', 'true'],
            ['rdfs:isDefinedBy', `<${raw.version.rdf.ontology}>`],
        ], [aboutKey('class', id)]));
    });
    // A named datatype: its base, narrowed by its pattern and range (OWL 2 datatype restrictions).
    Object.entries(raw.datatypes).forEach(([id, d]) => {
        const facets = [
            d.pattern !== undefined && `[ xsd:pattern ${str(d.pattern)} ]`,
            d.minimum_value !== undefined && `[ xsd:minInclusive ${d.minimum_value} ]`,
            d.maximum_value !== undefined && `[ xsd:maxInclusive ${d.maximum_value} ]`,
        ].filter(Boolean);
        out.push(block(omc(rdf.datatypeName(id)), [
            ['rdf:type', 'rdfs:Datatype'],
            ['owl:onDatatype', XSD[d.base]],
            facets.length && ['owl:withRestrictions', list(facets)],
            ['rdfs:label', lit(model.label(id))],
            model.term(id)?.definition && ['skos:definition', lit(model.term(id).definition)],
            d.deprecated && ['owl:deprecated', 'true'],
        ], [aboutKey('datatype', id)]));
    });
    if (vocabularies.size) {
        out.push(block(omc('VocabularyTerm'), [
            ['rdf:type', 'owl:Class'],
            ['rdfs:subClassOf', 'skos:Concept'],
            ['rdfs:label', lit('Vocabulary Term')],
            ['skos:definition', lit('A value of one of OMC\'s Controlled Vocabularies.')],
        ]));
    }

    out.push(textPart('# --- properties ---'));
    [...properties.values()].sort((a, b) => a.name.localeCompare(b.name)).forEach((one) => {
        // A datatype property's range: its datatype, or the union of several (OWL 2 DataUnionOf). A
        // named datatype is the range only where it is all the property holds.
        let range = null;
        if (!one.object && one.datatypes.size === 1) range = one.named.size === 1 && !one.plain ? sorted(one.named)[0] : sorted(one.datatypes)[0];
        if (!one.object && one.datatypes.size > 1) range = `[ rdf:type rdfs:Datatype ; owl:unionOf ${list(sorted(one.datatypes))} ]`;
        out.push(block(omc(one.name), [
            ['rdf:type', one.object ? 'owl:ObjectProperty' : 'owl:DatatypeProperty'],
            one.subPropertyOf && ['rdfs:subPropertyOf', one.subPropertyOf],
            one.domains.size && ['schema:domainIncludes', sorted(one.domains).join(', ')],
            one.ranges.size && ['schema:rangeIncludes', sorted(one.ranges).join(', ')],
            range && ['rdfs:range', range],
            ['rdfs:label', lit(sorted(one.labels)[0] ?? one.name)],
            one.definitions.size && ['skos:definition', lit(sorted(one.definitions)[0])],
            one.chains.size && ['owl:propertyChainAxiom', sorted(one.chains).join(', ')],
            one.inverseOf.size && ['owl:inverseOf', sorted(one.inverseOf).map(omc).join(', ')],
            one.deprecated && ['owl:deprecated', 'true'],
        ], propertyAbout(one)));
    });

    out.push(textPart('# --- controlled vocabularies ---'));
    vocabularies.forEach((vocabulary) => {
        const about = [aboutKey('vocabulary', vocabulary.id)];
        out.push(block(omc(vocabulary.name), [
            ['rdf:type', 'owl:Class'],
            ['rdfs:subClassOf', omc('VocabularyTerm')],
            ['rdfs:label', lit(model.label(vocabulary.id))],
        ], about));
        const tops = topValues(vocabulary.values);
        out.push(block(vocabulary.scheme, [
            ['rdf:type', 'skos:ConceptScheme'],
            ['rdfs:label', lit(model.label(vocabulary.id))],
            model.term(vocabulary.id).definition && ['skos:definition', lit(model.term(vocabulary.id).definition)],
            tops.length && ['skos:hasTopConcept', tops.map((value) => value.iri).join(', ')],
        ], about));
        vocabulary.values.forEach((value) => {
            const broader = broaderOf(vocabulary.values, value);
            out.push(block(value.iri, [
                ['rdf:type', value.listed ? `skos:Concept, ${omc(vocabulary.name)}` : 'skos:Concept'],
                ['skos:inScheme', vocabulary.scheme],
                broader ? ['skos:broader', broader.iri] : ['skos:topConceptOf', vocabulary.scheme],
                value.listed && ['skos:notation', str(value.notation)],
                ['skos:prefLabel', lit(model.label(value.term))],
                model.term(value.term)?.definition && ['skos:definition', lit(model.term(value.term).definition)],
            ], about));
        });
    });
    return out;
}

/**
 * The ontology.
 *
 * @param {object} model - From `openModel`
 * @returns {string} Turtle
 */
export const genOntology = ((model) => fileOf(ontologyParts(model)));

/**
 * The SHACL shapes, as parts.
 *
 * @param {object} model - From `openModel`
 * @param {object} [declared] - From `declarations`, when the caller has it
 * @returns {Array<{subject: string|null, about: string[], text: string}>}
 */
export function shapeParts(model, declared = declarations(model)) {
    const { raw } = model;
    const {
        classIri, properties, omc, rdf,
    } = declared;
    const out = [
        textPart('# GENERATED from model.json. Do not edit.'),
        textPart('# Validate with the ontology loaded alongside the data and no inference first.'),
        textPart(prefixes(model, ['@prefix sh:   <http://www.w3.org/ns/shacl#> .'])),
        textPart(''),
    ];
    /** A class, or any of several, as a SHACL constraint. */
    const anyClass = ((iris) => (iris.length === 1 ? ['sh:class', iris[0]] : ['sh:or', list(iris.map((iri) => `[ sh:class ${iri} ]`))]));
    // An Entity is often known here only by reference, untyped in this graph: that passes.
    const untyped = '[ sh:not [ sh:property [ sh:path rdf:type ; sh:minCount 1 ] ] ]';
    const subclassOnlyIds = new Set(Object.keys(raw.classes).filter((id) => model.inHierarchy(id) && model.hierarchyRoot(id) === id)
        .flatMap((id) => model.subclassOnlyRows(id).map((row) => row.property)));

    out.push(textPart('# --- where each property may be used, and what it points at ---'));
    /** The property shapes checking what a property holds, from a holding: a property's, or one group of its rows'. */
    const valueShapes = ((held, path) => {
        const value = [['sh:path', path]];
        const classRanges = sorted(held.ranges).filter((iri) => !held.vocabulary || iri !== omc(held.vocabulary.name));
        if (held.object && classRanges.length && held.entityRange) {
            value.push(['sh:or', list([...classRanges.map((iri) => `[ sh:class ${iri} ]`), untyped])]);
        } else if (held.object && classRanges.length) {
            value.push(anyClass(classRanges));
        } else if (!held.object && held.datatypes.size === 1) {
            value.push(['sh:datatype', sorted(held.datatypes)[0]]);
        } else if (!held.object && held.datatypes.size > 1) {
            value.push(['sh:or', list(sorted(held.datatypes).map((iri) => `[ sh:datatype ${iri} ]`))]);
        }
        if (held.patterns.size === 1) value.push(['sh:pattern', str(sorted(held.patterns)[0])]);
        if (held.minimum !== undefined) value.push(['sh:minInclusive', held.minimum]);
        if (held.maximum !== undefined) value.push(['sh:maxInclusive', held.maximum]);
        const shapes = [`[ ${value.map(([k, v]) => `${k} ${v}`).join(' ; ')} ]`];
        if (held.vocabulary) {
            // A closed vocabulary is an error outside it; a suggested one is advice.
            shapes.push(`[ sh:path ${path} ; sh:in ${list(held.vocabulary.values.filter((v) => v.listed).map((v) => v.iri))} ; `
                + `sh:severity ${held.vocabulary.strictness === 'closed' ? 'sh:Violation' : 'sh:Info'} ; `
                + `sh:message ${lit(`Not a value of ${model.label(held.vocabulary.id)}`)} ]`);
        }
        return shapes;
    });

    // A property defined by a path is never written, so data holds nothing for a shape to check.
    [...properties.values()].filter((one) => !one.generic && !one.chains.size).sort((a, b) => a.name.localeCompare(b.name)).forEach((one) => {
        const path = omc(one.name);
        // Where it may be used. A property only some Subclasses have, used on another Subclass,
        // is a warning (the default severities); anywhere else, a violation.
        const domains = sorted(one.domains);
        const subclassOnly = one.ids.size > 0 && [...one.ids].every((id) => subclassOnlyIds.has(id));
        if (domains.length) {
            out.push(block(omc(`${one.name}UsageShape`), [
                ['rdf:type', 'sh:NodeShape'],
                ['sh:targetSubjectsOf', path],
                anyClass(domains),
                subclassOnly && ['sh:severity', 'sh:Warning'],
                ['sh:message', lit(`${path} is used on something it is not for`)],
            ], propertyAbout(one)));
        }
        // What it points at: one shape wherever it is used, or, where classes' rows hold different
        // things (Members of an Asset Group, of a Participant Group), one per group of those classes.
        if (one.holdings.size <= 1) {
            out.push(block(omc(`${one.name}ValueShape`), [
                ['rdf:type', 'sh:NodeShape'],
                ['sh:targetSubjectsOf', path],
                ...valueShapes(one, path).map((shape) => ['sh:property', shape]),
                one.deprecated && ['sh:deprecated', 'true'],
            ], propertyAbout(one)));
            return;
        }
        [...one.holdings.values()].map(({ held, classes }) => ({ held, classes: sorted(classes) }))
            .sort((a, b) => a.classes[0].localeCompare(b.classes[0])).forEach(({ held, classes }, at) => {
                out.push(block(omc(`${one.name}ValueShape${at + 1}`), [
                    ['rdf:type', 'sh:NodeShape'],
                    ['sh:targetClass', classes.join(', ')],
                    ...valueShapes(held, path).map((shape) => ['sh:property', shape]),
                    one.deprecated && ['sh:deprecated', 'true'],
                ], propertyAbout(one)));
            });
    });

    // The RDF names of the edges a class holds, here or above, so a closed shape lets them through.
    const heldEdges = ((classId) => model.edgeEnds().filter(({ edge, end, from }) => end.verb && model.edgeReach(edge, from).includes(classId))
        .map((at) => omc(rdf.endName(at))));
    /** Every property a class's own rows and edges give it, by RDF name. */
    const allowedOn = ((classId, rows) => [...new Set([
        ...rows.map((row) => omc(rdf.propertyName(row.property))),
        ...heldEdges(classId),
    ])]);

    out.push(textPart('# --- cardinality, and the keys a class does not have ---'));
    Object.keys(raw.classes).forEach((id) => {
        // A required property has at least one value, a list at least its minItems; one with no
        // cardinality has at most one.
        const counts = model.ownRows(id).map((row) => ({
            row,
            least: row.required ? Math.max(1, row.cardinality?.minItems ?? 1) : 0,
            most: row.cardinality ? row.cardinality.maxItems : 1,
        })).filter(({ least, most }) => least > 0 || most !== null)
            .map(({ row, least, most }) => {
                const parts = [`sh:path omc:${rdf.propertyName(row.property)}`];
                if (least > 0) parts.push(`sh:minCount ${least}`);
                if (most !== null) parts.push(`sh:maxCount ${most}`);
                return `[ ${parts.join(' ; ')} ]`;
            });
        // An optional list holding at least n when it is given: none, or n or more.
        const leastWhenGiven = model.ownRows(id).filter((row) => !row.required && (row.cardinality?.minItems ?? 0) > 1)
            .map((row) => {
                const path = `omc:${rdf.propertyName(row.property)}`;
                return ['sh:or', list([`[ sh:property [ sh:path ${path} ; sh:maxCount 0 ] ]`, `[ sh:property [ sh:path ${path} ; sh:minCount ${row.cardinality.minItems} ] ]`])];
            });
        // Every class is closed; one with Subclasses is checked by the Subclass table below.
        const closed = !model.inHierarchy(id);
        if (!counts.length && !leastWhenGiven.length && !closed) return;
        out.push(block(omc(`${rdf.className(id)}Shape`), [
            ['rdf:type', 'sh:NodeShape'],
            ['sh:targetClass', classIri(id)],
            ...counts.map((shape) => ['sh:property', shape]),
            ...leastWhenGiven,
            closed && ['sh:closed', 'true'],
            closed && ['sh:ignoredProperties', list(['rdf:type', ...allowedOn(id, model.allRows(id))])],
        ], [aboutKey('class', id)]));
    });

    out.push(textPart('# --- the Subclass table ---'));
    model.subclassTable().filter((entry) => entry.generic).forEach((entry) => {
        const subs = model.descendants(entry.class);
        out.push(block(omc(`${rdf.className(entry.class)}GenericShape`), [
            ['rdf:type', 'sh:NodeShape'],
            ['sh:targetClass', classIri(entry.class)],
            ['sh:severity', 'sh:Info'],
            ['sh:message', lit(`${model.label(entry.class)} is generic: consider ${subs.map((sub) => model.label(sub)).join(', ')}`)],
            ['sh:or', list(subs.map((sub) => `[ sh:class ${classIri(sub)} ]`))],
        ], [aboutKey('class', entry.class)]));
    });
    // A shape targets a class's Subclasses too, so each lets them through with sh:or.
    model.subclassTable().forEach((entry) => {
        const allowed = allowedOn(entry.class, entry.rows);
        const closed = `[ sh:closed true ; sh:ignoredProperties ${list(['rdf:type', ...allowed])} ]`;
        const subs = model.descendants(entry.class).map((sub) => `[ sh:class ${classIri(sub)} ]`);
        out.push(block(omc(`${rdf.className(entry.class)}AllowedShape`), [
            ['rdf:type', 'sh:NodeShape'],
            ['sh:targetClass', classIri(entry.class)],
            ['sh:severity', 'sh:Warning'],
            ['sh:message', lit(`A property that is not allowed on ${model.label(entry.class)}`)],
            subs.length ? ['sh:or', list([...subs, closed])] : ['sh:node', closed],
        ], [aboutKey('class', entry.class)]));
    });
    return out;
}

/**
 * The SHACL shapes.
 *
 * @param {object} model - From `openModel`
 * @returns {string} Turtle
 */
export const genShapes = ((model) => fileOf(shapeParts(model)));
