/**
 * What omc-util's `generalConfig` holds for each Entity a document holds, generated from the model:
 * the group its accordion files it under, the colour a UI draws it in, and its merge key as dotted
 * JSON paths. Value classes have no entry.
 *
 * @module model/serializations/json/generalConfig
 */

import { openJson } from './openJson.js';

/**
 * @param {object} model - From `openModel`
 * @returns {Object<string, {group?: string, color?: string, mergeKey: string[]}>} By entityType: the
 *   group is the title of its lowest-ranked subset, the colour a swatch name
 */
export function genGeneralConfig(model) {
    const json = openJson(model);
    const subsets = model.raw.version.subsets ?? {};
    const byRank = ((a, b) => (subsets[a]?.rank ?? Infinity) - (subsets[b]?.rank ?? Infinity));
    return Object.fromEntries(json.jsonEntities().map((id) => {
        const c = model.cls(id);
        const [subset] = [...(c.inSubset ?? [])].sort(byRank);
        return [json.className(id), {
            ...(subset ? { group: subsets[subset]?.title ?? subset } : {}),
            ...(c.presentation?.color ? { color: c.presentation.color } : {}),
            mergeKey: (c.json?.mergeKey ?? []).map((path) => json.keysAlong(id, path).join('.')),
        }];
    }).sort(([a], [b]) => (a < b ? -1 : Number(a > b))));
}
