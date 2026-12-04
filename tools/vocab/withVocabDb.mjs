/**
 * Connect to the service's databases, run one piece of work, and close the connection.
 *
 * ```js
 * import { withVocabDb } from '../tools/vocab/withVocabDb.mjs';
 * import { allTerms } from '../src/vocabulary/store/read.js';
 * const terms = await withVocabDb(() => allTerms());
 * ```
 *
 * Credentials come from AWS Secrets (`config.SECRET_ARN`), as the server's do. The database is the
 * live ones the configuration names (`VOCABULARY_DB`, `APP_CONFIG_DB`): a script that writes
 * through this changes them for everyone. `work` is given both, for a script that needs a handle.
 *
 * For a script run from the repo root: `node .scratchpad/x.mjs` or `node tools/...`.
 */

import { awsSecrets } from 'mlHelpers';

import config from '../../src/config.js';
import { closeDatabase, connectDatabase } from '../../src/database.js';

/**
 * @template T
 * @param {function(import('../../src/database.js').Databases): Promise<T>|T} work - Runs once
 *   the connection is open
 * @returns {Promise<T>} What `work` returned
 */
export async function withVocabDb(work) {
    const secrets = await awsSecrets({ region: config.AWS_REGION, arn: config.SECRET_ARN });
    const databases = await connectDatabase({
        username: secrets.FMAM.FMAM_MONGO_USER,
        password: secrets.FMAM.FMAM_MONGO_PASSWORD,
        mongoUrl: config.VOCAB_MONGO_URL,
    });
    try {
        return await work(databases);
    } finally {
        await closeDatabase();
    }
}
