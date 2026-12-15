/**
 * In-memory Mongo databases for a database check (`*.db-check.mjs`), built by every migration as a
 * new environment is, and handed to the stores: the vocabulary's, the model's and the app's.
 *
 * ```js
 * import { checkDatabase } from '../../tools/db/checkDatabase.mjs';
 * const { vocabulary, model, app, close } = await checkDatabase();
 * try { ... } finally { await close(); }
 * ```
 *
 * `npm run check:db` starts one server for every check (`globalSetup`, given to `node --test`) and
 * passes it in `CHECK_DB_URI`; each check gets databases of its own on it. They run one at a time,
 * since a failpoint one check arms fires on the whole server. A check run by itself starts its own.
 *
 * The server is a one-member replica set on the Atlas cluster's Mongo series, so transactions behave
 * as they do there. Its binary is downloaded on first use and cached (`MONGOMS_DOWNLOAD_DIR`
 * names where, in CI).
 */

import { randomUUID } from 'node:crypto';

import { MongoClient } from 'mongodb';
import { MongoMemoryReplSet } from 'mongodb-memory-server-core';

import { useDatabases } from '../../src/database.js';
import { MIGRATION_SETS } from '../../src/migrationSets.js';

/**
 * The newest public release in the Atlas cluster's series. Atlas runs 8.0.39, a build MongoDB does
 * not publish for download.
 */
export const MONGO_VERSION = '8.0.38';

/**
 * Start an in-memory replica set.
 *
 * @returns {Promise<MongoMemoryReplSet>}
 */
export function startCheckServer() {
    // MongoDB publishes no Windows build for ARM; Windows on ARM runs the x64 one under emulation.
    const arch = process.platform === 'win32' && process.arch === 'arm64' ? 'x64' : process.arch;
    return MongoMemoryReplSet.create({
        binary: { version: MONGO_VERSION, arch },
        replSet: { count: 1, storageEngine: 'wiredTiger' },
        // Test commands allow failpoints, which the checks use to force a transaction retry.
        instanceOpts: [{ args: ['--setParameter', 'enableTestCommands=1'] }],
    });
}

/** The server `globalSetup` started for every check, which `globalTeardown` stops. */
let shared = null;

/** Start one server for every database check, and name it in `CHECK_DB_URI`. */
export async function globalSetup() {
    shared = await startCheckServer();
    process.env.CHECK_DB_URI = shared.getUri();
}

/** Stop the server `globalSetup` started. */
export async function globalTeardown() {
    await shared?.stop();
}

/**
 * Three new databases, the vocabulary's, the model's and the app's as in production, built by every
 * migration and handed to the stores.
 *
 * @param {object} [options]
 * @param {boolean} [options.migrate=true] - Apply every migration; without it the databases are empty
 * @returns {Promise<{vocabulary: import('mongodb').Db, model: import('mongodb').Db,
 *   app: import('mongodb').Db, close: function(): Promise<void>}>}
 */
export async function checkDatabase({ migrate = true } = {}) {
    const server = process.env.CHECK_DB_URI ? null : await startCheckServer();
    const client = new MongoClient(process.env.CHECK_DB_URI ?? server.getUri());
    await client.connect();
    const run = `check_${randomUUID().slice(0, 8)}`;
    const databases = {
        vocabulary: client.db(`${run}_vocabulary`), model: client.db(`${run}_model`), app: client.db(`${run}_app`),
    };
    useDatabases(databases);
    // Built as any new environment is: by every migration.
    if (migrate) for (const set of MIGRATION_SETS) await set.applyPending({ nobodyEditing: true });
    return {
        ...databases,
        close: async () => {
            useDatabases({ vocabulary: null, model: null, app: null });
            for (const db of Object.values(databases)) await db.dropDatabase();
            await client.close();
            await server?.stop();
        },
    };
}
