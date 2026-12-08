/**
 * Edges in the format the model held them in before edges were the Version's own records, made over
 * into the current one: each direction a path or a verb, verbs as the Version's records with their
 * pairs, and nothing in an edge that says what JSON or RDF leaves out.
 *
 * The earlier format named a verb by its token (`featuresIn`) and each direction's RDF name
 * (`rdfName`), could leave a direction out of JSON or RDF, carried the Edge Editor's `status`, and
 * marked the one edge reaching every Entity `spread`. Here a verb is a local term made from its token
 * (`local:featuresIn`, "Features In"); an RDF name the caller does not generate the same is kept as an
 * override; a direction left out of either serialization is written to both and reported, since JSON
 * and RDF must agree; and spread is what every edge now does.
 *
 * Pure.
 *
 * @module model/seed/edgeRecords
 */

import { camel, wordsOf } from '../serializations/casing.js';
import { localId } from '../terms.js';

/** A verb direction's cardinality: each was a list in JSON's edges object. */
const LIST = { minItems: 0, maxItems: null };

/**
 * @param {Array<object>} edges - Edges in the earlier format, each with its `id`
 * @param {object} [options]
 * @param {function(string): string} [options.rdfClassName] - A class's RDF name, so an earlier RDF name
 *   the same as the one generated now (its verb's and its target's) is not kept as an override. Without
 *   it every earlier name is kept.
 * @param {Set<string>} [options.terms] - Term ids the model holds already, so a verb's term is not made twice
 * @returns {{edges: Array<object>, verbs: Object<string, object>, terms: Object<string, object>, notes: string[]}}
 */
export function toModelEdges(edges, { rdfClassName = null, terms: held = new Set() } = {}) {
    const notes = [];
    const verbIds = new Set();
    const verbId = ((token) => {
        const id = localId(token);
        verbIds.add(id);
        return id;
    });
    const pairings = new Map();
    const pairing = ((from, to) => pairings.set(`${from} ${to}`, (pairings.get(`${from} ${to}`) ?? 0) + 1));

    const converted = edges.map((old) => {
        const where = `${old.id} ${old.domain} → ${old.range}`;
        // An edge is held from an intrinsic direction where it has one, as the intrinsic property is the edge.
        const turned = old.forward?.placement === 'edges' && old.reverse?.placement === 'property';
        const [domain, range, forward, reverse] = turned
            ? [old.range, old.domain, old.reverse, old.forward]
            : [old.domain, old.range, old.forward, old.reverse];
        if (turned) notes.push(`${where}: turned round, so its intrinsic direction is forward`);
        if (old.spread) notes.push(`${where}: was spread; every edge now reaches the Subclasses of its ends`);
        const names = {};
        const direction = ((end, side) => {
            if (!end.json || !end.rdf) notes.push(`${where}: its ${side} direction was left out of ${end.json ? 'RDF' : 'JSON'}, and is now in both`);
            if (end.placement === 'property') return { path: end.path };
            if (end.rdfName) names[side] = end.rdfName;
            return { verb: verbId(end.verb), cardinality: { ...LIST } };
        });
        const narrow = old.narrow && (turned ? { domain: old.narrow.range, range: old.narrow.domain } : old.narrow);
        const edge = {
            id: old.id,
            domain,
            range,
            forward: direction(forward, 'forward'),
            reverse: reverse ? direction(reverse, 'reverse') : null,
            ...(narrow && Object.values(narrow).some(Boolean) ? { narrow: Object.fromEntries(Object.entries(narrow).filter(([, value]) => value)) } : {}),
        };
        if (!reverse) notes.push(`${where}: has no inverse`);
        if (edge.forward.verb && edge.reverse?.verb) {
            pairing(edge.forward.verb, edge.reverse.verb);
            pairing(edge.reverse.verb, edge.forward.verb);
        }
        const generated = ((side) => `${camel(wordsOf(edge[side].verb.slice(edge[side].verb.indexOf(':') + 1)))}${rdfClassName(side === 'forward' ? range : domain)}`);
        const kept = Object.fromEntries(Object.entries(names)
            .filter(([side, name]) => !rdfClassName || generated(side) !== name)
            .map(([side, name]) => [side, { name }]));
        if (Object.keys(kept).length) edge.rdf = kept;
        return edge;
    });

    // Each verb pairs with the verb its edges most often reverse to, where that verb pairs back.
    const verbs = Object.fromEntries([...verbIds].sort().map((id) => [id, {}]));
    [...pairings].sort(([a, m], [b, n]) => n - m || (a < b ? -1 : 1)).forEach(([key]) => {
        const [from, to] = key.split(' ');
        if (verbs[from].pair || verbs[to].pair) return;
        verbs[from].pair = to;
        verbs[to].pair = from;
    });
    converted.forEach((edge) => {
        const pair = edge.forward.verb && verbs[edge.forward.verb].pair;
        if (edge.forward.verb && edge.reverse?.verb && pair !== edge.reverse.verb) notes.push(`${edge.id}: reverses ${edge.forward.verb} to ${edge.reverse.verb}, not to its pair ${pair ?? '(none)'}`);
    });

    const terms = Object.fromEntries([...verbIds].filter((id) => !held.has(id))
        .map((id) => [id, { label: wordsOf(id.slice(id.indexOf(':') + 1)), definition: '' }]));
    return {
        edges: converted, verbs, terms, notes,
    };
}
