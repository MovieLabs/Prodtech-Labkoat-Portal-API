/**
 * Provides configuration variables for different environments
 *
 * A set of default variables and values can be provided, which are then overwritten based on the current env setting
 *
 * @function config
 * @returns {Object} // A set of constants based on the current runtime environment
 */

const configEnv = {
    default: {
        JWKS_URI: 'https://cognito-idp.us-west-2.amazonaws.com/us-west-2_EW6OVSs8M/.well-known/jwks.json',
        USER_POOL_ID: 'us-west-2_EW6OVSs8M',
        CLIENT_ID: '7mo1c0om06ubavs3d30jhak2mj',
        ISSUER: 'https://cognito-idp.us-west-2.amazonaws.com/us-west-2_EW6OVSs8M',
        AUDIENCE: '7mo1c0om06ubavs3d30jhak2mj',
        FMAM_URL: 'https://service.labkoat.media/fmam/api',
        GRAPHQL_URL: 'https://service.labkoat.media/fmam/graphql',
        // The machine credential this service presents to fMam, a Cognito client_credentials grant.
        // The token endpoint is on the pool's hosted domain, not the issuer host.
        COGNITO_TOKEN_URL: 'https://us-west-2ew6ovss8m.auth.us-west-2.amazoncognito.com/oauth2/token',
        COGNITO_M2M_SCOPE: 'labkoat/fmam.access',
        COGNITO_M2M_CLIENT_ID: '30l6v3jcm9v3jcunvb3jinco3m', // app client 'api.services.labkoat'
        // The machine credential this service accepts for the vocabulary, apart from the one it
        // presents to fMam. Cognito keeps them apart: each app client may request only its scope.
        COGNITO_VOCAB_SCOPE: 'labkoat/vocab.read',
        COGNITO_VOCAB_CLIENT_ID: '', // app client 'api.vocab.labkoat' — set once it exists

        // Greenlight submissions: held in memory until published, or until they expire unread
        GREENLIGHT_TTL_MS: 24 * 60 * 60 * 1000,
        GREENLIGHT_MAX_PER_ORGANISATION: 100,
        // Machine clients that may post submissions, by Cognito app client id, each with the
        // organisation it posts for and the name the Portal shows.
        GREENLIGHT_SCOPE: 'labkoat/greenlight.submit',
        GREENLIGHT_CLIENTS: {
            '7en94ns9aa9l4qsljd80f4djaq': { organisation: 'greenlight', name: 'Greenlight service' }, // greenlight.greenlight
        },
        // Where an approved submission is sent: a FIFO SQS queue in another organisation's account,
        // reached by assuming their role, which must trust this process's identity.
        GREENLIGHT_QUEUE_URL: process.env.GREENLIGHT_QUEUE_URL
            || 'https://sqs.us-west-2.amazonaws.com/792207722107/workflow-test.fifo',
        GREENLIGHT_QUEUE_ROLE_ARN: process.env.GREENLIGHT_QUEUE_ROLE_ARN
            || 'arn:aws:iam::792207722107:role/LaunchApp',
        GREENLIGHT_MESSAGE_GROUP: 'workflow', // FIFO: messages in one group are delivered in order

        // Who a caller is, in words: an access token's `sub` and `username` are an opaque uuid, and
        // this endpoint answers with the person's name for the token presented to it.
        COGNITO_USERINFO_URL: 'https://us-west-2ew6ovss8m.auth.us-west-2.amazoncognito.com/oauth2/userInfo',
        // The cluster fMam uses. The service's own login (`mongoLogin`, Atlas user `labkoat-api`)
        // reaches only the three databases below. Another environment names its own.
        VOCAB_MONGO_URL: 'mongodb+srv://${username}:${password}@ml-prodtech.inwvg0.mongodb.net/?appName=ML-Prodtech',
        VOCABULARY_DB: 'vocabulary',
        MODEL_DB: 'model',
        APP_CONFIG_DB: 'app_config',
        AWS_REGION: 'us-west-2',
        // Pipeline execution, in worker threads in this process: these bound what one run can cost
        // the gateway.
        PIPELINE_MAX_UPLOAD_BYTES: 2 * 1024 * 1024 * 1024, // 2 GB — camera-adjacent deliveries are large
        PIPELINE_WORKER_COUNT: 2,
        PIPELINE_WORKER_MEMORY_MB: 1024, // A runaway parse kills its worker, not the pod
        PIPELINE_RUN_TIMEOUT_MS: 15 * 60 * 1000,
        PIPELINE_RUN_TTL_MS: 30 * 60 * 1000, // How long a finished run stays readable
        // Where pipeline and ingest uploads go: 's3' (deployed) or 'local', a directory on this
        // machine. Overridable from Labkoat-API/.env.
        PIPELINE_STORAGE: process.env.PIPELINE_STORAGE || 's3',
        // The bucket, by project: <project>/<pipelineId>/<filename>; a project may name its own.
        // Keep versioning enabled on it: uploads overwrite in place.
        PIPELINE_BUCKET: process.env.PIPELINE_BUCKET || 'labkoat-project',
        // The directory 'local' storage uses, resolved against Labkoat-API. A reference resolving
        // outside it is refused.
        PIPELINE_LOCAL_ROOT: process.env.PIPELINE_LOCAL_ROOT || '.pipeline-local',
        SECRET_ARN: {
            LABKOAT: 'arn:aws:secretsmanager:us-west-2:113736696237:secret:labkoatportal.spi-K7k7fd',
        },
        // projects: {
        //     nbc: 'NBC',
        //     europa: 'Europa1',
        //     hsm: 'POC6',
        //     rebelFleet: 'RebelFleet',
        //     yamdu: 'Yamdu',
        //     filmustage: 'filmustage',
        // },
    },
    local: {
        FMAM_URL: 'http://localhost:4001/fmam/api', // fMam running on localhost
        GRAPHQL_URL: 'http://localhost:4001/fmam/graphql', // fMam graphQl running on localhost
        // No bucket needed to develop against. Set PIPELINE_STORAGE=s3 in Labkoat-API/.env to use
        // the project's real bucket from here instead.
        PIPELINE_STORAGE: process.env.PIPELINE_STORAGE || 'local',
    },
    aws: {},
};

// Determine the current runtime environment from the cli arguments and validate it against the available environments
const { argv } = process; // env argument should be set in the command line
const argEnv = argv.filter((arg) => arg.includes('env='))
    .map((arg) => arg.replace('env=', ''))[0];
const envNames = Object.keys(configEnv);
const env = (envNames.includes(argEnv)) ? argEnv : 'default';

// Create the base set of constants using the default setting combined with the current environment setting
const environment = { ...configEnv.default, ...configEnv[env] };
console.log(`Environment: ${env}`);

// Create the return object using getters for each constant
const config = Object.keys(environment)
    .reduce((c, key) => Object.defineProperty(c, key, {
        get() {
            return environment[key];
        },
    }), {});

export default config;
