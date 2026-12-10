/**
 * The part of a serialization's names about edges and verbs: what each direction of an edge is
 * called, and what each verb is called, as that serialization writes them.
 *
 * @module model/serializations/edgeNames
 */

/**
 * @param {object} model - From `openModel`
 * @param {function(object): string} endName - A direction's name, given an end from `model.edgeEnds()`
 * @param {function(string): string} verbName - A verb's name, given its id
 * @returns {{edges: Object<string, {forward: string, reverse: string|null}>, verbs: Object<string, string>}}
 */
export function edgeNames(model, endName, verbName) {
    const edges = {};
    model.edgeEnds().forEach((one) => {
        edges[one.edge.id] ??= { forward: null, reverse: null };
        edges[one.edge.id][one.side] = endName(one);
    });
    return { edges, verbs: Object.fromEntries(Object.keys(model.raw.verbs).map((id) => [id, verbName(id)])) };
}
