/**
 * Dry run of the v3.0 seed end to end: seed a model.json from the published schema and the
 * vocabulary, check it, generate the JSON Schema from it, and compare that with the published one,
 * key by key and on every published example; and generate omc-util's per-Entity generalConfig facts
 * and compare them with the ones omc-util hand-writes, which seeded them. Writes only into the output
 * folder.
 *
 *     node tools/model/seed-parity.mjs <OMC-JSON folder> [vocab dump folder] [output folder] [--docs <Model folder>]
 *
 * With `--docs`, the OMC model documents (`Model/ML_Ontology_*.md`) are laid over the seed, and win
 * (`seed/applyDocs.js`); what they changed and what could not be placed is written to DOCS.md.
 *
 * The OMC-JSON folder holds `OMC-JSON-v3.0.schema.json` and `Examples/`. The vocabulary comes from
 * the files `tools/model/dump-vocab.mjs` writes. The edges come from edge records in the shape of the
 * `vocab_edges` collections, `vocab-edges.json` in the same folder; no tool writes it, and a folder
 * without it seeds no edges. Defaults: `.scratchpad/`, and
 * `.scratchpad/seed-v3.0/` for the output (model.json, the generated schema, the subclass table, the generalConfig facts, and REPORT.md).
 */

import {
    existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync,
} from 'node:fs';
import { join, relative } from 'node:path';

import Ajv2019 from 'ajv/dist/2019.js';
import addFormats from 'ajv-formats';
import { omcTemplate } from 'omc-util';

import { checkModel } from '../../src/model/check.js';
import { openModel } from '../../src/model/openModel.js';
import { applyDocs } from '../../src/model/seed/applyDocs.js';
import { assemble } from '../../src/model/seed/assemble.js';
import { V3_0_CORRECTIONS, applyCorrections } from '../../src/model/seed/corrections.js';
import { matchTerms } from '../../src/model/seed/matchTerms.js';
import { seedPresentation, swatchOf } from '../../src/model/seed/presentation.js';
import { readDocs } from '../../src/model/seed/readDocs.js';
import { readSchema } from '../../src/model/seed/readSchema.js';
import { seedEdges } from '../../src/model/seed/seedEdges.js';
import {
    genGeneralConfig, genJsonSchema, genSubclassTable, openJson,
} from '../../src/model/serializations/json/index.js';
import { edgeParity, parity } from '../../src/model/serializations/json/parity.js';
import { pointerAt } from '../../src/model/serializations/json/schema.js';
import { isLocal } from '../../src/model/terms.js';
import { KNOWN_VIEWS } from '../../src/vocabulary/views.js';

const ROOT_ENTITY = 'mlv:c-000552';
const EDGES = '#/$defs/core/properties/edges';

const argv = process.argv.slice(2);
const docsAt = argv.indexOf('--docs');
const docsDir = docsAt >= 0 ? argv[docsAt + 1] : null;
const [omcJson, vocabDir = '.scratchpad', outDir = '.scratchpad/seed-v3.0'] = argv.filter((_, at) => docsAt < 0 || (at !== docsAt && at !== docsAt + 1));
if (!omcJson) {
    console.error('usage: node tools/model/seed-parity.mjs <OMC-JSON folder> [vocab dump folder] [output folder] [--docs <Model folder>]');
    process.exit(1);
}
const readJson = ((file) => JSON.parse(readFileSync(file, 'utf8')));
const json = ((value) => `${JSON.stringify(value, null, 2)}\n`);
mkdirSync(outDir, { recursive: true });

const published = readJson(join(omcJson, 'OMC-JSON-v3.0.schema.json'));
const terms = readJson(join(vocabDir, 'vocab-terms.json'));
const structure = readJson(join(vocabDir, 'vocab-view-trees.json'))[KNOWN_VIEWS.entityStructure];
const edgeFile = join(vocabDir, 'vocab-edges.json');
const edgeRecords = existsSync(edgeFile) ? readJson(edgeFile).edges : [];

// ---- seed ----
// v3.0 as decided it should have been written: the corrections, each listed with its reason.
const corrected = applyCorrections(readSchema(published), V3_0_CORRECTIONS);
const { read } = corrected;
const matched = matchTerms(read, terms, structure);
// Only a top-level definition that a row reaches under its own name stays a $ref target.
const rowKeys = new Set(read.classes.flatMap((cls) => cls.rows.map((row) => row.key)));
const layout = {
    reference: read.layout.reference,
    rootEntity: '#/$defs/core/properties/rootEntity',
    entityMap: '#/$defs/core/properties/entityMap',
    edges: EDGES,
    classes: read.layout.classes,
    properties: Object.fromEntries(Object.entries(read.layout.properties)
        .filter(([name, pointer]) => rowKeys.has(name) && pointer.endsWith(`/properties/${name}`) && pointer.split('/').length === 5)),
};
const version = {
    id: 'v3.0',
    label: 'OMC v3.0',
    forkedFrom: null,
    frozen: false,
    json: { schemaVersion: 'https://movielabs.com/omc/json/schema/v3.0', layout, dottedValues: true },
    rdf: {
        namespace: 'https://movielabs.com/omc/rdf/schema#',
        vocabularyBase: 'https://movielabs.com/omc/rdf/vocab/',
        ontology: 'https://movielabs.com/omc/rdf/schema',
        versionIRI: 'https://movielabs.com/omc/rdf/schema/v3.0',
        versionInfo: '3.0',
    },
};
const assembled = assemble(read, matched, version, ROOT_ENTITY);
let { raw } = assembled;
const { decisions } = assembled;
decisions.unshift(...corrected.decisions);
// A reference holds what v3.0's reference definition holds: the root Entity's row with that key.
const referenceKey = Object.keys(pointerAt(published, read.layout.reference)?.properties ?? {})[0];
const seededJson = openJson(openModel(raw));
raw.version.json.referenceProperty = raw.classes[ROOT_ENTITY].properties.map((row) => row.property)
    .find((id) => seededJson.jsonKey(id) === referenceKey);
const seededEdges = seedEdges(edgeRecords, openModel(raw));
raw.edges = seededEdges.edges;
raw.verbs = seededEdges.verbs;
Object.assign(raw.terms, seededEdges.terms);
decisions.push(...seededEdges.decisions);
// The groups, header colours and merge keys omc-util hand-writes for each Entity today.
const schemaVersion = version.json.schemaVersion;
const omcConfig = Object.fromEntries(omcTemplate.allEntityTypes({ schemaVersion }).map((entityType) => [entityType, {
    group: omcTemplate.schemaGroup({ schemaVersion, entityType }),
    color: omcTemplate.presentation({ schemaVersion, entityType })?.header?.backgroundColor,
    mergeKey: omcTemplate.mergeKey({ schemaVersion, entityType }),
}]));
decisions.push(...seedPresentation(raw, read, omcConfig));
if (docsDir) {
    const documents = Object.fromEntries(readdirSync(docsDir).filter((name) => /^ML_Ontology.*\.md$/.test(name))
        .map((name) => [name, readFileSync(join(docsDir, name), 'utf8')]));
    const laid = applyDocs(raw, readDocs(documents));
    ({ raw } = laid);
    const byKind = ((applied) => Object.entries(laid.changes.filter((one) => one.applied === applied)
        .reduce((counts, one) => ({ ...counts, [one.kind]: (counts[one.kind] ?? 0) + 1 }), {})).map(([kind, count]) => `${count} ${kind}`).join(', ') || 'none');
    const lines = [
        '# The OMC model documents, laid over the seed',
        '',
        `GENERATED by tools/model/seed-parity.mjs from ${Object.keys(documents).length} documents in ${docsDir}. The documents win.`,
        '',
        `- **Applied:** ${byKind(true)}.`,
        `- **Not placed:** ${byKind(false)}.`,
        '',
        ...['class', 'subset', 'row', 'verb', 'edge'].flatMap((kind) => {
            const mine = laid.changes.filter((one) => one.kind === kind);
            if (!mine.length) return [];
            return [`## ${kind}`, '', '### Not placed', '', ...mine.filter((one) => !one.applied).map((one) => `- ${one.where}: ${one.message}`), '',
                '### Applied', '', ...mine.filter((one) => one.applied).map((one) => `- ${one.where}: ${one.message}`), ''];
        }),
    ];
    writeFileSync(join(outDir, 'DOCS.md'), `${lines.join('\n')}\n`);
    console.log(`docs: applied ${byKind(true)}; not placed ${byKind(false)}`);
}
writeFileSync(join(outDir, 'v3.0.model.json'), json(raw));

const out = [];
const say = ((text = '') => out.push(text));
/** The outcome of each stage, written at the top once every stage has run. */
const summary = [];
const counts = Object.fromEntries(['terms', 'classes', 'vocabularies'].map((key) => [key, Object.keys(raw[key]).length]));
// A property is a term some class's row uses; a property record is optional.
counts.properties = new Set(Object.values(raw.classes).flatMap((c) => c.properties.map((row) => row.property))).size;
const locals = Object.keys(raw.terms).filter(isLocal).length;
say('# Seeding v3.0: model check and parity');
say();
say('GENERATED by tools/model/seed-parity.mjs, a dry run. Nothing was written to the vocabulary or the model store.');
say();
say(`The seeded model.json holds ${counts.terms} terms (${locals} of them local terms), ${counts.classes} classes, ${counts.properties} properties and ${counts.vocabularies} Controlled Vocabularies.`);

// ---- model check ----
const model = openModel(raw);
const findings = checkModel(model);
const bySeverity = ((severity) => findings.filter((f) => f.severity === severity));
say();
say('## The model check');
say();
say(`${bySeverity('error').length} errors, ${bySeverity('warning').length} warnings, ${bySeverity('release').length} for the release cut (terms and edges not yet settled).`);
summary.push(`- **Model check:** ${bySeverity('error').length} errors, ${bySeverity('warning').length} warnings.`);
say();
bySeverity('error').forEach((f) => say(`- **error** ${f.where}: ${f.message}`));

// ---- generate ----
let generated = null;
try {
    generated = genJsonSchema(model);
    writeFileSync(join(outDir, 'v3.0.generated.schema.json'), json(generated));
    writeFileSync(join(outDir, 'v3.0.subclasses.json'), json(genSubclassTable(model)));
} catch (err) {
    say();
    say(`The generator failed: ${err.message}`);
}

const ajvFor = ((strict) => {
    const ajv = new Ajv2019({ allErrors: true, strict, allowUnionTypes: true });
    addFormats(ajv);
    if (strict) ['x-controlledValues', 'x-controlledSubtypes'].forEach((keyword) => ajv.addKeyword({ keyword, schemaType: 'array' }));
    return ajv;
});

if (generated) {
    let validateGenerated = null;
    say();
    say('## The generated schema');
    say();
    try {
        validateGenerated = ajvFor(true).compile(generated);
        say('It compiles under Ajv in strict mode.');
        summary.push('- **Generated schema:** compiles under Ajv in strict mode.');
    } catch (err) {
        say(`It does not compile: ${err.message}`);
    }

    // ---- key by key ----
    const differences = parity(published, generated);
    writeFileSync(join(outDir, 'parity.json'), json(differences));
    const kinds = ['missing', 'extra', 'differs'].map((kind) => [kind, differences.filter((d) => d.kind === kind)]);
    /** Differences already decided, each with the decision that settles it. */
    const correctedKeys = new Set(V3_0_CORRECTIONS.map((one) => `${one.class[0].toLowerCase()}${one.class.slice(1)}Type`));
    // The one decision that can change an example's verdict, which the examples below are rewritten by.
    const EDGE_ARRAYS = {
        because: 'every intrinsic edge is an array, its cardinality set by maxItems; v3.0 writing one as a single object is a bug',
        is: ((d) => d.fields.join() === 'array' && d.published.edge && !d.published.array && d.generated.array),
    };
    const DECIDED = [
        {
            because: 'a correction to v3.0 (seed/corrections.js)',
            is: ((d) => d.fields.join() === 'values' && correctedKeys.has(d.path.split('.').pop())),
        },
        {
            because: 'every optional property accepts null',
            is: ((d) => d.fields.join() === 'nullable' && d.published.min === 0 && !d.published.nullable),
        },
        EDGE_ARRAYS,
        {
            because: 'a Type field lists its own class and every Subclass, even with no Subclasses yet',
            is: ((d) => d.fields.join() === 'values' && /Type$/.test(d.path) && d.published.values === undefined),
        },
    ];
    const decisionFor = ((d) => DECIDED.find((rule) => rule.is(d)) ?? null);
    const open = kinds[2][1].filter((d) => !decisionFor(d));
    // The keys whose decided difference can change an example's verdict.
    const decidedKeys = new Set(kinds[2][1].filter((d) => decisionFor(d) === EDGE_ARRAYS).map((d) => d.path.split('.').pop()));
    /** A copy of a document with each single edge at a decided key made an array of one. */
    const asDecided = ((value, key = null) => {
        if (Array.isArray(value)) return value.map((one) => asDecided(one));
        if (!value || typeof value !== 'object') return value;
        if (key && decidedKeys.has(key)) return [asDecided(value)];
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, asDecided(v, k)]));
    });

    // ---- examples ----
    const validatePublished = ajvFor(false).compile(published);
    const examples = [];
    const collect = ((dir) => readdirSync(dir).forEach((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) collect(path);
        else if (name.endsWith('.json')) examples.push(path);
    }));
    collect(join(omcJson, 'Examples'));
    if (validateGenerated) {
        const verdicts = examples.map((file) => {
            let doc;
            try {
                doc = readJson(file);
            } catch {
                return { file, unreadable: true };
            }
            const was = validatePublished(doc);
            const is = validateGenerated(doc);
            const errors = is ? [] : validateGenerated.errors.filter((e) => e.instancePath).slice(0, 3);
            // Explained when the document, rewritten as the decision says (a single edge made an
            // array of one), is valid.
            const explained = !is && validateGenerated(asDecided(doc));
            return { file, was, is, explained, errors };
        });
        const agree = verdicts.filter((v) => !v.unreadable && v.was === v.is);
        const disagree = verdicts.filter((v) => !v.unreadable && v.was !== v.is);
        const explained = disagree.filter((v) => v.explained);
        say();
        say(`### The ${examples.length} published examples`);
        say();
        say(`${agree.length} get the same verdict from both schemas (${agree.filter((v) => v.is).length} valid, ${agree.filter((v) => !v.is).length} invalid). ${verdicts.filter((v) => v.unreadable).length} could not be read as JSON.`);
        summary.push(`- **Examples:** ${agree.length} of ${examples.length} get the published schema's verdict; ${explained.length} more differ only where a decision changed the rule, and ${disagree.length - explained.length} are open.`);
        if (disagree.length) {
            say();
            say('| Example | Published | Generated | Decided | First reasons |');
            say('|---|---|---|---|---|');
            disagree.forEach((v) => say(`| ${relative(omcJson, v.file).replaceAll('\\', '/')} | ${v.was ? 'valid' : 'invalid'} | ${v.is ? 'valid' : 'invalid'} | ${v.explained ? 'yes' : 'no'} | ${v.errors.map((e) => `\`${e.instancePath || '/'}\` ${e.message}`).join('; ')} |`));
        }
    }

    say();
    say('### Key by key');
    say();
    say(`${kinds.map(([kind, list]) => `${list.length} ${kind}`).join(', ')}. Missing means the published schema has the path and the generated one does not; extra, the reverse. \`edges\` is compared verb by verb below.`);
    // Group "differs" by which fields differ, so one cause reads as one line.
    const byFields = new Map();
    kinds[2][1].forEach((d) => {
        const key = d.fields.join(', ');
        if (!byFields.has(key)) byFields.set(key, []);
        byFields.get(key).push(d);
    });
    say();
    say('| Differs in | Paths | Decided | Examples (published → generated) |');
    say('|---|---|---|---|');
    [...byFields].sort((a, b) => b[1].length - a[1].length).forEach(([fields, list]) => {
        const show = list.slice(0, 3).map((d) => `\`${d.path}\` ${d.fields.map((f) => `${f} ${JSON.stringify(d.published[f])} → ${JSON.stringify(d.generated[f])}`).join(', ')}`);
        const rules = [...new Set(list.map((d) => decisionFor(d)?.because ?? 'open'))];
        say(`| ${fields} | ${list.length} | ${rules.join('; ')} | ${show.join('<br>')} |`);
    });
    if (open.length) {
        say();
        say('Every difference not already decided:');
        say();
        open.forEach((d) => say(`- \`${d.path}\`: ${d.fields.map((f) => `${f} ${JSON.stringify(d.published[f])} → ${JSON.stringify(d.generated[f])}`).join(', ')}`));
    }
    summary.push(`- **Key by key:** ${kinds.map(([kind, list]) => `${list.length} ${kind}`).join(', ')}; of the differences, ${kinds[2][1].length - open.length} are decided and ${open.length} are open.`);
    ['missing', 'extra'].forEach((kind) => {
        const list = differences.filter((d) => d.kind === kind);
        if (!list.length) return;
        say();
        say(`#### ${kind[0].toUpperCase()}${kind.slice(1)} (${list.length})`);
        say();
        say(list.map((d) => `\`${d.path}\``).join(', '));
    });

    // ---- edges ----
    const edgeDifferences = edgeParity(published, generated, EDGES);
    const verbCount = Object.keys(generated.$defs?.core?.properties?.edges?.properties ?? {}).length;
    say();
    say('### The edges object');
    say();
    say(`${raw.edges.length} edges seeded from ${edgeRecords.length} edge records. The generated edges object has ${verbCount} verbs; ${edgeDifferences.length} verbs differ from v3.0 in the Entity types they reach.`);
    if (edgeDifferences.length) {
        say();
        say('| Verb | In v3.0 | Generated | Types only in v3.0 | Types only generated |');
        say('|---|---|---|---|---|');
        edgeDifferences.forEach((d) => say(`| ${d.verb} | ${d.published ? 'yes' : 'no'} | ${d.generated ? 'yes' : 'no'} | ${d.missing.join(', ')} | ${d.extra.join(', ')} |`));
    }
    summary.push(`- **Edges:** ${raw.edges.length} seeded; ${edgeDifferences.length} verbs reach different Entity types from v3.0.`);
}

// ---- omc-util's generalConfig ----
const generalConfig = genGeneralConfig(model);
writeFileSync(join(outDir, 'v3.0.generalConfig.json'), json(generalConfig));
const configRows = [...new Set([...Object.keys(omcConfig), ...Object.keys(generalConfig)])].sort().map((entityType) => {
    const was = omcConfig[entityType];
    const now = generalConfig[entityType];
    const differs = [
        !was && 'only generated',
        !now && 'only in omc-util',
        was && now && was.group !== now.group && `group ${was.group} → ${now.group ?? 'none'}`,
        was && now && was.mergeKey.join() !== now.mergeKey.join() && `merge key ${was.mergeKey.join(', ') || 'none'} → ${now.mergeKey.join(', ') || 'none'}`,
        was && now && (was.color ? swatchOf(was.color) : undefined) !== now.color && `colour ${was.color ?? 'none'} → ${now.color ?? 'none'}`,
    ].filter(Boolean);
    return { entityType, differs };
});
const configDiffer = configRows.filter((row) => row.differs.length);
say();
say('## omc-util\'s generalConfig');
say();
say(`Generated for ${Object.keys(generalConfig).length} Entities (\`v3.0.generalConfig.json\`); omc-util hand-writes ${Object.keys(omcConfig).length}. `
    + `${configRows.length - configDiffer.length} agree on group, merge key and colour.`);
if (configDiffer.length) {
    say();
    say('| entityType | Differs |');
    say('|---|---|');
    configDiffer.forEach((row) => say(`| ${row.entityType} | ${row.differs.join('; ')} |`));
}
summary.push(`- **generalConfig:** ${configRows.length - configDiffer.length} of ${configRows.length} Entities agree with omc-util; ${configDiffer.length} differ.`);

// ---- decisions ----
say();
say('## What the seed decided, to settle');
say();
const byKind = new Map();
decisions.forEach((d) => {
    if (!byKind.has(d.kind)) byKind.set(d.kind, []);
    byKind.get(d.kind).push(d);
});
byKind.forEach((list, kind) => {
    say(`### ${kind} (${list.length})`);
    say();
    list.forEach((d) => say(`- ${d.where}: ${d.message}`));
    say();
});
say('## Warnings from the model check');
say();
bySeverity('warning').forEach((f) => say(`- ${f.where}: ${f.message}`));

summary.push(`- **To settle:** ${[...byKind].map(([kind, list]) => `${list.length} ${kind}`).join(', ')}.`);
out.splice(5, 0, '', '## Summary', '', ...summary);
writeFileSync(join(outDir, 'REPORT.md'), `${out.join('\n')}\n`);
console.log(`wrote ${outDir}: ${counts.classes} classes, ${counts.properties} properties, ${bySeverity('error').length} model errors`);
