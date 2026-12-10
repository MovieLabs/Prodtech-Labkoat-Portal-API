# CLAUDE.md

Guidance for Claude Code (claude.ai/code) working in this repository.

> Cross-repo context loads from the parent `MovieLabs-POC/CLAUDE.md`, whose table names the doc to
> read in `MovieLabs-POC/docs/`: the OMC record, omc-util sharing and releases, deployment, pipelines.

## Where to look

| Before you… | Read |
|---|---|
| touch the vocabulary: terms, views, facets, writes, arrangements, Dictionaries, ids, exports, drift | `docs/vocabulary.md` |
| touch the edges: the Edge Editor's records, names, qualifiers, spread edges | `docs/edges.md` |
| touch the meta-model: Versions, records, model.json, serializations, the seed | `docs/model.md` |
| change how the vocabulary, the edges or a store is shaped | `docs/adr/` (cited as ADR-000N), `GLOSSARY.md` |
| name or define a Vocabulary or Meta-model word, here or in the Portal | `GLOSSARY.md`, the one glossary for both |

---

## What this is

**Labkoat-API** is the Express REST gateway (port 8080) that the Portal talks to. Everything the
browser needs goes through here: it proxies OMC reads and writes to fMam, serves the vocabulary out
of MongoDB, and **runs the processing pipelines in worker threads**.

The package is `service`, the GitHub remote `Prodtech-Labkoat-Portal-API`, the ECR image
`ml-prodtech-portal-api`. Do not "fix" those strings.

ES modules (`"type": "module"`), plain `.js` throughout.

---

## Commands

```bash
npm install
npm start                # === node app.js — port 8080
node app.js
npm run lint             # eslint, then knip: a file or export nothing imports fails (`@public` keeps an export)
npm test                 # the pipeline tests — PIPELINE_FIXTURES=.. to include the fixture ones
npm run verify           # every *.verify.mjs under src, pipelines and tools, offline
npm run check:db         # every *.db-check.mjs, against an in-memory Mongo
npm run check:live       # read-only, live: every view id the code or the data names exists
npm run migrate -- status | rehearse | apply --write  # every database's migrations (see below)
npm run check            # lint, test, verify and check:db, as CI runs them
npm run pipeline -- <cmd>  # the pipeline CLI (pipelines/cli.js)
npm run greenlight -- post <file.json> | list | publish <id>  # SRP login, then the submission routes
npm run greenlight -- post <file.json> --client  # post as a machine: the client_credentials grant
npm run greenlight -- peek [--delete]  # read the workflow SQS queue, leaving messages in place unless --delete

npm run link:local       # links omc-util
npm run unlink:local
```

`npm test` covers `pipelines/`; the service code is checked by the `*.verify.mjs` scripts, which
`npm run verify` runs together (`verify:<name>` runs one). A `*.verify.mjs` runs offline. One that
needs Mongo is a `*.db-check.mjs`: it takes an empty in-memory database from `checkDatabase()`
(`tools/db/checkDatabase.mjs`), and `npm run check:db` runs them all on one server. Only `check:live`
reads the live database, and it writes nothing. The `mongod` binary is downloaded on first use into `~/.cache/mongodb-binaries`;
on Windows on ARM it is the x64 build. See `pipelines/CLAUDE.md` for the fixtures.

**The stores are handed their database** (ADR-0004). `src/database.js` opens one Atlas connection
as the Atlas user `labkoat-api` (`mongoLogin`) and hands the vocabulary `vocabulary`, the model
store `model`, and the edges and user settings `app_config`. A store never opens one itself. A
script that needs the live databases uses `withDatabases` (`src/database.js`), which
connects, passes its work all three, and closes.

`app.js` is the entry point; it imports `src/api-server.js`.

### Linking, and the lockfile trap

The one sibling working copy this repo links is omc-util:

```bash
cd ../omcUtil && npm link    # once per machine
npm run link:local
```

- **Any `npm install` here destroys the link** and silently restores whatever the lockfile pins.
  Re-run `link:local`.
- **Check `git status` after any link** and do not commit lockfile churn that is only an artefact
  of linking.

---

## Architecture

### Entry flow

`app.js` → `src/api-server.js`: AWS secrets → cookie-parser / json / urlencoded / static / CORS →
`routeLog` → routers → `/:universalURL` catch-all raising `InvalidRoute` → `errorHandler`.

### Routes

| Mount | Router | Purpose |
|---|---|---|
| `/api/admin` | `admin-router` | projects (GET/POST/PATCH/DELETE), `DELETE /reset`, mapping templates |
| `/api/omc/v1` | `omc-router` | OMC entities + GraphQL — mostly a proxy to fMam |
| `/api/vocab/v1` | `vocab-v1-router` | Terms, collections, views, facets, generators and usage — read *and write*, backed by Mongo |
| `/api/vocab/v1` | `vocab-edges-v1-router` | **The same mount**: `/edge-settings`, `/edge-classes`, `/edge-predicates`, `/edges`, plus the edges' own `/edges/check`, `/edges/accept`, `/edges/formats`, `/edges/publish` |
| `/api/model/v1` | `model-v1-router` | the meta-model: Versions, their records, model.json, snapshots |
| `/api/greenlight` | `greenlight-router` | the Portal's Greenlight tab: `POST /ping` echoes the body and the caller; `/submissions` holds JSON a script posts until its sender publishes it from the Portal |
| `/api/pipeline/v1` | `pipeline-router` | catalog, upload, run, run status, cancel |
| `/api/ingest/v1` | `ingest-router` | upload, process, process status — files as OMC assets |
| `/api/templates` | `templates-router` | saved templates: CSV mappings, queries, projections |
| `/api/user/v1` | `user-v1-router` | `GET`/`PATCH /settings`: the signed-in user's remembered preferences |

Every route is guarded by `awsJwtValidator` (Cognito) from `mlHelpers` except two, deliberately:
`POST /api/omc/v1/identifier`, and `/api-docs`, which serves the OpenAPI description a client needs
before it has a token.

`omc-router` mirrors fMam's write verbs, and the distinction matters:
`POST /update` **merges** into what fMam holds; `PUT /update` **replaces** — the payload *is* the
entity. `DELETE /edge` is a separate route from `DELETE /update`.

### Controllers (`src/controllers/`)

- `admin/` — `projects.js`, `templates.js`
- `omc/omc-controller.js`, `fMamFetch.js` — the fMam proxy
- `pipeline/` — `pipeline-controller.js`, `ingest-controller.js`
- `greenlight/greenlight-controller.js`

### The pipeline runner (`src/pipeline/`)

This is the part of the repo with the most design in it. Pipelines themselves live in
**`pipelines/`**, at the top level and not under `src/` (one letter from this directory). This
directory is the machinery that runs them.

**`pipelines/` is kept apart from the service code:** the service reaches it only through the
`package.json` aliases `#pipelines` (the worker) and `#pipelines/catalog` (the controller, lazily),
a pipeline imports nothing from `src/`, and ESLint enforces both. Pipelines resolve this repo's omc-util, so there is one version, not two. See
`pipelines/CLAUDE.md`.

| Module | Role |
|---|---|
| `workerPool.js` | bounded pool of worker threads |
| `runner.worker.js` | the worker entry — loads a pipeline from the catalogue and runs it |
| `jobStore.js` | in-memory record of runs |
| `storage.js` | uploads, S3 or local |
| `secrets.js` | resolves a pipeline's named credentials |
| `projectConfig.js` | per-project pipeline settings |
| `mappingTemplates.js` | resolves a project's mapping templates at dispatch |
| `assetIdentity.js` | identity for ingested asset files |

**Worker threads, not a separate service and not in-process.** Each worker is its own V8 isolate, so
a pipeline chewing through a large PDF does not block the gateway's event loop; `resourceLimits`
bounds what a runaway parse can allocate, so the worker dies rather than the pod; and `terminate()`
gives real cancellation, which async work on the main thread cannot.

**Runs are disposable.** A run is dead once its OMC has reached the Portal's Staging model, so
nothing is persisted, there is no history, and a restart loses whatever was in flight. This is a
deliberate proof-of-concept choice, not an omission.

> **The consequence a deployment must respect: `POST /run` and `GET /run/:runId` must reach the same
> process.** These routes are only correct on a **single replica** — with more than one, a poll can
> land on a process that never saw the run and answers 404. Pin the replica count or use session
> affinity at the ingress.

`jobStore` sweeps expired runs on every write, so there is no timer to leak and an idle process does
no work.

**The upload route bypasses `express.json`** because it is `multipart/form-data` — that middleware
only claims `application/json`, so the raw stream reaches busboy untouched, which is what lets a
multi-gigabyte delivery stream to S3 rather than buffer in memory.

### Greenlight submissions (`src/greenlight/`)

A person or a machine posts JSON blocks from a script, and someone in the same organisation
publishes each one later from the Portal's Greenlight tab. The contract is
`Labkoat-Portal/docs/greenlight-contract.md`; `tools/greenlight/greenlight.mjs` is the harness and
the example to hand over.

- **A group name is `<organisation>:<permission>,<permission>…`**; a bare name is an organisation
  (`parseGroup` in `access.js`). `labkoat:greenlight` is organisation `labkoat`, not Greenlight.
- **Greenlight organisations are those `GREENLIGHT_CLIENTS` names**: each entry maps a machine
  client's id to an organisation and a display name. Today that is `greenlight`, with app client
  `greenlight.greenlight`.
- **Jobs are held by organisation, not by person.** Anyone with a group in that organisation lists
  and publishes all of its jobs; each records `submittedBy` for the Portal. Members of other
  organisations get a 403. Checked with `cognitoValidator`, not `awsJwtValidator`, which would
  demand a `labkoat` group. A person may post too, signing in with `USER_SRP_AUTH` against the
  Portal's app client.
- **Machines may only post**, for their configured organisation. Each has its own Cognito app
  client, allowed only `GREENLIGHT_SCOPE` (`labkoat/greenlight.submit`) with client_credentials,
  and must be listed in `GREENLIGHT_CLIENTS` before its tokens are accepted. The API never holds a
  client's secret. Listing and publishing take a person, so every job is approved by someone.
- **In memory, like pipeline runs**: lost on restart, correct only on a single replica, swept after
  `GREENLIGHT_TTL_MS`.
- **Publishing sends the JSON to another organisation's FIFO SQS queue** (`queue.js`), by assuming
  their role with whatever identity the process has: the pod's service-account role in the
  cluster, a developer's own credentials locally. **Both sides must allow it**: their role's trust
  policy names each identity, and on ours the identity needs `sts:AssumeRole` on their role ARN.
  The body is `workflowMessage`: their `header` (`WORKFLOW_HEADER`), with the posted JSON as
  `body.contents.pullData`. The job id is the deduplication id, so a retried approval is not
  delivered twice.
- `npm run verify:greenlight` checks the gate, the store and the controllers without a token.

### User settings (`src/user/`)

The Portal's preference store keeps the settings it marks `preference` in the reader's own record
here, so they follow the reader between machines. `GET /api/user/v1/settings` returns
`{ values, projects }`; `PATCH` takes the same shape with only the settings that changed. A null is
stored, not treated as a removal, so a setting cleared in one browser reads back cleared in another.

- **Keyed by the token's `sub`**, and people only: a machine token has no user to hold settings for.
- **One document per user, project and setting** in `user_settings` (database `app_config`), so two browsers writing different settings never overwrite each other and the
  same setting ends with whichever wrote last. Keys contain dots, which is the other reason they are
  stored as values rather than as field paths.
- **The service does not interpret a setting.** It enforces only the limits in `settings.js` (name
  length, value size, changes per write); the Portal decides whether a value is still usable.
- `npm run verify:user-settings` checks the request parsing and the read-back shape.

### Credentials

A pipeline declares what it needs **by name** (`secrets: ['yamdu']`) and never learns where it is
kept — `src/pipeline/secrets.js` decides. `credentialsFor()` returns
`{ name, source: 'service'|'user', provider }`, and `pipeline-controller.js` decorates each catalogue
entry with it, so a client can offer the right login for a pipeline it has never seen.

- **Yamdu is service-owned** — read from AWS Secrets Manager at boot. Never on a project record,
  never sent to the browser.
- **Frame.io is user-supplied** — the Portal logs the user in against Adobe IMS and sends the access
  token with the run request; it is handed to the worker and never persisted.

Non-secret per-project values (a Yamdu or Frame.io project id) go in the project's `settings`
instead.

### The wire contracts live in the Portal

`/api/pipeline/v1` and `/api/ingest/v1` are specified in
`Labkoat-Portal/src/Components/Omc/Import/Pipeline/CONTRACTS.md` and `…/Ingest/CONTRACTS.md`, and the
Portal's mocks implement them exactly. Both routers carry a JSDoc pointer to their file. **Change a
shape here and change it there**; ingest is a separate namespace over the same storage, job-store and
worker modules, so the ingest UI keeps its own contract.

### Migrations

**Every database's structure comes from its migrations, and startup writes nothing** (ADR-0003).
Each database has a set of migrations and a ledger recording which it has had, all on one runner
(`src/migrations.js`), listed together in `src/migrationSets.js` and applied in that order:

| Database | Set | Ledger | Migrations |
|---|---|---|---|
| `vocabulary` | `src/vocabulary/migrations/` | `vocab_migrations` | `0000-indexes`, `0001-facet-seeds`, `0002-dictionaries`, `0003-reference-indexes` |
| `model` | `src/model/migrations/` | `model_migrations` | `0000-indexes` |
| `app_config` | `src/app/migrations.js` | `labkoat_api_migrations` | `0000-indexes` (edges and user settings) |

A new database is built by applying all of them, as `checkDatabase()` does for every check; at boot
the server only warns of any a database lacks (`migrationsStatus`).

```bash
npm run migrate -- status                    # applied and pending, read-only
npm run migrate -- rehearse                  # apply to an in-memory copy; report in .scratchpad/migrate-rehearsal.md
npm run migrate -- apply --write [--nobody-editing]
```

- **A migration** is `{ id, title, compatible, up }`, and returns a summary for the ledger.
  - **A vocabulary migration** gets `up({ work })` and makes its changes through that unit of work,
    as actor `migration:<id>`. Applying commits that work and the ledger entry in one transaction,
    and settles membership in it. A record changed while it runs refuses it whole; apply it again.
  - **The others' `up` is called directly**, and its ledger entry written after. It is not
    all-or-nothing, so it must be safe to run again.
  - **A model migration shapes the database.** A change a Version's records need is a Version
    migration (`store/migrations.js`, `tools/model/version-migrate.mjs`).
- **`compatible: false`** (the code deployed cannot read the data afterwards, or before) needs
  `--nobody-editing`.
- **An applied migration is history.** Change what it did by adding another. A change to
  `FACET_SEEDS` reaches an existing store by a new migration calling `addFacetSeeds(work)`.
- **Rehearse before applying, and read the report.** It copies what each set names (`copied`), and
  lists every vocabulary record each migration changes and every index each creates.

### Auth

Cognito issues every token: the user tokens the Portal presents, and the machine token this service
presents to fMam (a client_credentials grant; `serviceToken.setup` in `api-server.js`).

---

## Configuration

`src/config.js` merges a `default` block with an environment override selected by a CLI arg
(`env=local` / `env=aws`). Notable keys:

- Cognito: `JWKS_URI`, `USER_POOL_ID`, `CLIENT_ID`, `ISSUER`, `AUDIENCE`
- Downstream: `FMAM_URL`, `GRAPHQL_URL` (localhost:4001 in local mode)
- Mongo: `VOCAB_MONGO_URL` (the cluster), `VOCABULARY_DB` (`vocabulary`), `MODEL_DB` (`model`), `APP_CONFIG_DB` (`app_config`)
- Cognito machine token: `COGNITO_TOKEN_URL`, `COGNITO_M2M_CLIENT_ID`, `COGNITO_M2M_SCOPE`
- Pipelines: `PIPELINE_WORKER_COUNT` (2), `PIPELINE_WORKER_MEMORY_MB` (1024),
  `PIPELINE_RUN_TIMEOUT_MS` (15 min), `PIPELINE_RUN_TTL_MS` (30 min — how long a finished run stays
  readable), `PIPELINE_MAX_UPLOAD_BYTES` (2 GB)
- Storage: `PIPELINE_STORAGE` (`s3` in aws, `local` in local mode), `PIPELINE_BUCKET`
  (`labkoat-project`), `PIPELINE_LOCAL_ROOT`
- `SECRET_ARN.LABKOAT` — AWS Secrets Manager, read at startup: the Cognito machine secret, and
  `LABKOAT_MONGO_USER`/`LABKOAT_MONGO_PASSWORD` (Atlas user `labkoat-api`, `readWrite` on
  `vocabulary`, `model` and `app_config` only).

---

## Code style

ESLint flat config (`eslint.config.js`) with the `@stylistic` plugin, matching the other backends:
4-space indentation, single quotes, semicolons, trailing commas on multiline, `prefer-const`,
`no-var`, `prefer-template`, `object-shorthand`, import ordering builtin → external → internal →
parent → sibling → index (alphabetized), unused vars prefixed `_` allowed, `no-console: off`.

JSDoc is preferred; the pipeline modules are documented with `@namespace namespace:LabkoatApi.*` and
are worth reading before changing them — most of the design rationale is written down there rather
than here.

---

## CI/CD

Push to `main` triggers `.github/workflows/node-app.yml`: Docker build → push to AWS ECR
`ml-prodtech-portal-api` at `113736696237.dkr.ecr.us-west-2.amazonaws.com` → repository dispatch
(`event-type: new-image`) to `MovieLabs/Prodtech-ServiceMesh` for Kubernetes deployment.

**The workflow lints and tests before it builds**: `npm install` (not `npm ci`, because omc-util is
locked as `git+ssh` and the runner has no key), `npm run lint`, `npm test`, `npm run verify`, then
`npm run check:db` with the `mongod` binary cached between runs. `PIPELINE_FIXTURES` is
unset there, so the fixture tests skip: a green run does not cover the golden comparison.

**`.dockerignore` shapes the image**: no `node_modules` (so a local `npm link` cannot leak in), no
`.env`, and no `pipelines/test` or `pipelines/docs`.

**A deployed image cannot use a linked working copy.** omc-util reaches the image only as the commit
the lockfile pins.
