/**
 * The slice the model's checks start from (`slice.model.json`): a model.json of a few v3.0 classes
 * with their rows, vocabularies, datatypes, edges and verbs. Each call gives a fresh copy, so a
 * check can change its own without reaching another's.
 */

import { readFileSync } from 'node:fs';

import { isLocal, vocabTermOf } from '../terms.js';

const text = readFileSync(new URL('./slice.model.json', import.meta.url), 'utf8');

/** A fresh copy of the slice. */
export const slice = (() => JSON.parse(text));

/** The slice's terms as the vocabulary holds them, by id; its local terms are the Version's own. */
export const sliceVocabulary = (() => new Map(Object.entries(slice().terms).filter(([id]) => !isLocal(id)).map(([id, term]) => [id, vocabTermOf(id, term)])));

/** A model store's `vocabTerms`, answering from `vocabulary`. */
export const vocabTermsOf = ((vocabulary) => (async (ids) => new Map(ids.filter((id) => vocabulary.has(id)).map((id) => [id, vocabulary.get(id)]))));

/** A fresh copy of the slice, changed by `change`. */
export const changed = ((change) => {
    const copy = slice();
    change(copy);
    return copy;
});

/** Every class row naming a property, in a model.json. */
export const rowsNaming = ((m, propertyId) => Object.values(m.classes).flatMap((c) => c.properties.filter((row) => row.property === propertyId)));

/**
 * The slice with its first vocabulary holding Mesh › NURBS Surface › Cube, one beneath the other.
 *
 * @param {string} [listed] - What the vocabulary lists: every value unless `top` or `narrowest`
 * @param {boolean} [dotted] - Whether the Version joins a value to its broader values with dots
 * @returns {{id: string, raw: object}} The vocabulary's id, and the changed slice
 */
export const nested = ((listed, dotted = false) => {
    const raw = slice();
    const [id] = Object.keys(raw.vocabularies);
    raw.vocabularies[id].values = [
        { term: 'local:mesh', broader: null }, { term: 'local:nurbsSurface', broader: 'local:mesh' }, { term: 'local:cube', broader: 'local:nurbsSurface' }];
    if (listed) raw.vocabularies[id].listed = listed;
    if (dotted) raw.version.json.dottedValues = true;
    return { id, raw };
});

/** The row path the presented slice's merge key names: Asset Name's Full Name. */
export const ASSET_NAME_FULL = ['local:assetName', 'mlv:c-000561'];

/** The slice with two subsets, Asset filed in one, coloured and given a merge key. */
export const presented = (() => changed((m) => {
    m.version.subsets = { Asset: { rank: 0 }, MediaCreationContext: { title: 'Media Creation Context', rank: 1 } };
    m.classes['mlv:c-000034'].inSubset = ['Asset'];
    m.classes['mlv:c-000034'].presentation = { color: 'purple.100' };
    m.classes['mlv:c-000034'].json = { ...m.classes['mlv:c-000034'].json, mergeKey: [ASSET_NAME_FULL] };
}));

/** The slice with one term on two classes, holding something different on each: Members of an Asset Group and of a Participant Group. */
export const sharedTerm = (() => changed((m) => {
    m.terms['local:members'] = { label: 'Members', definition: 'Holds the members of the group.' };
    m.classes['mlv:c-000560'].properties.push({ property: 'local:members', types: ['string'], required: false });
    m.classes['mlv:c-000020'].properties.push({ property: 'local:members', types: ['integer'], required: false });
}));

/** The class ids `collecting` adds. */
export const COLLECTION = 'local:collection';
const KIT = 'local:kit';

/**
 * The slice with two Entities holding Includes: a Collection holding every Entity (the root Entity,
 * so JSON writes it as the entity map), and a Kit holding Assets alone (an array); each row recorded
 * by an edge.
 */
export const collecting = (() => changed((m) => {
    const ROOT = m.version.entity;
    m.terms[COLLECTION] = { label: 'Collection', definition: 'Entities gathered for a purpose.' };
    m.terms[KIT] = { label: 'Kit', definition: 'Assets used together.' };
    m.terms['local:includes'] = { label: 'Includes', definition: 'The Entities it holds.' };
    const includes = ((...held) => ({
        property: 'local:includes', types: held.map((id) => `class:${id}`), required: false, cardinality: { minItems: 0, maxItems: null },
    }));
    m.classes[COLLECTION] = { abstract: false, is_a: ROOT, properties: [includes(ROOT)] };
    m.classes[KIT] = { abstract: false, is_a: ROOT, properties: [includes('mlv:c-000034')] };
    m.edges.push(
        { id: 'local:e1', domain: COLLECTION, range: ROOT, forward: { path: ['local:includes'] }, reverse: null },
        { id: 'local:e2', domain: KIT, range: 'mlv:c-000034', forward: { path: ['local:includes'] }, reverse: null },
    );
}));

/** The class ids `narrating` adds. */
const NARRATIVE = 'local:narrative';
export const SCENE = 'local:scene';

/**
 * `collecting`, with a second abstract Entity, Narrative, above two concrete ones, Scene and Prop.
 * Asset and Kit each list Narratives (About), a Scene has one Lead Narrative, and Narrative's own row is on every Scene and Prop. Two edges run
 * from any Entity to any Entity, one each way.
 */
export const narrating = (() => {
    const m = collecting();
    const ROOT = m.version.entity;
    const list = { minItems: 0, maxItems: null };
    m.terms[NARRATIVE] = { label: 'Narrative', definition: 'Something in the story.' };
    m.terms[SCENE] = { label: 'Scene', definition: 'A unit of story.' };
    m.terms['local:prop'] = { label: 'Prop', definition: 'An object in the story.' };
    m.terms['local:about'] = { label: 'About', definition: 'What it is about.' };
    m.terms['local:lead'] = { label: 'Lead', definition: 'The one it follows.' };
    m.terms['local:source'] = { label: 'Source', definition: 'Where it comes from.' };
    m.terms['local:informs'] = { label: 'informs', definition: '' };
    m.terms['local:informedBy'] = { label: 'informedBy', definition: '' };
    m.classes[NARRATIVE] = { abstract: true, is_a: ROOT, properties: [{ property: 'local:source', types: ['class:mlv:c-000034'], required: false }] };
    m.classes[SCENE] = { abstract: false, is_a: NARRATIVE, properties: [{ property: 'local:lead', types: [`class:${NARRATIVE}`], required: false }] };
    m.classes['local:prop'] = { abstract: false, is_a: NARRATIVE, properties: [] };
    m.classes['mlv:c-000034'].properties.push({
        property: 'local:about', types: [`class:${NARRATIVE}`], required: false, cardinality: list,
    });
    m.classes['local:kit'].properties.push({
        property: 'local:about', types: [`class:${NARRATIVE}`], required: false, cardinality: list,
    });
    m.verbs['local:informs'] = { pair: 'local:informedBy' };
    m.verbs['local:informedBy'] = { pair: 'local:informs' };
    m.edges.push(
        { id: 'local:e3', domain: NARRATIVE, range: 'mlv:c-000034', forward: { path: ['local:source'] }, reverse: null },
        { id: 'local:e4', domain: ROOT, range: ROOT, forward: { verb: 'local:informs' }, reverse: { verb: 'local:informedBy' } },
    );
    return m;
});

export const DETAILS = 'local:details';
export const REVISION_OF = 'local:revisionOf';

/**
 * The slice with Details, a Property class whose Revision Of holds an Asset, held by Asset's row of
 * the same term, Details; then `change`.
 */
export const detailing = ((change = (() => {})) => changed((m) => {
    m.terms[DETAILS] = { label: 'Details', definition: '' };
    m.terms[REVISION_OF] = { label: 'Revision Of', definition: 'The Asset of which this is a Revision.' };
    m.classes[DETAILS] = { abstract: false, is_a: null, properties: [{ property: REVISION_OF, types: ['class:mlv:c-000034'], required: false }] };
    m.classes['mlv:c-000034'].properties.push({ property: DETAILS, types: [`class:${DETAILS}`], required: false });
    change(m);
}));

export const MATERIAL_SET = 'local:materialSet';

/**
 * `collecting`, with a Subclass of Collection, Material Set, specializing the Includes it inherits:
 * Assets whose Asset Function is CG, noted, then Asset Structures.
 *
 * @param {Array<object>} [specializations] - In place of those two
 */
export const specializing = ((specializations) => {
    const m = collecting();
    m.terms[MATERIAL_SET] = { label: 'Material Set', definition: 'Materials used together.' };
    m.classes[COLLECTION].json = { typeField: {} };
    m.classes[MATERIAL_SET] = {
        abstract: false,
        is_a: COLLECTION,
        properties: [],
        specializations: specializations ?? [
            {
                property: 'local:includes', range: 'mlv:c-000034', narrow: 'local:cg', note: 'The models it is made of.',
            },
            { property: 'local:includes', range: 'mlv:c-000035' },
        ],
    };
    return m;
});

/** The slice with an edge from Asset Structure to every Entity but Asset Structure: its range the root Entity, less that exception. */
export const excepting = (() => changed((m) => {
    m.edges.push({
        id: 'mlv:e-000003', domain: 'mlv:c-000035', range: 'mlv:c-000552', forward: { verb: 'local:for' }, reverse: null, except: { range: ['mlv:c-000035'] },
    });
}));
