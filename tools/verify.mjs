/**
 * Run every check script under `src/`, `pipelines/` and `tools/`, and fail if any fails.
 *
 * - `npm run verify` runs the `*.verify.mjs` scripts. **None may reach a network service**: CI runs
 *   them without credentials.
 * - `npm run check:db` (`--db`) runs the `*.db-check.mjs` scripts, which need Mongo. It starts one
 *   in-memory server and passes it to each in `CHECK_DB_URI`; each script makes its own database on
 *   it (`tools/db/checkDatabase.mjs`). No check touches the live database.
 *
 * Each script is a plain node program that throws on failure and prints one summary line on success.
 * Each runs in its own process, one after another, so one that throws names itself.
 */

import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = join(import.meta.dirname, '..');
const database = process.argv.includes('--db');
const suffix = database ? '.db-check.mjs' : '.verify.mjs';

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
        return entry.name.endsWith(suffix) ? [path] : [];
    });
}

const checks = ['src', 'pipelines', 'tools'].flatMap((dir) => checksIn(join(root, dir))).sort();

const server = database ? await (await import('./db/checkDatabase.mjs')).startCheckServer() : null;
const env = server ? { ...process.env, CHECK_DB_URI: server.getUri() } : process.env;

/**
 * Run one check script to completion.
 *
 * Asynchronous because this process owns the in-memory server under `--db`: blocking here would stop
 * it reading the server's output, and the server would stall once that pipe filled.
 *
 * @param {string} path
 * @returns {Promise<{status: number, stdout: string, stderr: string}>}
 */
function run(path) {
    return new Promise((resolve) => {
        const child = spawn(process.execPath, [path], { cwd: root, env });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk) => {
            stdout += chunk;
        });
        child.stderr.on('data', (chunk) => {
            stderr += chunk;
        });
        child.on('close', (status, signal) => resolve({
            status, signal, stdout, stderr,
        }));
    });
}

const failed = [];
for (const path of checks) {
    const name = relative(root, path);
    const {
        status, signal, stdout, stderr,
    } = await run(path);
    if (status === 0) {
        console.log(`  ok   ${name}  ${stdout.trim().split('\n').at(-1)}`);
    } else {
        console.log(`  FAIL ${name} (exit ${status ?? signal})\n${stdout}${stderr}`);
        failed.push(name);
    }
}

await server?.stop();

console.log(`\n${checks.length - failed.length} of ${checks.length} check scripts passed`);
process.exit(failed.length ? 1 : 0);
