/**
 * What a settings write is turned into, and how stored rows are read back (ADR-0006, types 1
 * and 2). The Mongo half runs every change through these two functions and does nothing of its own.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
    MAX_CHANGES, MAX_VALUE_BYTES, settingChanges, settingsDocument,
} from './settings.js';

const ACCEPTED = [
    ['a setting for every project', { values: { 'split.omcGraph': 0.6 } }, [{ project: '', key: 'split.omcGraph', value: 0.6 }]],
    ['a setting for one project', { projects: { alpha: { 'merge.setup': { ignoreCase: true } } } }, [{ project: 'alpha', key: 'merge.setup', value: { ignoreCase: true } }]],
    ['null is a value like any other', { values: { currentProject: null } }, [{ project: '', key: 'currentProject', value: null }]],
    ['an empty body changes nothing', {}, []],
];
for (const [name, body, wanted] of ACCEPTED) test(name, () => assert.deepStrictEqual(settingChanges(body), wanted));

const many = Object.fromEntries(Array.from({ length: MAX_CHANGES + 1 }, (_, at) => [`k${at}`, at]));
const REFUSED = [
    ['not an object', [], ['The body must be an object of `values` and `projects`']],
    ['a name Mongo would read as an operator', { values: { $set: 1 } }, ['"$set" cannot be a setting\'s name']],
    ['a project that is not an object of settings', { projects: { alpha: 3 } }, ['The settings for project "alpha" must be an object']],
    ['a value too large', { values: { big: 'x'.repeat(MAX_VALUE_BYTES) } }, [`"big" is ${MAX_VALUE_BYTES + 2} bytes; the most is ${MAX_VALUE_BYTES}`]],
    ['too many in one write', { values: many }, [`${MAX_CHANGES + 1} settings in one write; the most is ${MAX_CHANGES}`]],
    ['every problem is reported, not only the first', { values: { $a: 1, $b: 2 } }, ['"$a" cannot be a setting\'s name', '"$b" cannot be a setting\'s name']],
];
for (const [name, body, errors] of REFUSED) {
    test(`refused: ${name}`, () => assert.throws(() => settingChanges(body), { name: 'ValidationError', errors }));
}

test('rows read back in the shape they were sent', () => assert.deepStrictEqual(settingsDocument([
    { project: '', key: 'currentProject', value: 'alpha' },
    { project: 'alpha', key: 'import.tab', value: 'merge' },
    { project: 'alpha', key: 'import.dataset', value: 'staging' },
]), {
    values: { currentProject: 'alpha' },
    projects: { alpha: { 'import.tab': 'merge', 'import.dataset': 'staging' } },
}));
test('nothing stored reads back empty', () => assert.deepStrictEqual(settingsDocument([]), { values: {}, projects: {} }));
