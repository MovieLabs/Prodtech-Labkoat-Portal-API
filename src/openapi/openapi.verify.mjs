/**
 * The spec describes the routes the vocabulary router serves, both ways (ADR-0006, type 8).
 *
 * The router is read as text, not imported, because importing it pulls in the database and the
 * token validators; every route in it is written `router.method('path'`.
 */

import { readFileSync } from 'fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

import YAML from 'yaml';

const here = dirname(fileURLToPath(import.meta.url));
const MOUNT = '/api/vocab/v1';
const METHODS = ['get', 'post', 'put', 'delete', 'patch'];

const spec = YAML.parse(readFileSync(join(here, 'openapi.yaml'), 'utf8'));
const router = readFileSync(join(here, '..', 'routes', 'vocab-v1-router.js'), 'utf8');

/** `/terms/:id` in the router is `/terms/{id}` in the spec. */
const asSpecPath = ((path) => MOUNT + path.replace(/:([A-Za-z0-9_]+)/g, '{$1}'));
const served = new Set([...router.matchAll(/router\.(get|post|put|delete|patch)\(\s*'([^']+)'/g)]
    .map(([, method, path]) => `${method.toUpperCase()} ${asSpecPath(path)}`));
const described = new Set(Object.entries(spec.paths ?? {}).flatMap(([path, operations]) => Object.keys(operations)
    .filter((key) => METHODS.includes(key))
    .map((method) => `${method.toUpperCase()} ${path}`)));

test('the router\'s routes are found', () => assert.ok(served.size > 0, 'the route pattern has stopped matching'));
test('every route served is in the spec', () => assert.deepStrictEqual([...served].filter((route) => !described.has(route)).sort(), []));
test('every route the spec describes under the mount is served', () => assert.deepStrictEqual(
    [...described].filter((route) => route.includes(MOUNT) && !served.has(route)).sort(),
    [],
));
