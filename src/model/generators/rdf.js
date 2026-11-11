/**
 * model.json → OMC-RDF: the ontology (OWL and SKOS) and its SHACL shapes, as Turtle.
 *
 * Declarations restrict nothing. A property says what it is for with `schema:domainIncludes` and
 * `schema:rangeIncludes`, which infer nothing, and `rdfs:range` only on a datatype property, where it
 * cannot re-type anything; the shapes are what restrict. Class and property IRIs carry no version.
 *
 * - **Classes.** Every class but a Mixin, which is not a kind of thing: its properties' domains name
 *   the classes that take it in. A value that selects a Subclass is that class, so a selector
 *   property has no RDF property.
 * - **Vocabularies.** Each is a `skos:ConceptScheme` and a value-set class under
 *   `omc:VocabularyTerm`; its values sit in its own namespace and are typed with both.
 * - **Edges.** A verb in the edges object is a property per verb (`omc:has`) with the specific ones
 *   beneath it (`omc:hasNarrativeScene`). An intrinsic end is the intrinsic property itself. The two
 *   ends of an edge are each other's `owl:inverseOf`, stated both ways.
 * - **Shapes.** A usage shape per property: where it may be used and what it points at, an untyped
 *   reference passing (decision 6). A shape per class for cardinality and, where closed, for keys it
 *   does not have. The Subclass table: a generic class is advice, and a property not allowed on the
 *   Subclass its value selects is a warning.
 *
 * @module model/generators/rdf
 */

import { upperFirst } from '../openModel.js';

const XSD = {
    string: 'xsd:string', integer: 'xsd:integer', number: 'xsd:decimal', boolean: 'xsd:boolean',
    date: 'xsd:date', dateTime: 'xsd:dateTime', uri: 'xsd:anyURI', any: null,
};

/** A plain literal in English, whitespace collapsed. */
export const lit = ((text) => `"${String(text ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\s+/g, ' ').trim()}"@en`);
const str = ((text) => `"${String(text).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`);
const block = ((subject, pairs) => `${subject}\n${pairs.filter(Boolean).map(([p, o]) => `  ${p} ${o}`).join(' ;\n')} .\n`);
const list = ((items) => `( ${items.join(' ')} )`);

/** A value's local name from its notation: `organic.hair` → `OrganicHair`, `Nurbs Surface` → `NurbsSurface`. */
const valueName = ((notation) => String(notation).split(/[^A-Za-z0-9]+/).filter(Boolean).map(upperFirst).join('') || 'Value');

/**
 * What both files are built from: every declaration, with each name decided once.
 *
 * @param {object} model - From `openModel`
 * @returns {object}
 */
export function declarations(model) {
    const { raw } = model;
    const omc = ((name) => `omc:${name}`);
    const classIri = ((id) => omc(model.className(id)));
    const vocabularyName = ((id) => upperFirst(model.token(id)));

    // Vocabularies: their namespaces and each value's IRI.
    const vocabularies = new Map();
    Object.entries(raw.vocabularies).forEach(([id, vocabulary]) => {
        if (vocabulary.values.some((value) => value.selects)) return;
        const name = vocabularyName(id);
        const base = `${raw.line.rdf.vocabularyBase}${name}`;
        const used = new Set();
        const values = vocabulary.values.map((value) => {
            let local = valueName(value.notation);
            for (let n = 2; used.has(local); n += 1) local = `${valueName(value.notation)}${n}`;
            used.add(local);
            return { ...value, iri: `<${base}/${local}>` };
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
                maximum: undefined, deprecated: false, ids: new Set(), edgeTargets: new Set(), generic: false,
            });
        }
        return properties.get(name);
    });

    Object.entries(raw.properties).forEach(([id, p]) => {
        if (model.selectorVocabulary(id)) return;
        const classes = model.classTypes(id);
        const one = property(model.rdfPropertyName(id));
        one.ids.add(id);
        one.object ||= classes.length > 0 || Boolean(p.vocabulary);
        one.labels.add(classes.length || p.vocabulary ? `has ${model.label(id).toLowerCase()}` : model.label(id));
        if (model.term(id).definition) one.definitions.add(model.term(id).definition);
        model.domains(id).forEach((classId) => one.domains.add(classIri(classId)));
        classes.forEach((classId) => one.ranges.add(classIri(classId)));
        if (p.vocabulary && vocabularies.has(p.vocabulary)) {
            one.ranges.add(omc(vocabularies.get(p.vocabulary).name));
            one.vocabulary = vocabularies.get(p.vocabulary);
        }
        p.types.filter((type) => !model.classIdOf(type) && XSD[type]).forEach((type) => one.datatypes.add(XSD[type]));
        one.minimum = p.minimum_value;
        one.maximum = p.maximum_value;
        one.deprecated ||= p.status === 'deprecated';
        one.entityRange = classes.some((classId) => model.isEntity(classId));
    });

    // Edges: each end's RDF name, the generic verb above a verb end, and the inverse pair.
    const endName = ((end) => (end.placement === 'edges' ? end.rdfName : model.rdfPropertyName(end.path[end.path.length - 1])));
    const verbPairs = new Map();
    model.edgeEnds().filter(({ end }) => end.rdf).forEach(({ edge, end, holder, target }) => {
        const name = endName(end);
        const one = property(name);
        one.object = true;
        if (end.placement === 'edges') {
            one.domains.add(classIri(holder));
            one.ranges.add(classIri(target));
            one.edgeTargets.add(classIri(target));
            one.entityRange = true;
            one.subPropertyOf = omc(end.verb);
            one.labels.add(`${end.verb} ${model.label(target).toLowerCase()}`);
            const verb = property(end.verb);
            verb.object = true;
            verb.generic = true;
            verb.labels.add(end.verb);
        }
        const other = edge.forward === end ? edge.reverse : edge.forward;
        if (other?.rdf) {
            const otherName = endName(other);
            if (otherName !== name) one.inverseOf.add(omc(otherName));
            if (end.placement === 'edges' && other.placement === 'edges') {
                if (!verbPairs.has(end.verb)) verbPairs.set(end.verb, new Set());
                verbPairs.get(end.verb).add(other.verb);
            }
        }
    });
    // A verb whose edges all reverse to one verb is its inverse.
    verbPairs.forEach((others, verb) => {
        if (others.size === 1 && !others.has(verb)) property(verb).inverseOf.add(omc([...others][0]));
    });
    // Inverses are stated both ways.
    properties.forEach((one) => one.inverseOf.forEach((iri) => {
        const other = properties.get(iri.slice(4));
        if (other) other.inverseOf.add(omc(one.name));
    }));

    return { omc, classIri, vocabularies, properties };
}

/**
 * The prefixes both files use.
 *
 * @param {object} model
 * @param {string[]} [extra]
 * @returns {string}
 */
const prefixes = ((model, extra = []) => [
    `@prefix omc:  <${model.raw.line.rdf.namespace}> .`,
    '@prefix owl:  <http://www.w3.org/2002/07/owl#> .',
    '@prefix rdf:  <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .',
    '@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .',
    '@prefix schema: <https://schema.org/> .',
    '@prefix skos: <http://www.w3.org/2004/02/skos/core#> .',
    '@prefix xsd:  <http://www.w3.org/2001/XMLSchema#> .',
    ...extra,
].join('\n'));

const sorted = ((set) => [...set].sort());

/**
 * The ontology.
 *
 * @param {object} model - From `openModel`
 * @returns {string} Turtle
 */
export function genOntology(model) {
    const { raw } = model;
    const { classIri, vocabularies, properties, omc } = declarations(model);
    const out = [
        '# GENERATED from model.json. Do not edit.',
        prefixes(model),
        '',
        block(`<${raw.line.rdf.ontology}>`, [
            ['rdf:type', 'owl:Ontology'],
            ['rdfs:label', lit(`Ontology for Media Creation ${raw.line.label}`)],
            ['owl:versionIRI', `<${raw.line.rdf.versionIRI}>`],
            ['owl:versionInfo', str(raw.line.rdf.versionInfo)],
        ]),
        '# --- classes ---',
    ];
    Object.entries(raw.classes).forEach(([id, c]) => {
        if (c.kind === 'mixin') return;
        out.push(block(classIri(id), [
            ['rdf:type', 'owl:Class'],
            c.is_a && ['rdfs:subClassOf', classIri(c.is_a)],
            ['rdfs:label', lit(model.label(id))],
            model.term(id).definition && ['skos:definition', lit(model.term(id).definition)],
            c.status === 'deprecated' && ['owl:deprecated', 'true'],
            ['rdfs:isDefinedBy', `<${raw.line.rdf.ontology}>`],
        ]));
    });
    if (vocabularies.size) {
        out.push(block(omc('VocabularyTerm'), [
            ['rdf:type', 'owl:Class'],
            ['rdfs:subClassOf', 'skos:Concept'],
            ['rdfs:label', lit('Vocabulary Term')],
            ['skos:definition', lit('A value of one of OMC\'s Controlled Vocabularies.')],
        ]));
    }

    out.push('# --- properties ---');
    [...properties.values()].sort((a, b) => a.name.localeCompare(b.name)).forEach((one) => {
        // A datatype property's range: its datatype, or the union of several (OWL 2 DataUnionOf).
        let range = null;
        if (!one.object && one.datatypes.size === 1) range = sorted(one.datatypes)[0];
        if (!one.object && one.datatypes.size > 1) range = `[ rdf:type rdfs:Datatype ; owl:unionOf ${list(sorted(one.datatypes))} ]`;
        out.push(block(omc(one.name), [
            ['rdf:type', one.object ? 'owl:ObjectProperty' : 'owl:DatatypeProperty'],
            one.subPropertyOf && ['rdfs:subPropertyOf', one.subPropertyOf],
            one.domains.size && ['schema:domainIncludes', sorted(one.domains).join(', ')],
            one.ranges.size && ['schema:rangeIncludes', sorted(one.ranges).join(', ')],
            range && ['rdfs:range', range],
            ['rdfs:label', lit(sorted(one.labels)[0] ?? one.name)],
            one.definitions.size && ['skos:definition', lit(sorted(one.definitions)[0])],
            one.inverseOf.size && ['owl:inverseOf', sorted(one.inverseOf).join(', ')],
            one.deprecated && ['owl:deprecated', 'true'],
        ]));
    });

    out.push('# --- controlled vocabularies ---');
    vocabularies.forEach((vocabulary) => {
        out.push(block(omc(vocabulary.name), [
            ['rdf:type', 'owl:Class'],
            ['rdfs:subClassOf', omc('VocabularyTerm')],
            ['rdfs:label', lit(model.label(vocabulary.id))],
        ]));
        out.push(block(vocabulary.scheme, [
            ['rdf:type', 'skos:ConceptScheme'],
            ['rdfs:label', lit(model.label(vocabulary.id))],
            model.term(vocabulary.id).definition && ['skos:definition', lit(model.term(vocabulary.id).definition)],
        ]));
        vocabulary.values.forEach((value) => {
            const broader = value.broader && vocabulary.values.find((other) => other.term === value.broader);
            out.push(block(value.iri, [
                ['rdf:type', `skos:Concept, ${omc(vocabulary.name)}`],
                ['skos:inScheme', vocabulary.scheme],
                ['skos:notation', str(value.notation)],
                ['skos:prefLabel', lit(model.label(value.term))],
                model.term(value.term)?.definition && ['skos:definition', lit(model.term(value.term).definition)],
                broader && ['skos:broader', broader.iri],
            ]));
        });
    });
    return out.join('\n');
}

/**
 * The SHACL shapes.
 *
 * @param {object} model - From `openModel`
 * @returns {string} Turtle
 */
export function genShapes(model) {
    const { raw } = model;
    const { classIri, properties, omc } = declarations(model);
    const out = [
        '# GENERATED from model.json. Do not edit.',
        '# Validate with the ontology loaded alongside the data and no inference first.',
        prefixes(model, ['@prefix sh:   <http://www.w3.org/ns/shacl#> .']),
        '',
    ];
    /** A class, or any of several, as a SHACL constraint. */
    const anyClass = ((iris) => (iris.length === 1 ? ['sh:class', iris[0]] : ['sh:or', list(iris.map((iri) => `[ sh:class ${iri} ]`))]));
    // An Entity is often known here only by reference, untyped in this graph: that passes.
    const untyped = '[ sh:not [ sh:property [ sh:path rdf:type ; sh:minCount 1 ] ] ]';
    const subclassOnlyIds = new Set(Object.keys(raw.classes).filter((id) => model.selectionRoot(id) === id)
        .flatMap((id) => model.subclassOnlyRows(id).map((row) => row.property)));

    out.push('# --- where each property may be used, and what it points at ---');
    [...properties.values()].filter((one) => !one.generic).sort((a, b) => a.name.localeCompare(b.name)).forEach((one) => {
        const path = omc(one.name);
        const value = [['sh:path', path]];
        const classRanges = sorted(one.ranges).filter((iri) => !one.vocabulary || iri !== omc(one.vocabulary.name));
        if (one.object && classRanges.length && one.entityRange) {
            value.push(['sh:or', list([...classRanges.map((iri) => `[ sh:class ${iri} ]`), untyped])]);
        } else if (one.object && classRanges.length) {
            value.push(anyClass(classRanges));
        } else if (!one.object && one.datatypes.size === 1) {
            value.push(['sh:datatype', sorted(one.datatypes)[0]]);
        } else if (!one.object && one.datatypes.size > 1) {
            value.push(['sh:or', list(sorted(one.datatypes).map((iri) => `[ sh:datatype ${iri} ]`))]);
        }
        if (one.minimum !== undefined) value.push(['sh:minInclusive', one.minimum]);
        if (one.maximum !== undefined) value.push(['sh:maxInclusive', one.maximum]);
        const shapes = [`[ ${value.map(([k, v]) => `${k} ${v}`).join(' ; ')} ]`];
        if (one.vocabulary) {
            // A closed vocabulary is an error outside it; a suggested one is advice.
            shapes.push(`[ sh:path ${path} ; sh:in ${list(one.vocabulary.values.map((v) => v.iri))} ; `
                + `sh:severity ${one.vocabulary.strictness === 'closed' ? 'sh:Violation' : 'sh:Info'} ; `
                + `sh:message ${lit(`Not a value of ${model.label(one.vocabulary.id)}`)} ]`);
        }
        // Where it may be used. A property only some Subclasses have, used where its value selects
        // another, is a warning (the default severities); anywhere else, a violation.
        const domains = sorted(one.domains);
        const subclassOnly = one.ids.size > 0 && [...one.ids].every((id) => subclassOnlyIds.has(id));
        if (domains.length) {
            out.push(block(omc(`${one.name}UsageShape`), [
                ['rdf:type', 'sh:NodeShape'],
                ['sh:targetSubjectsOf', path],
                anyClass(domains),
                subclassOnly && ['sh:severity', 'sh:Warning'],
                ['sh:message', lit(`${path} is used on something it is not for`)],
            ]));
        }
        // What it points at.
        out.push(block(omc(`${one.name}ValueShape`), [
            ['rdf:type', 'sh:NodeShape'],
            ['sh:targetSubjectsOf', path],
            ...shapes.map((shape) => ['sh:property', shape]),
            one.deprecated && ['sh:deprecated', 'true'],
        ]));
    });

    // The RDF names of the edges a class holds, here or above, so a closed shape lets them through.
    const heldEdges = ((classId) => {
        const lineage = [classId, ...model.ancestors(classId)];
        return model.edgeEnds().filter(({ end, holder }) => end.rdf && end.placement === 'edges' && lineage.includes(holder))
            .map(({ end }) => omc(end.rdfName));
    });
    /** Every property a class's own rows and edges give it, by RDF name. */
    const allowedOn = ((classId, rows) => [...new Set([
        ...rows.filter((row) => !model.selectorVocabulary(row.property)).map((row) => omc(model.rdfPropertyName(row.property))),
        ...heldEdges(classId),
    ])]);

    out.push('# --- cardinality, and the keys a closed class does not have ---');
    Object.entries(raw.classes).forEach(([id, c]) => {
        if (c.kind === 'mixin') return;
        const counts = model.ownRows(id).filter((row) => !model.selectorVocabulary(row.property) && (row.min > 0 || row.max !== null))
            .map((row) => {
                const parts = [`sh:path omc:${model.rdfPropertyName(row.property)}`];
                if (row.min > 0) parts.push(`sh:minCount ${row.min}`);
                if (row.max !== null) parts.push(`sh:maxCount ${row.max}`);
                return `[ ${parts.join(' ; ')} ]`;
            });
        // A closed class with Subclasses is checked by the Subclass table below.
        const closed = c.closed && !model.selectionRoot(id) && !model.subclasses(id).length;
        if (!counts.length && !closed) return;
        out.push(block(omc(`${model.className(id)}Shape`), [
            ['rdf:type', 'sh:NodeShape'],
            ['sh:targetClass', classIri(id)],
            ...counts.map((shape) => ['sh:property', shape]),
            closed && ['sh:closed', 'true'],
            closed && ['sh:ignoredProperties', list(['rdf:type', ...allowedOn(id, model.allRows(id))])],
        ]));
    });

    out.push('# --- the Subclass table ---');
    model.subclassTable().filter((entry) => entry.generic).forEach((entry) => {
        const subs = model.descendants(entry.class);
        out.push(block(omc(`${model.className(entry.class)}GenericShape`), [
            ['rdf:type', 'sh:NodeShape'],
            ['sh:targetClass', classIri(entry.class)],
            ['sh:severity', 'sh:Info'],
            ['sh:message', lit(`${model.label(entry.class)} is generic: consider ${subs.map((sub) => model.label(sub)).join(', ')}`)],
            ['sh:or', list(subs.map((sub) => `[ sh:class ${classIri(sub)} ]`))],
        ]));
    });
    // A shape targets a class's Subclasses too, so each lets them through with sh:or.
    model.subclassTable().forEach((entry) => {
        const allowed = allowedOn(entry.class, entry.rows);
        const closed = `[ sh:closed true ; sh:ignoredProperties ${list(['rdf:type', ...allowed])} ]`;
        const subs = model.descendants(entry.class).map((sub) => `[ sh:class ${classIri(sub)} ]`);
        out.push(block(omc(`${model.className(entry.class)}AllowedShape`), [
            ['rdf:type', 'sh:NodeShape'],
            ['sh:targetClass', classIri(entry.class)],
            ['sh:severity', 'sh:Warning'],
            ['sh:message', lit(`A property that is not allowed on ${model.label(entry.class)}`)],
            subs.length ? ['sh:or', list([...subs, closed])] : ['sh:node', closed],
        ]));
    });
    return out.join('\n');
}
