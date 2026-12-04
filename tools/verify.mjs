/**
 * Run every `*.verify.mjs` check script under `src/`, `pipelines/` and `tools/`, and fail if any fails.
 *
 * `npm run verify`
 *
 * Each script is a plain node program that throws on failure and prints one summary line on success.
 * Each runs in its own process, one after another, so one that throws names itself. **None may reach
 * a network service**: CI runs them without credentials. A check that needs the live database is
 * named `*.live-check.mjs` and run by hand.
 */

import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = join(import.meta.dirname, '..');

/**
 * Every check script below a directory.
 *
 * @param {string} dir
 * @returns {string[]}
 */
function checksIn(dir) {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : checksIn(path);
        return entry.name.endsWith('.verify.mjs') ? [path] : [];
    });
}

const checks = ['src', 'pipelines', 'tools'].flatMap((dir) => checksIn(join(root, dir))).sort();
const failed = checks.filter((path) => {
    const name = relative(root, path);
    const run = spawnSync(process.execPath, [path], { cwd: root, encoding: 'utf8' });
    const summary = (run.stdout ?? '').trim().split('\n').at(-1);
    if (run.status === 0) {
        console.log(`  ok   ${name}  ${summary}`);
        return false;
    }
    console.log(`  FAIL ${name}\n${run.stdout ?? ''}${run.stderr ?? ''}`);
    return true;
});

console.log(`\n${checks.length - failed.length} of ${checks.length} check scripts passed`);
process.exit(failed.length ? 1 : 0);
