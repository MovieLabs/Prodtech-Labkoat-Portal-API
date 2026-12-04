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
 * using the service's own login (`mongoLogin`). The database checks hand the stores three in-memory
 * databases (`tools/db/checkDatabase.mjs`), so a store that reached into another's would fail there.
 *
 * @module database
 */

import dns from 'dns';

import { awsSecrets } from 'mlHelpers';
import { MongoClient } from 'mongodb';

import { useAppMigrationsDatabase } from './app/migrations.js';
import config from './config.js';
import { MIGRATION_SETS } from './migrationSets.js';
import { useModelDatabase } from './model/store/collections.js';
import { useSettingsDatabase } from './user/settings.js';
import { useEdgesDatabase } from './vocabulary/edges/collections.js';
import { useVocabDatabase } from './vocabulary/store/collections.js';

// Public resolvers for the SRV lookup a `mongodb+srv://` URL needs, which the default resolver here
// refuses. They govern only `dns.resolve*`; hostname lookups still use the OS resolver.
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
    useAppMigrationsDatabase(app);
}

/** The databases on an open client, by the names the configuration gives. */
const databasesOn = ((opened) => ({
    vocabulary: opened.db(config.VOCABULARY_DB),
    model: opened.db(config.MODEL_DB),
    app: opened.db(config.APP_CONFIG_DB),
}));

/**
 * The service's own Atlas login, from its secret (`SECRET_ARN.LABKOAT`), as `connectDatabase` takes
 * it. The user may reach only the service's databases.
 *
 * @param {object} secrets - What `awsSecrets` returned for `config.SECRET_ARN`
 * @returns {{username: string, password: string, mongoUrl: string}}
 * @throws {Error} When the secret holds no login
 */
export function mongoLogin(secrets) {
    const { LABKOAT_MONGO_USER: username, LABKOAT_MONGO_PASSWORD: password } = secrets.LABKOAT ?? {};
    if (!username || !password) throw new Error('The Labkoat secret holds no LABKOAT_MONGO_USER and LABKOAT_MONGO_PASSWORD');
    return { username, password, mongoUrl: config.VOCAB_MONGO_URL };
}

/**
 * Open the Atlas connection and hand its databases to the stores. A second call while it is open
 * does nothing.
 *
 * @param {object} options - From `mongoLogin`
 * @param {string} options.username
 * @param {string} options.password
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
 * Read the service's secret and connect to the live databases with its login.
 *
 * @returns {Promise<Databases>}
 */
export async function connectLive() {
    const secrets = await awsSecrets({ region: config.AWS_REGION, arn: config.SECRET_ARN });
    return connectDatabase(mongoLogin(secrets));
}

/**
 * Connect to the live databases with the service's login, run `work`, and close.
 *
 * ```js
 * import { withDatabases } from '../src/database.js';
 * const terms = await withDatabases(() => allTerms());
 * ```
 *
 * @template T
 * @param {function(Databases): Promise<T>|T} work - Given the three databases
 * @returns {Promise<T>} What `work` returned
 */
export async function withDatabases(work) {
    const databases = await connectLive();
    try {
        return await work(databases);
    } finally {
        await closeDatabase();
    }
}

/**
 * Where each database stands against its migrations. Run at boot, which only warns of what it finds.
 *
 * **Nothing is written** (ADR-0003): every database's structure comes from its migrations
 * (`migrationSets.js`), applied by `tools/db/migrate.mjs`. A migration this code expects and the
 * database lacks is reported, not applied.
 *
 * @returns {Promise<Array<{store: string, pending: string[], unknown: string[]}>>} For each
 *   database, the migrations it lacks and those it has that this code does not know
 */
export async function migrationsStatus() {
    const all = [];
    for (const set of MIGRATION_SETS) {
        const { pending, unknown } = await set.status();
        all.push({ store: set.store, pending: pending.map((migration) => migration.id), unknown });
    }
    return all;
}
