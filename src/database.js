/**
 * The service's Mongo databases, opened once and handed to each store that keeps data in them.
 *
 * The stores do not find a database for themselves. Each takes the one it is handed:
 *
 * - the vocabulary (`vocabulary/store/collections.js`), in its own database, `config.VOCABULARY_DB`
 * - the meta-model's records (`model/store/collections.js`), in its own, `config.MODEL_DB`
 * - the edges (`vocabulary/edges/collections.js`) and the users' settings (`user/settings.js`), in
 *   `config.APP_CONFIG_DB`
 *
 * The server and the command-line tools open all three on the Atlas cluster with one connection,
 * using the Mongo user from the fMam secret. The database checks hand the stores three in-memory
 * databases (`tools/db/checkDatabase.mjs`), so a store that reached into another's would fail there.
 *
 * @module database
 */

import dns from 'dns';

import { MongoClient } from 'mongodb';

import config from './config.js';
import { createModelIndexes, useModelDatabase } from './model/store/collections.js';
import { createUserSettingsIndexes, useSettingsDatabase } from './user/settings.js';
import { createEdgeIndexes, useEdgesDatabase } from './vocabulary/edges/collections.js';
import { migrationStatus } from './vocabulary/migrations/index.js';
import { useVocabDatabase } from './vocabulary/store/collections.js';

// Atlas is reached through a `mongodb+srv://` URL, which needs an SRV lookup, and the default
// resolver here refuses SRV queries (`querySrv ECONNREFUSED`). These match fMam. They govern only
// the `dns.resolve*` family; ordinary hostname lookups still use the OS resolver.
dns.setDefaultResultOrder('ipv4first');
dns.setServers(['8.8.8.8', '8.8.4.4', '1.1.1.1']);

/**
 * The client `connectDatabase` opened, kept so a second call reuses its pool and `closeDatabase`
 * can close it.
 *
 * @type {MongoClient|null}
 */
let client = null;

/**
 * @typedef {object} Databases
 * @property {import('mongodb').Db|null} vocabulary - The vocabulary's own
 * @property {import('mongodb').Db|null} model - The model's records' own
 * @property {import('mongodb').Db|null} app - The edges' and the users' settings
 */

/**
 * Hand each store the database it keeps its data in.
 *
 * @param {Databases} databases - `null` for any takes it away again
 */
export function useDatabases({ vocabulary, model, app }) {
    useVocabDatabase(vocabulary);
    useEdgesDatabase(app);
    useModelDatabase(model);
    useSettingsDatabase(app);
}

/** The databases on an open client, by the names the configuration gives. */
const databasesOn = ((opened) => ({
    vocabulary: opened.db(config.VOCABULARY_DB),
    model: opened.db(config.MODEL_DB),
    app: opened.db(config.APP_CONFIG_DB),
}));

/**
 * Open the Atlas connection and hand its databases to the stores. A second call while it is open
 * does nothing.
 *
 * @param {object} options
 * @param {string} options.username - From `secrets.FMAM.FMAM_MONGO_USER`
 * @param {string} options.password - From `secrets.FMAM.FMAM_MONGO_PASSWORD`
 * @param {string} options.mongoUrl - The connection template, with `${username}` and `${password}`
 *   written literally in it
 * @returns {Promise<Databases>}
 * @throws {Error} When the cluster cannot be reached
 */
export async function connectDatabase({ username, password, mongoUrl }) {
    if (client) return databasesOn(client);

    const url = mongoUrl
        .replace('${username}', encodeURIComponent(username))
        .replace('${password}', encodeURIComponent(password));
    const opened = new MongoClient(url, { family: 4, serverSelectionTimeoutMS: 5000 });
    await opened.connect();
    client = opened;

    const databases = databasesOn(client);
    useDatabases(databases);
    console.log(`Connected to MongoDB (vocabulary: ${config.VOCABULARY_DB}, model: ${config.MODEL_DB}, app: ${config.APP_CONFIG_DB})`);
    return databases;
}

/**
 * Close the connection `connectDatabase` opened and take the databases away from the stores.
 *
 * @returns {Promise<void>}
 */
export async function closeDatabase() {
    if (!client) return;
    useDatabases({ vocabulary: null, model: null, app: null });
    await client.close();
    client = null;
}

/**
 * What the stores other than the vocabulary need before they serve, which is their indexes, and
 * where the vocabulary stands against its migrations. Run at boot, and by the database checks.
 *
 * **Nothing is written to the vocabulary** (ADR-0003): its structure comes from its migrations,
 * applied by `tools/vocab/migrate.mjs`. A migration this code expects and the database lacks is
 * reported, not applied.
 *
 * @returns {Promise<{pending: string[], unknown: string[]}>} The vocabulary's migrations the
 *   database lacks, and those it has that this code does not know
 */
export async function prepareDatabase() {
    await createEdgeIndexes();
    await createUserSettingsIndexes();
    await createModelIndexes();
    const { pending, unknown } = await migrationStatus();
    return { pending: pending.map((migration) => migration.id), unknown };
}
