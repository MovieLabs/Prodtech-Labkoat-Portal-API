/**
 * What a Build can write, and where by default. Each output is a file, or a folder of files where its
 * path ends in `/`; a path is relative to the model repository and says `{version}` where the Version's
 * id goes. A Version moves an output, or leaves it out, in its record's `build.paths`, so the layout is
 * settings rather than code.
 *
 * A `publication` output is written only by a publication Build: it lands where consumers read, so a
 * test of any Version must never overwrite it.
 *
 * @module model/build/outputs
 */

import { TABLE_VIEWS, openDocs } from '../serializations/docs/openDocs.js';
import { genGeneralConfig } from '../serializations/json/generalConfig.js';
import { genJsonSchema, genSubclassTable } from '../serializations/json/schema.js';
import { genOntology, genShapes } from '../serializations/rdf/ontology.js';
import { SECTION, toSnapshot } from '../store/records.js';

import { genEdgeRows } from './edgeRows.js';

/** JSON as the repository keeps it: two spaces, a newline at the end. */
const json = ((value) => `${JSON.stringify(value, null, 2)}\n`);

/**
 * What a document cites, for the docs resolver: each term's name, definition and status, the model's
 * and its Dictionaries' alike, and each Table a term has, by term id and then view, as the Doc Editor
 * is served them.
 *
 * @param {object} model
 * @param {Object<string, {label: string, definition: string, status?: string}>} docTerms - The
 *   Dictionaries' terms the model does not name
 * @returns {{terms: Object<string, {label: string, definition: string, status: string|null}>, tables: Object<string, Object<string, {caption: string, markdown: string}>>}}
 */
const docsTables = ((model, docTerms) => {
    const docs = openDocs(model);
    const { raw } = model;
    const byTerm = {};
    Object.entries(TABLE_VIEWS).forEach(([view, kind]) => Object.keys(raw[SECTION[kind]]).forEach((id) => {
        byTerm[id] = { ...byTerm[id], [view]: docs.tableFor(view, id) };
    }));
    const entry = ((label, term) => ({ label, definition: term.definition ?? '', status: term.status ?? null }));
    const terms = {
        ...Object.fromEntries(Object.entries(docTerms).map(([id, term]) => [id, entry(term.label, term)])),
        ...Object.fromEntries(Object.keys(raw.terms).map((id) => [id, entry(model.label(id), raw.terms[id])])),
    };
    return {
        terms: Object.fromEntries(Object.keys(terms).sort().map((id) => [id, terms[id]])),
        tables: Object.fromEntries(Object.keys(byTerm).sort().map((id) => [id, byTerm[id]])),
    };
});

/**
 * The Build's report: what the model check says, so a test Build says why it would not publish.
 *
 * @param {object} context
 * @returns {string}
 */
const report = (({
    version, kind, findings, refusals,
}) => {
    const of = ((severity) => findings.filter((f) => f.severity === severity));
    const lines = ((list) => list.map((f) => `- ${f.layer ? `[${f.layer}] ` : ''}${f.where}: ${f.message}`));
    return [
        `# Build of ${version.label} (${version.id})`,
        '',
        `A ${kind} Build. ${of('error').length} errors, ${of('warning').length} warnings, ${of('release').length} not yet published.`,
        ...(refusals.length ? ['', '## Why it would not publish', '', ...refusals.map((one) => `- ${one}`)] : []),
        ...[['error', 'Errors'], ['warning', 'Warnings'], ['release', 'Not yet published']]
            .flatMap(([severity, title]) => (of(severity).length ? ['', `## ${title}`, '', ...lines(of(severity))] : [])),
        '',
    ].join('\n');
});

/**
 * Every output, in the order a Build lists them.
 *
 * @type {Array<{id: string, label: string, path: string, publication?: boolean, make: function(object): (string|Object<string, string>)}>}
 */
export const OUTPUTS = [
    {
        id: 'records', label: 'The Version\'s records (snapshot)', path: 'snapshot/meta-model/{version}/', make: (({ records }) => toSnapshot(records)),
    },
    {
        id: 'model', label: 'model.json', path: 'build/{version}/model.json', make: (({ raw }) => json(raw)),
    },
    {
        id: 'jsonSchema', label: 'JSON Schema', path: 'build/{version}/json/OMC-JSON-{version}.schema.json', make: (({ model }) => json(genJsonSchema(model))),
    },
    {
        id: 'subclassTable', label: 'Subclass table', path: 'build/{version}/json/subclass-table.json', make: (({ model }) => json(genSubclassTable(model))),
    },
    {
        id: 'generalConfig', label: 'generalConfig', path: 'build/{version}/json/generalConfig.json', make: (({ model }) => json(genGeneralConfig(model))),
    },
    {
        id: 'ontology', label: 'RDF ontology', path: 'build/{version}/rdf/omc-ontology.ttl', make: (({ model }) => genOntology(model)),
    },
    {
        id: 'shapes', label: 'SHACL shapes', path: 'build/{version}/rdf/omc-shapes.ttl', make: (({ model }) => genShapes(model)),
    },
    {
        id: 'edges', label: 'Edge document (omc-util)', path: 'build/{version}/omc-edges.json', make: (({ model }) => json(genEdgeRows(model).document)),
    },
    {
        id: 'docsTables', label: 'Docs tables and term names', path: 'build/{version}/docs/tables.json', make: (({ model, docTerms }) => json(docsTables(model, docTerms))),
    },
    {
        id: 'report', label: 'Build report', path: 'build/{version}/REPORT.md', make: report,
    },
    {
        id: 'publishedSchema', label: 'Published JSON Schema', path: 'OMC-JSON/OMC-JSON-{version}.schema.json', publication: true, make: (({ model }) => json(genJsonSchema(model))),
    },
    {
        id: 'edgeSource', label: 'omc-util\'s edge source', path: 'build/source/omc-edges.json', publication: true, make: (({ model }) => json(genEdgeRows(model).document)),
    },
];

/**
 * Where an output goes for a Version: the Version's own path for it, else the default, with
 * `{version}` filled in; null where the Version leaves it out.
 *
 * @param {object} output
 * @param {object} version - The Version record's body, with its id
 * @returns {string|null}
 */
export function pathOf(output, version) {
    const paths = version.build?.paths ?? {};
    const template = Object.hasOwn(paths, output.id) ? paths[output.id] : output.path;
    return template === null ? null : template.replaceAll('{version}', version.id);
}
