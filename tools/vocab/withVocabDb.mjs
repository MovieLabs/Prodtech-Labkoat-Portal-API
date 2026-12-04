/**
 * Connect to the vocabulary database, run one piece of work, and close the connection.
 *
 * ```js
 * import { withVocabDb } from '../tools/vocab/withVocabDb.mjs';
 * import { allTerms } from '../src/vocabulary/store/read.js';
 * const terms = await withVocabDb(() => allTerms());
 * ```
 *
 * Credentials come from AWS Secrets (`config.SECRET_ARN`), as the server's do. The database is the
 * live, shared `app_config`: a script that writes through this changes it for everyone.
 *
 * For a script run from the repo root: `node .scratchpad/x.mjs` or `node tools/...`.
 */

import { awsSecrets } from 'mlHelpers';

import config from '../../src/config.js';
import { closeVocabMongo, initializeVocabMongo } from '../../src/vocabulary/store/mongoConnection.js';

/**
 * @template T
 * @param {function(): Promise<T>|T} work - Runs once the connection is open
 * @returns {Promise<T>} What `work` returned
 */
export async function withVocabDb(work) {
    const secrets = await awsSecrets({ region: config.AWS_REGION, arn: config.SECRET_ARN });
    await initializeVocabMongo({
        username: secrets.FMAM.FMAM_MONGO_USER,
        password: secrets.FMAM.FMAM_MONGO_PASSWORD,
        mongoUrl: config.VOCAB_MONGO_URL,
    });
    try {
        return await work();
    } finally {
        await closeVocabMongo();
    }
}
