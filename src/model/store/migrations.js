/**
 * Changes to a Version's records that a change to the model's format needs, each by name, for
 * `tools/model/version-migrate.mjs` to run on snapshot files or the store. A migration changes only
 * what its format change needs, and refuses records it cannot change without losing something.
 *
 * Pure: each takes a Version's records and gives them back changed, with what changed.
 *
 * @module model/store/migrations
 */

import { classType, openModel } from '../openModel.js';
import { camel } from '../serializations/casing.js';
import { openJson } from '../serializations/json/openJson.js';
import { localId } from '../terms.js';

import { canonical, fromRecords, record } from './records.js';

/**
 * @typedef {object} Migrated
 * @property {Array<object>} records - Every record, changed or not
 * @property {Array<{kind: string, key: string, fields: string[]}>} changed
 * @property {string[]} [unmatched] - Records the migration left as they are, and why it says so
 */

/**
 * Take the Mixin fields off every class record, now the model has no Mixins. A class that is a
 * Mixin, or takes one in, would lose what it means, so it is refused rather than changed.
 *
 * @param {Array<object>} records
 * @param {function(object): object} restamp
 * @returns {Migrated}
 * @throws {Error} Naming each class that is a Mixin or takes one in
 */
export function dropMixins(records, restamp) {
    const kept = records.filter((one) => one.kind === 'class' && (one.body.mixin || one.body.mixins?.length));
    if (kept.length) throw new Error(`These classes are Mixins or take one in; change them by hand first: ${kept.map((one) => one.key).join(' ')}`);
    const changed = [];
    const after = records.map((one) => {
        if (one.kind !== 'class' || !('mixins' in one.body || 'mixin' in one.body)) return one;
        const { mixins: _list, mixin: _flag, ...body } = one.body;
        changed.push({ kind: one.kind, key: one.key, fields: ['mixins'] });
        return restamp({ ...one, body });
    });
    return { records: after, changed };
}

/**
 * Take the `closed` flag off every class record, now every class is closed.
 *
 * @param {Array<object>} records
 * @param {function(object): object} restamp
 * @returns {Migrated}
 */
export function dropClosed(records, restamp) {
    const changed = [];
    const after = records.map((one) => {
        if (one.kind !== 'class' || !('closed' in one.body)) return one;
        const { closed: _flag, ...body } = one.body;
        changed.push({ kind: one.kind, key: one.key, fields: ['closed'] });
        return restamp({ ...one, body });
    });
    return { records: after, changed };
}

/**
 * Take `required` off every class's Type field, now every Type is required.
 *
 * @param {Array<object>} records
 * @param {function(object): object} restamp
 * @returns {Migrated}
 */
export function typeAlwaysRequired(records, restamp) {
    const changed = [];
    const after = records.map((one) => {
        if (one.kind !== 'class' || !one.body.json?.typeField || !('required' in one.body.json.typeField)) return one;
        const { required: _required, ...typeField } = one.body.json.typeField;
        changed.push({ kind: one.kind, key: one.key, fields: ['json'] });
        return restamp({ ...one, body: { ...one.body, json: { ...one.body.json, typeField } } });
    });
    return { records: after, changed };
}

/**
 * Put what a property holds on each class row using it, now a row says what it holds and its term
 * only names it (ADR-0010): each property record's types and vocabulary are copied onto every row
 * of it, and taken off the record. A property record left saying nothing is dropped. A row naming
 * a property with no record is refused, since nothing says what it holds.
 *
 * @param {Array<object>} records
 * @param {function(object): object} restamp
 * @returns {Migrated}
 * @throws {Error} Naming each row whose property has no record
 */
export function rowsHoldTypes(records, restamp) {
    const held = new Map(records.filter((one) => one.kind === 'property').map((one) => [one.key, one.body]));
    const orphans = records.filter((one) => one.kind === 'class')
        .flatMap((one) => (one.body.properties ?? []).filter((row) => !row.types && !held.get(row.property)?.types).map((row) => `${one.key}.${row.property}`));
    if (orphans.length) throw new Error(`These rows name a property with no record, so nothing says what they hold: ${orphans.join(' ')}`);
    const changed = [];
    const after = records.flatMap((one) => {
        if (one.kind === 'class') {
            let moved = false;
            const properties = (one.body.properties ?? []).map((row) => {
                if (row.types) return row;
                moved = true;
                const { types, vocabulary } = held.get(row.property);
                const { property, ...rest } = row;
                return { property, types, ...(vocabulary ? { vocabulary } : {}), ...rest };
            });
            if (!moved) return [one];
            changed.push({ kind: one.kind, key: one.key, fields: ['properties'] });
            return [restamp({ ...one, body: { ...one.body, properties } })];
        }
        if (one.kind !== 'property' || !('types' in one.body || 'vocabulary' in one.body)) return [one];
        const { types: _types, vocabulary: _vocabulary, ...body } = one.body;
        changed.push({ kind: one.kind, key: one.key, fields: Object.keys(body).length ? ['types'] : ['dropped'] });
        return Object.keys(body).length ? [restamp({ ...one, body })] : [];
    });
    return { records: after, changed };
}

/** A term or edge id as a Version wrote one it held itself before they were local, alone or as a type naming it (`class:draft:x`). */
const DRAFT_ID = /^((?:class|datatype):)?draft:([A-Za-z][A-Za-z0-9]*)$/;

/**
 * Write every term and edge the Version holds itself as `local:` where it is written `draft:`: a
 * record's key, a value naming one, a type naming one and a key in a body. Only a whole id is
 * changed, never text that starts like one. A local term's record also loses the `status` it
 * may carry, since a local term has none.
 *
 * @param {Array<object>} records
 * @param {function(object): object} restamp
 * @returns {Migrated}
 */
export function draftToLocal(records, restamp) {
    const swap = ((text) => (typeof text === 'string' ? text.replace(DRAFT_ID, (whole, type = '', token) => `${type}${localId(token)}`) : text));
    const rewrite = ((value) => {
        if (typeof value === 'string') return swap(value);
        if (Array.isArray(value)) return value.map(rewrite);
        if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, inner]) => [swap(key), rewrite(inner)]));
        return value;
    });
    const changed = [];
    const after = records.map((one) => {
        const key = one.kind === 'version' ? one.key : swap(one.key);
        const { status: _none, ...unstated } = one.kind === 'term' ? one.body : {};
        const body = rewrite(one.kind === 'term' ? unstated : one.body);
        const fields = [...(key === one.key ? [] : ['key']), ...(canonical(body) === canonical(one.body) ? [] : ['body'])];
        if (!fields.length) return one;
        changed.push({ kind: one.kind, key, fields });
        return restamp({ ...one, ...record(one.version, one.kind, key, body) });
    });
    return { records: after, changed };
}

/**
 * Write each verb's name in camelCase (`Features In` → `featuresIn`), as a verb is written in every
 * serialization. The names they generate do not change, since each is the camelCase of the label.
 *
 * @param {Array<object>} records
 * @param {function(object): object} restamp
 * @returns {Migrated}
 */
export function verbsCamelCase(records, restamp) {
    const verbs = new Set(records.filter((one) => one.kind === 'verb').map((one) => one.key));
    const changed = [];
    const after = records.map((one) => {
        if (one.kind !== 'term' || !verbs.has(one.key) || camel(one.body.label) === one.body.label) return one;
        changed.push({ kind: one.kind, key: one.key, fields: ['body'] });
        return restamp({ ...one, ...record(one.version, one.kind, one.key, { ...one.body, label: camel(one.body.label) }) });
    });
    return { records: after, changed };
}

/**
 * Make each entity map held as a Property class into a row over Entities, now JSON writes a row as
 * an entity map when its property's block says so. A map class is a Property class whose every row
 * holds one Entity, as a list. Each row holding one becomes a list over those Entities, or over the
 * root Entity where it has a row for every Entity a document holds, and its property is marked
 * `json.entityMap`. The map class goes, with its layout entry and the edges along it, and one edge
 * per Entity the row now holds records it. A local term nothing names any longer goes too. A map
 * class held other than as a row's only type is refused.
 *
 * @param {Array<object>} records
 * @param {function(object): object} restamp
 * @returns {Migrated}
 * @throws {Error} Naming each row that holds a map class beside another type
 */
function entityMapRows(records, restamp) {
    const version = records.find((one) => one.kind === 'version');
    const model = openModel(fromRecords(records, new Map()).raw);
    const { raw } = model;
    const everyEntity = openJson(model).jsonEntities();
    const isMap = ((id) => model.kindOf(id) === 'propertyClass' && raw.classes[id].properties?.length
        && raw.classes[id].properties.every((row) => row.cardinality && model.classTypes(row).length === 1 && model.isEntity(model.classTypes(row)[0])));
    const maps = new Set(Object.keys(raw.classes).filter((id) => isMap(id)
        && model.everyRow().some((row) => model.classTypes(row).includes(id))));
    if (!maps.size) return { records, changed: [] };
    const mixed = Object.entries(raw.classes).flatMap(([id, c]) => (c.properties ?? [])
        .filter((row) => model.classTypes(row).some((one) => maps.has(one)) && row.types.length > 1).map((row) => `${id}.${row.property}`));
    if (mixed.length) throw new Error(`These rows hold an entity map beside another type: ${mixed.join(' ')}`);

    /** What a row holding a map class holds now: the root Entity, or the map's Entities. */
    const targetsOf = ((mapId) => {
        const held = raw.classes[mapId].properties.map((row) => model.classTypes(row)[0]);
        return everyEntity.every((id) => held.includes(id)) ? [raw.version.entity] : held;
    });
    const changed = [];
    const mapped = [];
    const classes = new Map();
    Object.entries(raw.classes).filter(([id]) => !maps.has(id)).forEach(([id, c]) => {
        let touched = false;
        const properties = (c.properties ?? []).map((row) => {
            const [mapId] = model.classTypes(row).filter((one) => maps.has(one));
            if (!mapId) return row;
            touched = true;
            const targets = targetsOf(mapId);
            mapped.push({ holder: id, property: row.property, mapId, targets });
            return {
                ...row, types: targets.map(classType), cardinality: row.cardinality ?? { minItems: row.required ? 1 : 0, maxItems: null },
            };
        });
        if (touched) classes.set(id, { ...c, properties });
    });

    const along = ((edge) => mapped.some(({ holder, property }) => edge.domain === holder
        && [edge.forward, edge.reverse].some((end) => end?.path?.[0] === property)));
    let last = Math.max(0, ...records.filter((one) => one.kind === 'edge').map((one) => Number(/^local:e(\d+)$/.exec(one.key)?.[1] ?? 0)));
    const madeEdges = mapped.flatMap(({ holder, property, targets }) => targets.map((range) => {
        last += 1;
        return record(version.key, 'edge', `local:e${last}`, { domain: holder, range, forward: { path: [property] }, reverse: null });
    }));
    const properties = new Map(records.filter((one) => one.kind === 'property').map((one) => [one.key, one]));

    let after = records.flatMap((one) => {
        if (one.kind === 'class' && maps.has(one.key)) {
            changed.push({ kind: 'class', key: one.key, fields: ['dropped'] });
            return [];
        }
        if (one.kind === 'class' && classes.has(one.key)) {
            changed.push({ kind: 'class', key: one.key, fields: ['properties'] });
            return [restamp({ ...one, body: classes.get(one.key) })];
        }
        if (one.kind === 'edge' && along(one.body)) {
            changed.push({ kind: 'edge', key: one.key, fields: ['dropped'] });
            return [];
        }
        return [one];
    });
    [...new Set(mapped.map(({ property }) => property))].forEach((key) => {
        const held = properties.get(key);
        const body = { ...(held?.body ?? {}), json: { ...(held?.body.json ?? {}), entityMap: true } };
        changed.push({ kind: 'property', key, fields: held ? ['json'] : ['new'] });
        const made = restamp(held ? { ...held, body } : record(version.key, 'property', key, body));
        after = held ? after.map((one) => (one === held ? made : one)) : [...after, made];
    });
    madeEdges.forEach((one) => changed.push({ kind: 'edge', key: one.key, fields: ['new'] }));
    after = [...after, ...madeEdges.map(restamp)];

    // The class the layout kept at the entity map's pointer was the map; the schema now makes it there.
    const layout = version.body.json?.layout;
    const atMap = Object.entries(layout?.classes ?? {}).filter(([, pointer]) => pointer === layout.entityMap);
    if (atMap.length) {
        const classesLeft = Object.fromEntries(Object.entries(layout.classes).filter(([, pointer]) => pointer !== layout.entityMap));
        const next = { ...layout, classes: classesLeft };
        after = after.map((one) => (one.kind === 'version' ? restamp({ ...one, body: { ...one.body, json: { ...one.body.json, layout: next } } }) : one));
        changed.push({ kind: 'version', key: version.key, fields: ['json.layout.classes'] });
    }

    // A map class's own local term goes once nothing else names it.
    const named = JSON.stringify(after.filter((one) => one.kind !== 'term').map((one) => [one.key, one.body]));
    after = after.filter((one) => {
        if (one.kind !== 'term' || !maps.has(one.key) || named.includes(`"${one.key}"`) || named.includes(`:${one.key}"`)) return true;
        changed.push({ kind: 'term', key: one.key, fields: ['dropped'] });
        return false;
    });
    return { records: after, changed };
}

/**
 * Take the JSON layout off the Version: where the schema writes each definition follows from the model.
 *
 * @param {Array<object>} records
 * @param {function(object): object} restamp
 * @returns {Migrated}
 */
function dropLayout(records, restamp) {
    const changed = [];
    const after = records.map((one) => {
        if (one.kind !== 'version' || !one.body.json?.layout) return one;
        const { layout: _layout, ...json } = one.body.json;
        changed.push({ kind: 'version', key: one.key, fields: ['json.layout'] });
        return restamp({ ...one, body: { ...one.body, json } });
    });
    return { records: after, changed };
}

/**
 * Take `json.entityMap` off every property: JSON writes a row as a map when its range names an
 * abstract Entity. A property left with an empty `json` block loses it.
 *
 * @param {Array<object>} records
 * @param {function(object): object} restamp
 * @returns {Migrated}
 */
function dropEntityMap(records, restamp) {
    const changed = [];
    const after = records.map((one) => {
        if (one.kind !== 'property' || !one.body.json || !('entityMap' in one.body.json)) return one;
        const { entityMap: _entityMap, ...json } = one.body.json;
        const { json: _json, ...rest } = one.body;
        changed.push({ kind: 'property', key: one.key, fields: ['json'] });
        return restamp({ ...one, body: Object.keys(json).length ? { ...rest, json } : rest });
    });
    return { records: after, changed };
}

/**
 * Each migration, by name, and how it runs.
 *
 * @type {Object<string, {run: function(Array<object>, {restamp: function(object): object}): Migrated}>}
 */
export const MIGRATIONS = {
    'drop-mixins': { run: ((records, { restamp }) => dropMixins(records, restamp)) },
    'draft-to-local': { run: ((records, { restamp }) => draftToLocal(records, restamp)) },
    'verbs-camel-case': { run: ((records, { restamp }) => verbsCamelCase(records, restamp)) },
    'drop-closed': { run: ((records, { restamp }) => dropClosed(records, restamp)) },
    'rows-hold-types': { run: ((records, { restamp }) => rowsHoldTypes(records, restamp)) },
    'type-always-required': { run: ((records, { restamp }) => typeAlwaysRequired(records, restamp)) },
    'entity-map-rows': { run: ((records, { restamp }) => entityMapRows(records, restamp)) },
    'drop-layout': { run: ((records, { restamp }) => dropLayout(records, restamp)) },
    'drop-entity-map': { run: ((records, { restamp }) => dropEntityMap(records, restamp)) },
};
