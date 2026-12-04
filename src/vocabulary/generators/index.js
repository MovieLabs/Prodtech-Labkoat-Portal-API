/**
 * The generators, and the one call that runs any of them.
 *
 * A generator turns a resolved view into an artifact for a particular consumer. They live here
 * rather than behind route handlers for three reasons the design settled on: they read Mongo
 * directly rather than through the API layer, they can therefore run from a build script with no
 * service in the path, and a new format is a module rather than a deploy of the gateway's routing.
 *
 * Adding one means adding an entry to `GENERATORS`. Nothing else changes.
 *
 * @module vocabulary/generators
 */

import { dictionaryMap, membershipOf } from '../dictionaries.js';
import { profileFor, profileKindOf, projectionsWithOverrides } from '../exportProfiles.js';
import { resolveView } from '../resolve.js';
import { skosProjectionIndex } from '../store/facetSeeds.js';
import { allTerms, listFacets } from '../store/read.js';

import { toCsv } from './csv.js';
import { toViewJson } from './json.js';
import { toMarkdown } from './markdown.js';
import {
    DICTIONARY_BLOCKS, dictionaryTriples, skosTriples, toJsonLd, toTurtle,
} from './skos.js';
import { toXlsx } from './xlsx.js';

/**
 * @typedef {object} Artifact
 * @property {string|object|Buffer} body
 * @property {string} contentType
 * @property {string} extension
 * @property {string} filename - What the artifact should be saved as, extension included
 * @property {object} [problems] - Anything the generator could not express, stated rather than hidden
 * @property {object} resolution - What the generator ran over, so its problems can be named
 */

/** Path separators, the set Windows refuses, and the quotes that would end a header value early. */
const UNSAFE_IN_FILENAME = /[\\/:*?"'<>|]/g;

/**
 * What an artifact should be called.
 *
 * The **extension** is the generator's to decide and a caller cannot know it — a format that splits
 * its output ships a zip, whatever format was asked for. The browser reads the whole name off
 * `Content-Disposition`.
 *
 * The **stem** is the view's, where it has said. A vocabulary published into another repository is
 * often expected under a particular filename, and deriving one from the identifier meant renaming
 * the view to change it — which cannot be done, because the identifier is minted once and fixed.
 * Unset falls back to the identifier without its prefix, which is what every export was called
 * before a view could name itself.
 *
 * The stem is sanitised whatever is stored: it reaches a response header and somebody's filesystem.
 * Control characters go by code rather than through a character class, because a newline among them
 * would let a stored value inject a second header, and an escape for that range is exactly the kind
 * of thing that survives being written down wrong.
 *
 * @param {object} view
 * @param {string} extension
 * @returns {string}
 */
export function filenameFor(view, extension) {
    const chosen = String(view?.filename ?? '').trim();
    const stem = [...(chosen || String(view?._id ?? 'export').replace(/^view:/, ''))]
        .filter((character) => character.charCodeAt(0) > 31)
        .join('')
        .replace(UNSAFE_IN_FILENAME, '-')
        // A leading dot hides the file on a Unix filesystem, and a trailing dot or space is dropped
        // silently by Windows — so the name written would not be the name that was asked for.
        .replace(/^[.\s]+|[.\s]+$/g, '')
        .slice(0, 120);

    return `${stem || 'export'}.${extension}`;
}

/**
 * Every format, by name.
 *
 * `internal` is the resolution itself — the shape this service works in. It is offered because it is
 * occasionally what you want when debugging, and named `internal` rather than `json` precisely so
 * that no consumer mistakes it for a contract. `json` is the shaped document consumers should read.
 *
 * `label` lives here rather than in a client because it is a fact about the format, and a format
 * added to this registry should reach every consumer with no change anywhere else.
 *
 * `run` takes one context — `{ resolution, projections, profile, facets }` — and may be
 * asynchronous. It returns a body, or `{ body, problems }`, and may override `contentType` and
 * `extension` where what it produces is not what the registry entry says (a split export is a zip).
 *
 * @type {Object<string, {label: string, contentType: string, extension: string, run: Function}>}
 */
const GENERATORS = {
    'internal': {
        label: 'Internal (resolution)',
        contentType: 'application/json',
        extension: 'json',
        run: ({ resolution }) => ({
            view: resolution.view,
            status: resolution.status,
            placements: resolution.placements,
            // What `arrange.hide` left out. Only this format carries them: an editor showing what a
            // view publishes has to draw the headings it does not, or there is no way to see what
            // was left out and no way to put it back.
            suppressed: resolution.suppressed,
            // Every term the view reaches, arrangements included — a term carrying `member` is
            // what used to be a separate collection document, so one map holds both.
            terms: Object.fromEntries(resolution.terms),
            problems: resolution.problems,
        }),
    },
    'json': {
        label: 'JSON',
        contentType: 'application/json',
        extension: 'json',
        run: ({ resolution, facets }) => toViewJson(resolution, facets),
    },
    'csv': {
        label: 'CSV',
        contentType: 'text/csv',
        extension: 'csv',
        run: ({ resolution, profile, facets }) => toCsv(resolution, profile, facets),
    },
    'xlsx': {
        label: 'Excel (XLSX)',
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        extension: 'xlsx',
        run: ({ resolution, profile, facets }) => toXlsx(resolution, profile, facets),
    },
    'markdown': {
        label: 'Markdown',
        contentType: 'text/markdown',
        extension: 'md',
        run: ({ resolution, profile, facets }) => toMarkdown(resolution, profile, facets),
    },
    'skos-ttl': {
        label: 'SKOS (Turtle)',
        contentType: 'text/turtle',
        extension: 'ttl',
        run: ({ resolution, projections }) => {
            const { triples, problems } = skosTriples(resolution, projections);
            return { body: toTurtle(triples), problems };
        },
    },
    'skos-jsonld': {
        label: 'SKOS (JSON-LD)',
        contentType: 'application/ld+json',
        extension: 'jsonld',
        run: ({ resolution, projections }) => {
            const { triples, problems } = skosTriples(resolution, projections);
            return { body: toJsonLd(triples), problems };
        },
    },
};

/**
 * What to call a group of formats that share one profile.
 *
 * Named for what the group produces rather than for one of its members: `csv` and `xlsx` are one
 * table in two containers, and calling the pair "CSV" would suggest the workbook is a variation on
 * the file rather than an equal way of holding the same table.
 */
const KIND_LABELS = {
    skos: 'SKOS',
    table: 'Spreadsheet',
    markdown: 'Markdown',
    json: 'JSON',
};

/** The formats this service can produce. */
export const generatorNames = (() => Object.keys(GENERATORS));

/**
 * The formats this service can produce, described.
 *
 * What a client needs to offer a download it has never heard of: what to call it, what it arrives
 * as, and **which profile drives it**. Formats sharing a `kind` share one setup, so a client can
 * group them and offer one way in without knowing which those are — that rule lives here, next to
 * the registry it describes, rather than being restated as a string test in every consumer.
 *
 * @returns {Array<{format: string, label: string, kind: string, kindLabel: string,
 *   contentType: string, extension: string}>}
 */
export const generatorDescriptors = (() => Object.entries(GENERATORS)
    .map(([format, { label, contentType, extension }]) => {
        const kind = profileKindOf(format);
        return {
            format, label, kind, kindLabel: KIND_LABELS[kind] ?? label, contentType, extension,
        };
    }));

/** Whether a name is a format. */
export const isGenerator = ((name) => Object.hasOwn(GENERATORS, name));

/**
 * Resolve a view and run a generator over it.
 *
 * @param {object} params
 * @param {string} params.viewId
 * @param {string} [params.format='json']
 * @param {string[]} [params.status] - Overrides the view's own default
 * @param {string} [params.language]
 * @returns {Promise<Artifact>}
 * @throws {Error} On an unknown view or an unknown format
 */
export async function generate({ viewId, format = 'json', status = null, language }) {
    if (!isGenerator(format)) {
        throw new Error(`No such format: ${format}. Available: ${generatorNames().join(', ')}`);
    }

    const [resolution, facets] = await Promise.all([
        resolveView({ viewId, status, language }),
        listFacets(),
    ]);
    const projections = skosProjectionIndex(facets);

    // **No format refuses a divergent term, SKOS included**, and what comes out is worth knowing.
    // `skos.js` accumulates each term's `broader` across every placement into a set, so a term
    // published as a *concept* in two places comes out with the union of both sets of children,
    // asserted once. A placement where the same term heads a **scheme** does not merge into that:
    // `broaderOf` steps over a scheme, so those children are published as the scheme's
    // `hasTopConcept` instead — two structures, separately, both true.
    //
    // Either way the document is well-formed and nothing is dropped. What SKOS cannot say is that
    // one concept has different children in different places, which is a limitation of the format
    // rather than a fault in the vocabulary — so it is reported and never refused.
    // `problems.divergent` travels out with every format, and `GET /views/:id/problems` says which
    // terms and where.

    const generator = GENERATORS[format];

    // What this view publishes this format as, its own decisions over the built-in defaults. A view
    // that has never been configured gets the defaults, which reproduce what each generator did when
    // its choices were hardcoded.
    const profile = profileFor(resolution.view, format, facets);

    // A generator may be asynchronous — anything that splits its output has to pack a zip — so this
    // is awaited whether or not the one that ran needed it.
    const produced = await generator.run({
        resolution,
        projections: projectionsWithOverrides(projections, profile),
        profile,
        facets,
    });

    // A generator may return a bare body or `{ body, problems }`. Both the resolver's problems and
    // the generator's are carried out to the caller: a view that silently dropped a hundred terms
    // and one that dropped none produce the same-looking document otherwise.
    const body = produced?.body !== undefined ? produced.body : produced;
    const problems = { ...resolution.problems, ...(produced?.problems ?? {}) };

    // A generator may also override what it is calling itself, because a format that splits its
    // output ships a zip rather than the thing that was asked for. The registry entry is the
    // default and stays right for every format that produces one document.
    const contentType = produced?.contentType ?? generator.contentType;
    const extension = produced?.extension ?? generator.extension;

    return {
        body,
        contentType,
        extension,
        filename: filenameFor(resolution.view, extension),
        problems,
        resolution,
    };
}

/** The formats a Dictionary can be exported in, with how each is written. */
const DICTIONARY_FORMATS = {
    'skos-ttl': { contentType: 'text/turtle', extension: 'ttl', write: (triples) => toTurtle(triples, DICTIONARY_BLOCKS) },
    'skos-jsonld': { contentType: 'application/ld+json', extension: 'jsonld', write: (triples) => toJsonLd(triples, DICTIONARY_BLOCKS) },
};

/** The formats a Dictionary can be exported in. */
export const dictionaryFormatNames = (() => Object.keys(DICTIONARY_FORMATS));

/**
 * One Dictionary as SKOS: its members as concepts, the Dictionary and each of its tags as a
 * `skos:Collection`.
 *
 * @param {object} params
 * @param {string} params.dictionary - Its key
 * @param {string} [params.format='skos-ttl']
 * @param {string[]} [params.status] - Only terms with one of these statuses; every term when unset
 * @param {string} [params.language]
 * @returns {Promise<{body: string|object, contentType: string, extension: string, filename: string,
 *   problems: object, count: number}>}
 * @throws {Error} `No such …` for an unknown Dictionary or format
 */
export async function generateDictionary({
    dictionary, format = 'skos-ttl', status = null, language = 'en',
}) {
    const chosen = DICTIONARY_FORMATS[format];
    if (!chosen) throw new Error(`No such format: ${format}. Available: ${dictionaryFormatNames().join(', ')}`);

    const [facets, terms] = await Promise.all([listFacets(), allTerms()]);
    const found = dictionaryMap(facets, language).get(dictionary);
    if (!found) throw new Error(`No such Dictionary: ${dictionary}`);

    const members = terms.filter((term) => membershipOf(term).includes(dictionary)
        && (!status?.length || status.includes(term.status)));
    const tagLabels = new Map((facets.find((facet) => facet.appliesTo === 'tag')?.values ?? [])
        .map((value) => [value.tag, value.label?.[language] ?? value.tag]));

    const { triples, problems } = dictionaryTriples({
        dictionary: found, terms: members, tagLabels, projections: skosProjectionIndex(facets), language,
    });
    return {
        body: chosen.write(triples),
        contentType: chosen.contentType,
        extension: chosen.extension,
        // Named like a view's export, by its key, and marked as the collection it publishes.
        filename: filenameFor({ _id: `${dictionary}-collection` }, chosen.extension),
        problems,
        count: members.length,
    };
}
