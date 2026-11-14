/**
 * A seeded Version's subsets, each class's place in them, and each Entity's colour and merge key, taken
 * from where v3.0 already says them: the `$defs` section its JSON Schema writes each class in, and
 * omc-util's `generalConfig` (each Entity's group, header colour and merge key).
 *
 * - **Subsets** are the `$defs` sections. A section whose name is a group's with the spaces taken out
 *   takes the group as its title and ranks in the groups' order; the others rank after them, in
 *   `$defs` order.
 * - **A class's subset** is the section it is written in, inline or as a definition; the root
 *   Entity's is where the definition every Entity takes in is. A class the schema does not write
 *   (one a Type chooses) is in its nearest ancestor's.
 * - **A colour** is the swatch whose light fill is the header colour exactly. One that is no swatch's
 *   is listed.
 * - **A merge key** is the dotted path resolved through the rows. One that does not resolve is listed,
 *   and its Entity is given no key, since a key with a part left out is a different key.
 *
 * @module model/seed/presentation
 */

import { openModel } from '../openModel.js';
import { openJson } from '../serializations/json/openJson.js';

/**
 * The colour each hue of the Portal's entity swatches steps toward (`style/entitySwatches.js`):
 * a step's light fill is this colour tinted toward white.
 */
export const RAMPS = {
    purple: '#9B59B6',
    amber: '#F39C12',
    blue: '#2980B9',
    teal: '#1ABC9C',
    green: '#27AE60',
    red: '#C0392B',
    orange: '#E67E22',
    yellow: '#F1C40F',
    grey: '#BDC3C7',
    slate: '#34495E',
};
/** How much of the hue's colour each step's light fill is. */
const STEPS = [[50, 0.1], [100, 0.2], [200, 0.4], [300, 0.6], [400, 0.8], [500, 1]];

const channels = ((hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)));
const tint = ((hex, share) => channels(hex).map((value) => Math.round(255 - (share * (255 - value)))));

/**
 * The swatch whose light fill is a colour exactly.
 *
 * @param {string} hex - `#RRGGBB`
 * @returns {string|null} `blue.200`, or null
 */
export function swatchOf(hex) {
    const want = channels(hex.toUpperCase()).join();
    for (const [hue, base] of Object.entries(RAMPS)) {
        const step = STEPS.find(([, share]) => tint(base, share).join() === want);
        if (step) return `${hue}.${step[0]}`;
    }
    return null;
}

/** The `$defs` section a layout pointer names. */
const sectionOf = ((pointer) => /^#\/\$defs\/([^/]+)/.exec(pointer ?? '')?.[1] ?? null);

/**
 * Give a seeded model.json its subsets, and its classes their subsets, colours and merge keys. Changes
 * `raw` in place.
 *
 * @param {object} raw - A model.json `assemble` made from `read`, its JSON names as the schema's
 * @param {object} read - From `readSchema`: each class with the pointer it is written at
 * @param {Object<string, {group?: string, color?: string, mergeKey?: string[]}>} generalConfig - By
 *   entityType, in omc-util's order: its group, its header colour as `#RRGGBB`, its merge key's paths
 * @returns {Array<{kind: string, where: string, message: string}>} What was decided, to settle
 */
export function seedPresentation(raw, read, generalConfig) {
    const decisions = [];
    const decide = ((kind, where, message) => decisions.push({ kind, where, message }));
    const model = openModel(raw);
    const json = openJson(model);
    // The model's JSON names are the schema's, so a class is found by its name.
    const pointerOf = new Map(read.classes.map((cls) => [cls.name, cls.pointer]));
    const rootPointer = read.classes.find((cls) => cls.kind === 'base')?.pointer;

    // ---- subsets ----
    const sections = [...new Set(read.classes.map((cls) => sectionOf(cls.pointer)).filter(Boolean))];
    const groups = [...new Set(Object.values(generalConfig).map((one) => one.group).filter(Boolean))];
    const groupOf = new Map(groups.map((group) => [group.replace(/\s+/g, ''), group]));
    const ranked = [
        ...sections.filter((name) => groupOf.has(name)).sort((a, b) => groups.indexOf(groupOf.get(a)) - groups.indexOf(groupOf.get(b))),
        ...sections.filter((name) => !groupOf.has(name)),
    ];
    raw.version.subsets = Object.fromEntries(ranked.map((name, rank) => [name, {
        ...(groupOf.get(name) && groupOf.get(name) !== name ? { title: groupOf.get(name) } : {}),
        rank,
    }]));
    groups.filter((group) => !sections.includes(group.replace(/\s+/g, '')))
        .forEach((group) => decide('subset', group, 'a group in omc-util that no $defs section is named for; it is no subset'));

    // ---- each class's subset: its own section, or its nearest ancestor's ----
    const own = new Map(Object.keys(raw.classes).map((id) => {
        if (id === raw.version.entity) return [id, sectionOf(rootPointer)];
        return [id, json.isTyped(id) ? null : sectionOf(pointerOf.get(json.className(id)))];
    }));
    Object.keys(raw.classes).forEach((id) => {
        const section = [id, ...model.ancestors(id)].map((one) => own.get(one)).find(Boolean);
        if (section) raw.classes[id].inSubset = [section];
        else decide('subset', id, `${model.label(id)} is written in no $defs section, and neither is any class above it; it is in no subset`);
    });

    // ---- each Entity's colour and merge key ----
    const entityOf = new Map(json.jsonEntities().map((id) => [json.className(id), id]));
    Object.entries(generalConfig).forEach(([entityType, entry]) => {
        const id = entityOf.get(entityType);
        if (!id) {
            decide('presentation', entityType, 'omc-util names an Entity the model does not have; its colour and merge key are left');
            return;
        }
        const section = raw.classes[id].inSubset?.[0];
        const title = raw.version.subsets[section]?.title ?? section;
        if (entry.group && entry.group !== title) decide('subset', entityType, `omc-util's group is ${entry.group}, its $defs section ${section ?? 'none'}`);
        if (entry.color) {
            const color = swatchOf(entry.color);
            if (color) raw.classes[id].presentation = { color };
            else decide('colour', entityType, `its header colour ${entry.color} is no swatch's light fill; it is given none`);
        }
        const paths = (entry.mergeKey ?? []).map((dotted) => [dotted, json.resolvePath(id, dotted.split('.'))]);
        const unresolved = paths.filter(([, path]) => !path?.length).map(([dotted]) => dotted);
        if (unresolved.length) decide('merge key', entityType, `${unresolved.join(', ')} does not resolve through its rows; it is given no merge key`);
        else if (paths.length) raw.classes[id].json = { ...(raw.classes[id].json ?? {}), mergeKey: paths.map(([, path]) => path) };
    });
    return decisions;
}
