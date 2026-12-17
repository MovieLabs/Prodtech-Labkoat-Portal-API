/**
 * The part of a serialization's names about edges and verbs: what each direction of an edge is
 * called, and what each verb is called, as that serialization writes them; and the directions whose
 * name an override on the edge sets, rather than the serialization's rule.
 *
 * @module model/serializations/edgeNames
 */

/**
 * @param {object} model - From `openModel`
 * @param {function(object): string} endName - A direction's name, given an end from `model.edgeEnds()`
 * @param {function(string): string} verbName - A verb's name, given its id
 * @param {function(object): string} [derivedEndName] - A direction's name by the rule alone, where an edge may override it
 * @returns {{edges: Object<string, {forward: string, reverse: string|null}>, overridden: Object<string, string[]>,
 *   verbs: Object<string, string>}} `overridden` lists, by edge, the sides whose name is overridden
 */
export function edgeNames(model, endName, verbName, derivedEndName = endName) {
    const edges = {};
    const overridden = {};
    model.edgeEnds().forEach((one) => {
        edges[one.edge.id] ??= { forward: null, reverse: null };
        edges[one.edge.id][one.side] = endName(one);
        if (edges[one.edge.id][one.side] !== derivedEndName(one)) (overridden[one.edge.id] ??= []).push(one.side);
    });
    return { edges, overridden, verbs: Object.fromEntries(Object.keys(model.raw.verbs).map((id) => [id, verbName(id)])) };
}
