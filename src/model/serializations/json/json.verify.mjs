/**
 * What the JSON serialization writes of the slice: its names and Type values, a vocabulary's values,
 * its view of a record, and the JSON Schema, which must give each test instance in
 * `fixtures/slice.cases.json` the verdict the published v3.0 schema gives (ADR-0006, types 1 and 6).
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import Ajv2019 from 'ajv/dist/2019.js';
import addFormats from 'ajv-formats';

import {
    ASSET_NAME_FULL, COLLECTION, SCENE, changed, collecting, excepting, narrating, nested, presented, sharedTerm, slice,
} from '../../fixtures/slice.mjs';
import { openModel } from '../../openModel.js';
import { SERIALIZATIONS } from '../index.js';

import { checkJson } from './check.js';
import { pointerAt } from './schema.js';

import {
    genGeneralConfig, genJsonSchema, genSubclassTable, openJson,
} from './index.js';

const ASSET = 'mlv:c-000034';
const STRUCTURE = 'mlv:c-000035';
const AUDIO = 'mlv:c-000043';
const raw = slice();
const model = openModel(raw);
const json = openJson(model);
const schema = genJsonSchema(model);
/** A class's definition in a schema, where the model files it. */
const defIn = ((one, classId, m = model) => pointerAt(one, openJson(m).definitionPath(classId)));
const structureDef = defIn(schema, STRUCTURE);
const viewOf = ((kind, key, m = model) => SERIALIZATIONS.find((one) => one.name === 'json').view(m, kind, key));
const jsonOf = ((m) => openJson(openModel(m)));
/** Every definition the schema gives `key` as a property, wherever it is. */
const definitionsOf = ((node, key, found = []) => {
    if (node && typeof node === 'object') {
        if (node.properties?.[key]) found.push(node.properties[key]);
        Object.values(node).forEach((inner) => definitionsOf(inner, key, found));
    }
    return found;
});

const shortened = changed((m) => Reflect.deleteProperty(m.classes[AUDIO], 'json'));
const unshortened = changed((m) => {
    delete m.classes[AUDIO].json;
    m.classes[STRUCTURE].json.typeField.shortSegments = false;
});
/** The slice with subtypes named by label, and the Digital Audio class changed. */
const byLabel = ((change = (() => {})) => jsonOf(changed((m) => {
    m.version.json.labelSubtypes = true;
    delete m.classes[AUDIO].json;
    change(m.classes[AUDIO]);
})));
const values = nested();
const cube = values.raw.vocabularies[values.id].values[2];
const bagged = openModel(changed((m) => Object.assign(m.classes[STRUCTURE].json, { inPropertiesObject: ['local:assetStructureName'] })));
const sampleRate = model.propertyIds().find((id) => json.jsonKey(id) === 'audioSampleRate');

const NAMES = [
    ['a class is named in PascalCase', () => json.className(STRUCTURE), 'AssetStructure'],
    ['a value\'s key is camelCase, an edge\'s its class\'s name', () => [json.jsonKey('mlv:c-0003AC'), json.jsonKey(STRUCTURE)], ['identifierScope', 'AssetStructure']],
    ['a Type value is the segments below its root, the root\'s own its name', () => [json.typeValue(AUDIO), json.typeValue(STRUCTURE)], ['digital.audio', 'assetStructure']],
    ['a Type root names its Type field and its properties object', () => [json.typeKey(STRUCTURE), json.bagKey(STRUCTURE)], ['assetStructureType', 'assetStructureProperties']],
    ['a segment leaves out the words of the classes above it, below the root', () => [jsonOf(shortened).typeValue(AUDIO), jsonOf(shortened).derivedClassName(AUDIO)], ['digital.audio', 'audio']],
    ['unless short segments are off', () => jsonOf(unshortened).derivedClassName(AUDIO), 'digitalAudio'],
    ['subtypes named by label are each class\'s name in camelCase; the root keeps its own', () => [byLabel().typeValue(AUDIO), byLabel().typeValue(STRUCTURE)], ['digitalAudio', 'assetStructure']],
    ['by label, a subtype\'s name override is its whole value', () => byLabel((one) => { one.json = { name: 'sound' }; }).typeValue(AUDIO), 'sound'],
    ['an abstract class is no Type value', () => byLabel((one) => { one.abstract = true; }).typeValues(STRUCTURE).includes('digitalAudio'), false],
    ['a value is its own name', () => jsonOf(values.raw).valueName(values.id, cube), 'cube'],
    ['or is joined to its broader values with dots, where the Version says so', () => jsonOf(nested(undefined, true).raw).valueName(values.id, cube), 'mesh.nurbsSurface.cube'],
    ['a path through a row only Subclasses have goes through the properties object', () => json.keysAlong(STRUCTURE, [sampleRate]).join('.'), 'assetStructureProperties.audioSampleRate'],
    ['and resolves back', () => json.resolvePath(STRUCTURE, ['assetStructureProperties', 'audioSampleRate']), [sampleRate]],
    ['a root\'s row listed in its properties object is reached through it, and only so', () => {
        const at = openJson(bagged);
        return [at.keysAlong(STRUCTURE, ['local:assetStructureName']).join('.'), at.resolvePath(STRUCTURE, ['assetStructureProperties', 'assetStructureName']), at.resolvePath(STRUCTURE, ['assetStructureName'])];
    }, ['assetStructureProperties.assetStructureName', ['local:assetStructureName'], null]],
];
for (const [name, got, wanted] of NAMES) test(name, () => assert.deepStrictEqual(got(), wanted));

const presentedModel = openModel(presented());
const VIEWS = [
    ['a class a Type chooses is shown as its subtype schema, its Type value fixed', () => JSON.parse(viewOf('class', AUDIO).snippet.text).properties.assetStructureType.const, 'digital.audio'],
    ['and its Type value is among its facts', () => viewOf('class', AUDIO).facts.find((one) => one.label === 'assetStructureType')?.value, 'digital.audio'],
    ['an Entity is shown with its entityType', () => JSON.parse(viewOf('class', ASSET).snippet.text).properties.entityType.const, 'Asset'],
    ['a class shows the name its override replaces', () => viewOf('class', 'mlv:c-000481').derived.name, 'digitalObject'],
    ['a vocabulary is its list of values, to be read, not edited', () => {
        const shown = viewOf('vocabulary', Object.keys(raw.vocabularies)[0]);
        return ['values' in shown, Array.isArray(JSON.parse(shown.snippet.text)['x-controlledValues'])];
    }, [false, true]],
    ['only the listed values are written', () => {
        const { id, raw: listed } = nested('narrowest');
        return JSON.parse(viewOf('vocabulary', id, openModel(listed)).snippet.text);
    }, { 'x-controlledValues': ['cube'] }],
    ['each part of a merge key is given as JSON writes it, and not again among the facts', () => {
        const shown = viewOf('class', ASSET, presentedModel);
        return [shown.paths, shown.facts.some((one) => one.label === 'Merge key')];
    }, [[{ path: ASSET_NAME_FULL, text: 'assetName.fullName' }], false]],
    ['an Entity offers no name override, and no class offers short segments', () => [viewOf('class', ASSET).hidden, viewOf('class', AUDIO).hidden], [['name', 'typeField.shortSegments'], ['typeField.shortSegments']]],
    ['generalConfig gives an Entity\'s group as its subset\'s title or name, its colour as a swatch name, its merge key as dotted JSON keys', () => {
        const config = genGeneralConfig(presentedModel);
        return [config.Asset, config.AssetStructure];
    }, [{ group: 'Asset', color: 'purple.100', mergeKey: ['assetName.fullName'] }, { mergeKey: [] }]],
];
for (const [name, got, wanted] of VIEWS) test(name, () => assert.deepStrictEqual(got(), wanted));

const sharedSchema = genJsonSchema(openModel(sharedTerm()));
const SCHEMA = [
    ['a named datatype is written where it is used: its base, narrowed', () => definitionsOf(schema, 'levelOfDetail').map(({ type, minimum, maximum }) => ({ type, minimum, maximum })),
        [{ type: ['integer', 'null'], minimum: 1, maximum: 100 }]],
    ['each class\'s definition of one term holds what its own row holds', () => definitionsOf(sharedSchema, 'members').map((one) => one.type[0]).sort(), ['integer', 'string']],
    ['every Entity shares one edges object, each edge under its verb and the type at its far end', () => [structureDef.properties.edges.$ref, Boolean(schema.$defs.edges.properties.for?.properties.Asset)], ['#/$defs/edges', true]],
    ['a schema for one Entity narrows its edges to its own', () => [STRUCTURE, ASSET].map((id) => 'for' in genJsonSchema(model, { forClass: id }).properties.edges.properties), [true, false]],
    ['a class is filed by its kind, then under its lowest-ranked subset, or its nearest ancestor\'s', () => {
        const filed = changed((m) => {
            m.version.subsets = { Asset: { rank: 0 }, Part1: { rank: 1 } };
            m.classes[ASSET].inSubset = ['Part1', 'Asset'];
            m.classes[m.version.entity].inSubset = ['Part1'];
        });
        return [ASSET, STRUCTURE, 'mlv:c-000020'].map((id) => jsonOf(filed).definitionPath(id));
    }, [
        '#/$defs/entities/properties/Asset/properties/Asset',
        '#/$defs/entities/properties/Part1/properties/AssetStructure',
        '#/$defs/propertyClasses/properties/Identifier',
    ]],
    ['a Type root gets its Type field, listing itself first and every Subclass, and its open properties object', () => {
        const subtypes = structureDef.properties.assetStructureType['x-controlledSubtypes'];
        return [subtypes[0], subtypes.includes('digital.audio'), structureDef.properties.assetStructureProperties.additionalProperties];
    }, ['assetStructure', true, true]],
    ['a Type is always required, and never null', () => [structureDef.required.includes('assetStructureType'), structureDef.properties.assetStructureType.type], [true, 'string']],
    ['an abstract Type root is still written, and is no value of its Type', () => {
        const def = defIn(genJsonSchema(openModel(changed((m) => Object.assign(m.classes[STRUCTURE], { abstract: true })))), STRUCTURE);
        return [Boolean(def), def.properties.assetStructureType['x-controlledSubtypes'].includes('assetStructure')];
    }, [true, false]],
    ['a root\'s row listed in its properties object is written there, not at the top level', () => {
        const def = defIn(genJsonSchema(bagged), STRUCTURE);
        return ['assetStructureName' in def.properties, 'assetStructureName' in def.properties.assetStructureProperties.properties];
    }, [false, true]],
    ['a reference holds the property the Version names, whatever JSON calls the class it holds', () => {
        const renamed = genJsonSchema(openModel(changed((m) => Object.assign(m.classes['mlv:c-000020'], { json: { name: 'Id' } }))));
        return Boolean(renamed.$defs.reference.properties.identifier);
    }, true],
    ['the subclass table gives each Type value the keys allowed on it, inherited ones included', () => {
        const table = genSubclassTable(model).roots.find((one) => one.class === STRUCTURE);
        return [table.typeKey, table.values.find((one) => one.value === 'digital.audio').keys.some((one) => one.key === 'identifier')];
    }, ['assetStructureType', true]],
    ['and says which keys go in the properties object', () => {
        const table = openJson(bagged).subclassTable().find((one) => one.class === STRUCTURE).values;
        return [
            table.find((one) => one.class === 'mlv:c-000481').keys.find((one) => one.key === 'assetStructureName').inPropertiesObject,
            table[0].keys.find((one) => one.key === 'identifier').inPropertiesObject,
        ];
    }, [true, false]],
    ['an edge with exceptions is written at the ends it reaches', () => {
        const ends = genJsonSchema(openModel(excepting()), { forClass: STRUCTURE }).properties.edges.properties.for.properties;
        return ['Asset' in ends, 'AssetStructure' in ends];
    }, [true, false]],
];
for (const [name, got, wanted] of SCHEMA) test(name, () => assert.deepStrictEqual(got(), wanted));

const collected = openModel(collecting());
const collectedSchema = genJsonSchema(collected);
const narrated = openModel(narrating());
const narratedSchema = genJsonSchema(narrated);
/** Every `$ref` inside a schema that leads nowhere in it. */
const danglingRefs = ((one, node = one, found = []) => {
    if (Array.isArray(node)) node.forEach((inner) => danglingRefs(one, inner, found));
    else if (node && typeof node === 'object') {
        if (typeof node.$ref === 'string' && !pointerAt(one, node.$ref)) found.push(node.$ref);
        Object.values(node).forEach((inner) => danglingRefs(one, inner, found));
    }
    return found;
});
/** `narrating`, with Asset's About holding Kits as well as Narratives. */
const mixed = (() => {
    const m = narrating();
    m.classes[ASSET].properties.at(-1).types.push('class:local:kit');
    return openModel(m);
})();
const CONCRETE_CLASSES = [
    ['a list over the root Entity is the Version\'s entity map, under a key that is not a relationship\'s', () => defIn(collectedSchema, COLLECTION, collected).properties.includes.anyOf,
        [{ $ref: '#/$defs/entityMap' }, { type: 'null' }]],
    ['a list over a named concrete class is an array under a relationship\'s key, where another row of its property is a map', () => {
        const { properties } = defIn(collectedSchema, 'local:kit', collected);
        return [Object.keys(properties).filter((key) => /includes/i.test(key)), properties.Includes.type, properties.Includes.items.anyOf.length];
    }, [['Includes'], ['array', 'null'], 2]],
    ['the property\'s keys are each its rows are written under', () => openJson(collected).keysOf('local:includes'), ['includes', 'Includes']],
    ['the names give each row its own key', () => {
        const { rows } = SERIALIZATIONS.find((one) => one.name === 'json').names(collected);
        return [rows[`${COLLECTION}|local:includes`], rows['local:kit|local:includes']];
    }, ['includes', 'Includes']],
    ['the Version\'s entity map has a key for every Entity a document holds', () => Object.keys(collectedSchema.$defs.entityMap.properties).sort(),
        ['Asset', 'AssetStructure', 'Collection', 'Kit']],
    ['a target of a map is stored under its entityType\'s key, and of an array under the property', () => [
        openJson(collected).storedKeys(COLLECTION, ['local:includes'], 'Asset'), openJson(collected).storedKeys('local:kit', ['local:includes'], 'Asset')],
    [['includes', 'Asset'], ['Includes']]],
    ['a list over another abstract Entity refers to its own map, written once with a key for each class beneath it', () => [
        defIn(narratedSchema, ASSET, narrated).properties.about.anyOf[0], defIn(narratedSchema, 'local:kit', narrated).properties.about.anyOf[0],
        Object.keys(narratedSchema.$defs.narrativeMap.properties).sort()],
    [{ $ref: '#/$defs/narrativeMap' }, { $ref: '#/$defs/narrativeMap' }, ['Prop', 'Scene']]],
    ['a single one is one of the classes beneath it', () => [
        defIn(narratedSchema, SCENE, narrated).properties.Lead.items.anyOf[1], narratedSchema.$defs.rootNarrative.oneOf.length],
    [{ $ref: '#/$defs/rootNarrative' }, 2]],
    ['the abstract Entity\'s own rows are on each class beneath it', () => ['local:prop', SCENE].map((id) => 'Source' in defIn(narratedSchema, id, narrated).properties), [true, true]],
    ['a list over an abstract and a concrete class is its own map, over the concrete classes of both', () => Object.keys(defIn(genJsonSchema(mixed), ASSET, mixed).properties.about.properties).sort(),
        ['Kit', 'Prop', 'Scene']],
    ['the names say what JSON writes for each abstract Entity, and for each row naming one', () => {
        const { notes } = SERIALIZATIONS.find((one) => one.name === 'json').names(narrated);
        return [Object.keys(notes.classes).sort(), Object.keys(notes.rows).sort(), /narrativeMap/.test(notes.rows[`${ASSET}|local:about`]), /rootNarrative/.test(notes.rows[`${SCENE}|local:lead`])];
    }, [['local:narrative', 'mlv:c-000552'], ['local:collection|local:includes', 'local:kit|local:about', 'local:scene|local:lead', `${ASSET}|local:about`], true, true]],
    ['every $ref in the schema leads somewhere', () => [danglingRefs(collectedSchema), danglingRefs(narratedSchema), danglingRefs(genJsonSchema(mixed))], [[], [], []]],
];
for (const [name, got, wanted] of CONCRETE_CLASSES) test(name, () => assert.deepStrictEqual(got(), wanted));

/** The JSON check's errors on `collecting` changed by `change`. */
const collectingErrors = ((change) => {
    const m = collecting();
    change(m);
    return checkJson(openModel(m)).filter((one) => one.severity === 'error').map((one) => one.message);
});
const COLLECTING_CHECKS = [
    ['rows and edges over abstract Entities with classes beneath them pass', () => collectingErrors(() => {}), []],
    ['an abstract Entity with no concrete class beneath it is an error where a row or an edge names it', () => collectingErrors((m) => {
        m.terms['local:empty'] = { label: 'Empty', definition: '' };
        m.classes['local:empty'] = { abstract: true, is_a: m.version.entity, properties: [] };
        m.classes['local:kit'].properties[0].types = ['class:local:empty'];
        m.edges.find((edge) => edge.id === 'local:e2').range = 'local:empty';
    }), ['Includes holds Empty, which has no concrete class beneath it for JSON to write', 'its range Empty has no concrete class beneath it for JSON to write']],
    ['a list over an abstract Entity with an upper bound is an error: a map cannot hold one', () => collectingErrors((m) => {
        m.classes[COLLECTION].properties[0].cardinality = { minItems: 0, maxItems: 3 };
    }), ['Includes is a list over an abstract Entity, which JSON writes as a map: it can have no upper bound']],
    ['classes under one Type that write a property under different keys are an error', () => collectingErrors((m) => {
        const list = { minItems: 0, maxItems: null };
        m.classes['mlv:c-000481'].properties.push({ property: 'local:includes', types: [`class:${m.version.entity}`], required: false, cardinality: list });
        m.classes['mlv:c-00045a'].properties.push({ property: 'local:includes', types: ['class:local:kit'], required: false, cardinality: list });
    }).filter((one) => /under/.test(one)), ['Includes is written Includes and includes by classes under Asset Structure\'s Type: give them all a map, or all an array']],
    ['a key override joining a map row and an array of references is an error', () => collectingErrors((m) => {
        m.properties['local:includes'] = { json: { name: 'includes' } };
    }), ['name override includes puts a map row and an array of references under one key, where they are includes and Includes']],
    ['a class in no subset named as a subset of its kind is an error', () => collectingErrors((m) => {
        m.version.subsets = { ...m.version.subsets, Kit: {} };
        m.classes[ASSET].inSubset = ['Kit'];
    }).filter((one) => /subset/.test(one)), ['JSON name Kit is also a subset its kind is filed under: put the class in a subset, or rename one']],
];
for (const [name, got, wanted] of COLLECTING_CHECKS) test(name, () => assert.deepStrictEqual(got(), wanted));

test('a row holding a Type-chosen class with no class to write holds its root\'s definition as it is', () => {
    const leaf = openModel(slice()).descendants('mlv:c-000481').find((id) => !openModel(slice()).descendants(id).length);
    const m = openModel(changed((copy) => {
        copy.terms['local:held'] = { label: 'Held', definition: '' };
        copy.classes[leaf].abstract = true;
        copy.classes[ASSET].properties.push({ property: 'local:held', types: [`class:${leaf}`], required: false });
    }));
    assert.deepStrictEqual(defIn(genJsonSchema(m), ASSET, m).properties.Held.items.anyOf.at(-1), { $ref: openJson(m).definitionPath(STRUCTURE) });
});

test('a row holding a class a Type chooses holds its root\'s definition, with its Type or a Subclass\'s', () => {
    const m = openModel(changed((copy) => {
        copy.terms['local:held'] = { label: 'Held', definition: '' };
        copy.classes[ASSET].properties.push({ property: 'local:held', types: ['class:mlv:c-000481'], required: false });
    }));
    const one = genJsonSchema(m);
    const typeKey = openJson(m).typeKey(STRUCTURE);
    const refs = [];
    JSON.stringify(one, (key, value) => (key === '$ref' ? refs.push(value) && value : value));
    assert.deepStrictEqual([
        defIn(one, ASSET, m).properties.Held.items.anyOf.find((alternative) => alternative.allOf),
        refs.filter((path) => pointerAt(one, path) === undefined),
    ], [{
        allOf: [{ $ref: openJson(m).definitionPath(STRUCTURE) }],
        required: [typeKey],
        properties: { [typeKey]: { enum: ['digital', 'digital.audio', 'digital.image', 'digital.geometry'] } },
    }, []]);
});

// ---- the schema validates as the published one does ----

const ajv = new Ajv2019({ allErrors: true, strict: true, allowUnionTypes: true });
addFormats(ajv);
ajv.addKeyword({ keyword: 'x-controlledValues', schemaType: 'array' });
ajv.addKeyword({ keyword: 'x-controlledSubtypes', schemaType: 'array' });
const compiled = new Map();
/** A validator for a schema, compiled once. A subtype schema's $ref reaches the slice's, so that is compiled first. */
const validatorOf = ((one) => {
    if (!compiled.has(schema)) compiled.set(schema, ajv.compile(schema));
    if (!compiled.has(one)) compiled.set(one, ajv.compile(one));
    return compiled.get(one);
});

test('the generated schema compiles in strict mode', () => assert.doesNotThrow(() => validatorOf(schema)));

const cases = JSON.parse(readFileSync(new URL('../../fixtures/slice.cases.json', import.meta.url), 'utf8'));
for (const one of cases.filter((each) => each.expect.json)) {
    test(`${one.name} is ${one.expect.json}`, () => {
        const validate = validatorOf(schema);
        assert.equal(validate(one.instance), one.expect.json === 'valid', JSON.stringify(validate.errors));
    });
}

const audio = genJsonSchema(model, { forClass: AUDIO });

test('a subtype schema refers to its root\'s published definition and fixes the Type value', () => {
    assert.deepStrictEqual(
        [audio.allOf[0].$ref, audio.properties.assetStructureType.const, '$id' in audio],
        [`${raw.version.json.schemaVersion}${json.definitionPath(STRUCTURE)}`, 'digital.audio', false],
    );
});

test('a subtype schema accepts its own value and keys, and refuses another value or a key it does not allow', () => {
    const allowed = audio.properties.assetStructureProperties.properties;
    const other = Object.keys(structureDef.properties.assetStructureProperties.properties).find((key) => !(key in allowed));
    assert.ok(other, 'the root allows a key the subtype does not');
    const validate = validatorOf(audio);
    const refusedAt = ((instance, path) => {
        validate(instance);
        return (validate.errors ?? []).filter((one) => one.instancePath.startsWith(path)).map((one) => one.keyword);
    });
    assert.deepStrictEqual(refusedAt({ assetStructureType: 'digital.audio', assetStructureProperties: {} }, '/assetStructure'), []);
    assert.ok(refusedAt({ assetStructureType: 'digital.image' }, '/assetStructureType').includes('const'), 'another Type value');
    assert.ok(refusedAt({ assetStructureType: 'digital.audio', assetStructureProperties: { [other]: null } }, '/assetStructureProperties').includes('additionalProperties'), 'a key not allowed');
});
