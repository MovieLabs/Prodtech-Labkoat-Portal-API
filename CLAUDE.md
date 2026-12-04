# CLAUDE.md

Guidance for Claude Code (claude.ai/code) working in this repository.

> Cross-repo context loads from the parent `MovieLabs-POC/CLAUDE.md`, whose table names the doc to
> read in `MovieLabs-POC/docs/`: the OMC record, omc-util sharing and releases, deployment, pipelines.

---

## What this is

**Labkoat-API** is the Express REST gateway (port 8080) that the Portal talks to. Everything the
browser needs goes through here: it proxies OMC reads and writes to fMam, serves the vocabulary out
of MongoDB, and **runs the processing pipelines in worker threads**.

The directory was renamed from `Prodtech-Labkoat-Portal-API-2` on 2026-07-29, but nothing else was:
the package is named `service`, the GitHub remote is still `Prodtech-Labkoat-Portal-API`, and the
ECR image is `ml-prodtech-portal-api`. Do not "fix" those strings.

ES modules (`"type": "module"`), plain `.js` throughout.

---

## Commands

```bash
npm install
npm start                # === node app.js — port 8080
node app.js
npm run lint             # eslint src pipelines tools app.js
npm test                 # the pipeline tests — PIPELINE_FIXTURES=.. to include the fixture ones
npm run verify           # every *.verify.mjs under src, pipelines and tools, offline
npm run check:db         # every *.db-check.mjs, against an in-memory Mongo
npm run migrate -- status | rehearse | apply --write  # every database's migrations (see below)
npm run move-store -- vocabulary|model [--write [--replace]]  # copy a store out of app_config (counts by default)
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
(`tools/db/checkDatabase.mjs`), and `npm run check:db` runs them all on one server. No check touches
the live database. The `mongod` binary is downloaded on first use into `~/.cache/mongodb-binaries`;
on Windows on ARM it is the x64 build. See `pipelines/CLAUDE.md` for the fixtures.

**The stores are handed their database** (ADR-0004). `src/database.js` opens one Atlas connection
as the service's own Atlas user, `labkoat-api` (`mongoLogin`), and hands each store its database:
the vocabulary its own (`VOCABULARY_DB`, `vocabulary`), the
model store its own (`MODEL_DB`, `model`), and the edges and the user settings the app's
(`APP_CONFIG_DB`, `app_config`). A store never opens one itself. The checks give each run three
databases, so a store reading another's fails there.

**Moving a store out of `app_config`** is `npm run move-store -- vocabulary` or `-- model`: a count
by default, `--write` to copy (refusing a target holding any of it), `--replace` to copy over it.
What each store takes is `STORES` in `tools/db/moveStore.mjs`. It only reads `app_config`, so going
back is deploying the code from before. Edits land in whichever database the running code uses, so
copy while nobody is editing and deploy straight after. A script that needs the live database uses `withVocabDb` (`tools/vocab/withVocabDb.mjs`).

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
| `/api/greenlight` | `greenlight-router` | the Portal's Greenlight tab: `POST /ping` echoes the body and the caller; `/submissions` holds JSON a script posts until its sender publishes it from the Portal |
| `/api/pipeline/v1` | `pipeline-router` | catalog, upload, run, run status, cancel |
| `/api/ingest/v1` | `ingest-router` | upload, process, process status — files as OMC assets |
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
worker modules purely so the built ingest UI stayed untouched.

### The vocabulary — one store, in Mongo

**`/api/vocab/v1` is the vocabulary.** It reads and writes terms, views and facets. **There is no
collection store**: a collection is a `member` array on the term that carries it, so
`vocab_collections` is gone and an arrangement has no identifier of its own. See the Portal's
`src/Components/Vocabulary/CLAUDE.md`.

*The store:* `src/vocabulary/{store,generators}/`, `resolve.js`, `generate.js`, `driftReport.js`,
`drift.js`, `skosCheck.js` and `src/routes/vocab-v1-router.js`. The three top-level `.js` files with
a usage block at the top — `generate.js`, `drift.js`, `skosCheck.js` — are command-line tools, not
modules the router imports. **The vocabulary has a database of its own, `vocabulary`**:
`vocab_terms`, `vocab_views`, `vocab_facets`, `vocab_history`, `vocab_counters` (the `term`
counter) and the ledger `vocab_migrations`, on the same cluster as fMam. The edges' collections (`vocab_edges`, `vocab_edge_predicates`,
`vocab_settings` and their own `vocab_counters`) stay in `app_config` and keep their prefix,
because the cluster is shared and users name their own collections there.

```bash
node src/vocabulary/generate.js --view view:media-creation --format skos-ttl --out vocab.ttl
node src/vocabulary/drift.js --schema ../omcUtil/src/omc/validation/schema/OMC-JSON-v3.0.schema.json
node src/vocabulary/skosCheck.js --view view:media-creation
```

**Every write to a term, view or facet goes through the write module** (`store/vocabularyWrite.js`,
ADR-0001), seeds and migrations included. A caller opens a unit of work for an actor
(`vocabularyWrite(actor)`), reads and changes records through it (`read`, `find`, `create`,
`change`, `put`, `remove`, `expect`), and commits once. A read sees the unit's own earlier changes,
so two edits to one document compose rather than overwrite. `commit` owns every rule of a write:

- the Dictionary invariants on each term;
- validation that refuses only the problems a write *introduces*: a record already invalid can
  still be edited, and a term cannot be deleted while something outside the write places or links it;
- stamps;
- stale writes, which refuse the commit (`ConflictError`), or under `{ onConflict: 'skip' }` (bulk
  changes, migrations) are left alone and returned in `conflicts`;
- one Mongo transaction for the records and their history entries, all sharing one batch;
- Dictionary membership: when what a view reaches may have changed, every term a view with a
  Dictionary reaches joins it inside the same transaction, so it is settled when `commit` returns.
  A term joins by `$addToSet`, leaving its stamp, so an editor holding a copy can still save it,
  and a term the commit replaces keeps any membership added beside it.

`write.js`, `bulk.js` and `replaceWith.js` decide what an edit means and never write to Mongo
themselves. Nothing else writes `vocab_terms`, `vocab_views` or `vocab_facets`.
`write.db-check.mjs` covers the module and every write function, under `npm run check:db`.

**Arrangements and reach are one module, `src/vocabulary/arrangement.js`**, pure. It holds the
shape of `member` and `fork` (`arrangementOf`, `arrangementsOf`, `rowsOf`, `withEveryRowList`) and
**reach**: which terms a view shows, through the arrangement each row brings, hidden and
status-filtered terms included. Every "which views show X" asks `reach`, over one read of every
term's arrangement (`store/arrangements.js`), never a resolution per view: `membership.js`, the
duplicates usage, `replaceWith`'s preview, `listCollections`' `inViews` and the commit itself.

- **A Dictionary holds a term whatever its status; an export does not.** Membership follows reach,
  which ignores status. `resolveView` with a status filter does not walk the arrangement of a term
  the filter leaves out, so a term arranged beneath an unapproved term is not exported until that
  term is approved, even though it is in the Dictionary. Both are deliberate: the export offers
  status choices and previews. On `view:media-creation` (published only), 16 terms sit beneath one
  proposed term this way.
- `write.db-check.mjs` checks that reach equals the resolver's `reached`, with no filter, on every
  view it builds.

**Every database's structure comes from its migrations, and startup writes nothing** (ADR-0003).
Each database has a set of migrations and a ledger recording which it has had, all on one runner
(`src/migrations.js`), listed together in `src/migrationSets.js` and applied in that order:

| Database | Set | Ledger | Migrations |
|---|---|---|---|
| `vocabulary` | `src/vocabulary/migrations/` | `vocab_migrations` | `0000-indexes`, `0001-facet-seeds`, `0002-dictionaries` |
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
- `src/vocabulary/migrations/migrations.db-check.mjs` checks the ledger, all-or-nothing application,
  the incompatible gate and `0002` on data from before it; `src/migrations.db-check.mjs` each
  database's set, and a direct migration recorded only when it succeeds.

**A one-off script against the store** wraps its work in `withVocabDb` from
`tools/vocab/withVocabDb.mjs`, which connects with the server's credentials and closes after, and hands
the work both databases. They are the live ones.

### The edges — one stored edge, two projections

`src/vocabulary/edges/` and `src/routes/vocab-edges-v1-router.js` author the relationships *between*
classes, on the same `/api/vocab/v1` mount as the terms. Two collections: `vocab_edges` and
`vocab_edge_predicates`, the registry of verbs an edge can use.

**The edges belong to the meta-model, not the vocabulary** (ADR-0002), and are to become a
Version's own records. Until then they use none of the vocabulary's store code:
- **What the edges own.** `edges/collections.js` holds their collections and indexes, mints their ids
  from the `edge` and `predicate` counters, and refuses their stale writes. `vocab_settings` holds
  only the edges' settings.
- **How they read the vocabulary.** Only through `src/vocabulary/index.js`, its declared reads.
  ESLint refuses any other import from `src/vocabulary` into `edges/`.
- **What they share with the vocabulary.** The rules of a write (`src/concurrency.js`) and CSV
  writing (`src/csv.js`) are the service's.

**An edge is one record carrying two directions**, `forward` and `reverse`, and **OMC-JSON and RDF are
two projections of it** — never two records. Each direction's names are generated from the pair and
the ends (`naming.js`), and either may be overridden by hand; `check.js` reports the difference rather
than silently preferring one.

**`check.js` reports codes and facts; `problems.js` turns each into a sentence.** Kept apart
deliberately, so the check stays a list of facts a test can compare — `npm run verify:edges` runs
`edges.verify.mjs` against a fixture. `edges.db-check.mjs` checks the writes against Mongo.

**RDF names are generated as `{verb}{Range}`, and two different pairs can therefore land on one
name** — `Realization —usedBy→ Composition` and `Depiction —usedBy→ Composition` both become
`omc:usedByComposition`. That is the `rdfConflict` problem. It is a **warning, not an error**: the
data is publishable, but **nothing can declare `owl:inverseOf` on a name that answers two different
reverses**, so the fix is a rename of one pair rather than anything the generator can do.

**An end may be narrowed to a class in a qualifier tree.** A qualifier tree is a term's own
arrangement, named in `settings.qualifiers` (`store.js`), whose members *qualify* an end but can never
be an edge end themselves — Asset Function is the case it was built for, and the reason a range cannot
simply be re-pointed at one. `classes.js` reads the trees out of the view; `qualifierFor` and
`takesQualifier` answer which apply where.

- **A narrowing is exported as `rangeOf` — `{ class, function: { path, class } }` — and never
  rewrites `ranges`.** The range stays what the class model says; the narrowing is an extra
  assertion beside it.
- **The narrowing supplies `{Range}` in the generated name**, so moving it changes what the name would
  be generated as. Anything holding a name in a form has to let go of it when the narrowing moves, or
  it posts the old name back as a hand-set override — which is how the Portal's edit form briefly
  reported a drift it had caused itself.
- Duplicate detection counts the qualifier as **part of the end** (`validate.js`), so `Asset` and
  `Asset(Script)` are different ends of otherwise identical edges.
- Three problem codes cover a tree that moves underneath a stored narrowing: `qualifierGone`,
  `qualifierNotCarried`, `qualifierRenamed`.

**A spread edge stands for every entity class below its two ends** — `{ spread: { except } }` on
an ordinary edge, all its rules in `spread.js`. It reaches each class marked `spreadTarget` (role
`entity`) at or below an end, less `except`. RDF declares its property over every class it reaches;
OMC-JSON gets one connects group marked `spread: true` over the classes that are an entityType in
their own right, which omc-util keeps as a definition and expands into rows when it loads the table,
rather than writing out a row per pairing. A concrete edge the spread already covers is reported as
`redundantInherited` with `spread: true`.

**The edges generate no Turtle or SHACL.** Their four formats are `json`, `csv`, `matrix-csv` and
`markdown`, which is why `generators/owl.js` and `edges/handoff/` were deleted. RDF and SHACL are
generated from a Version's model.json, by the meta-model below. See the parent `CLAUDE.md` and, for
what the Portal's tab draws, `Labkoat-Portal/src/Components/Vocabulary/CLAUDE.md`.

### The meta-model — Versions of records, model.json assembled from them

`src/model/` is the OMC meta-model: `openModel.js` wraps a model.json, `check.js` is the model
check, `serializations/` write it as JSON Schema, as RDF and SHACL, and as the model documents'
attributes tables, and `seed/` makes the v3.0 Version from the published schema. `npm run verify:model` and `verify:model-store` check them.

- **Ask `openModel`, never walk model.json yourself.** It answers the hierarchy (`ancestors`,
  `descendants`, `subclasses`), rows (`allRows`, `ownRows`, `holders`, `domains`), and which
  properties a datatype or vocabulary serves (`propertiesOfDatatype`, `propertiesUsing`). The hierarchy
  is indexed once when a model is opened, so a model.json must not change after it is opened, and
  the arrays it answers with are shared: copy one before changing it.
- **A property type is made and read by `classType`, `datatypeType`, `classIdOf` and `datatypeIdOf`**
  (`openModel.js`), never by writing or slicing `class:` and `datatype:` by hand. The base datatypes
  are `BASE_DATATYPES` and `NARROWABLE`.
- **A local term or edge is known by its id** (`terms.isLocal`, the format's `local:`),
  and a term's status is the vocabulary's, an edge's the Edge Editor's, each carried exactly as its
  owner names it. A local term has no status. `isSettled` is the one test of a status a release may
  carry; never map one status set onto another.

**The model and its serializations are kept apart, and must stay so.** A model record says what a
class, property, vocabulary or edge *is*; nothing in it is JSON or RDF.

- **Names come from the model name**, the term's preferred label in words. Each serialization's
  names module (`serializations/json/openJson.js`, `serializations/rdf/openRdf.js`) is the only place
  its names are made. Never name anything for JSON or RDF elsewhere, and never read the vocabulary's
  `omcToken` for a name. Only the seed reads it, to match v3.0's keys to terms.
- **What only one serialization needs goes in that serialization's block** on the record (`json`,
  `rdf`): a name override, a class's Type field, the Version's schemaVersion and layout. Model code
  never reads a block, and a serialization reads only its own. Each block's shape lives with its
  serialization (`blocks.js`). `format.js` adds the blocks to `format.schema.json`, which is the
  model's part only, and `/api/model/v1/format` serves the result.
- **`<name>Type` and `<name>Properties` are JSON's way of writing Subclasses.** They are generated
  for a class whose `json` block has a `typeField`, and are never stored as properties or vocabularies.
  The object holds the rows only some Subclasses have, and the root's own rows its block lists in
  `inPropertiesObject`: v3.0's keys any kind may carry, which are the root's in the model (and the
  root is their RDF domain) but sit in the object in JSON. Ask `openJson` (`topRows`, `bagRows`,
  `isBagged`) where a row is written, never `subclassOnlyRows`.
- **Each serialization has its own check.** Findings carry `layer` (`model`, `json`, `rdf`), and a
  serialization's error refuses a Build as a model error does.
- **A serialization shows the editor a record as it writes it** (`view.js`: its names, what each
  override replaces, and the generated fragment) and every name it gives a Version (`names`), served at
  `/api/model/v1/versions/:version/serializations/:name[/:kind/:key]`. The Portal draws each block's
  fields from its shape in `/format`, so it holds no serialization's names or rules.
- **A new serialization** is a folder under `serializations/` with its blocks, names, check, view
  and generators, listed in `serializations/index.js`. The model's part of the format does not
  change, and the editor gains its tab with no Portal change.
- **A correction to v3.0 is a decision, recorded in `seed/corrections.js`** with its reason, and
  applied to the read schema before the seed assembles. Never special-case a v3.0 bug in
  `assemble.js`; the parity report counts what each correction explains.
- **What a class is follows from where it sits, never from a field**: an Entity at or beneath the
  root Entity the Version names (`version.entity`), and otherwise a Property class (`propertyClass`). v3.0's Entity
  Properties (its `allOf` base, which the seed's reader calls `base`) are the root Entity's own rows.
- **The model has no Mixins.** v3.0 has none, so the field and its code were taken out (2026-11-13;
  the plan doc says how they worked). Bringing LinkML's `mixins` back means a format change, its
  code in every serialization, and a migration, not reviving a dormant field.
- **A row says `required`, and a list says `cardinality: {minItems, maxItems}`**; with none it holds
  one value. A required list holds at least one, in JSON as in SHACL.
- **A record's only status is `deprecated`.** A term's status belongs to the vocabulary, and the
  release cut lists every vocabulary term and Edge Editor edge that is not Published there (or
  Deprecated). A local term or edge is the Version's own and is not listed.
- **What a JSON reference holds is a JSON setting**, the Version's `json.referenceProperty`: a row every
  Entity has (in OMC, Identifier). Never find it by what JSON names a class.
- **A serialization's view of one record reads the parts of its whole-Version output, cached per Version
  (`lastMade`)**. RDF's generators build their files as parts, each knowing the records it is about
  (`ontologyParts`, `shapeParts`, `aboutKey`); never read a record's Turtle back out of a file's text.
  A check reports name clashes through `serializations/findings.js`.
- **Edge ends are the exception for now**: they still carry `placement`, `path`, `rdfName` and the
  `json`/`rdf` flags, until the Edge Editor's move onto Versions is settled.
- **Subsets are LinkML's**: the Version declares them (`version.subsets`, by name, each with a `rank` and
  an optional `title` and `description`), and each class names its own in `inSubset`; a subset does
  not pass down `is_a`. They are for readers, the docs' sections and a UI's accordions, and change
  nothing a serialization writes. They are keyed by name, not term, as LinkML's are.
- **An Entity's `presentation` is how a UI draws it**, today its colour as a swatch name
  (`blue.150`): a hue and an intensity. Which swatches there are, and their fills, are the Portal's
  (`style/entitySwatches.js`); no serialization reads it.
- **An Entity's merge key is a JSON setting** (`json.mergeKey`): each part a row path
  (`$defs/rowPath`, property ids) to a value. `genGeneralConfig` writes it as dotted JSON keys, with
  each Entity's group (its lowest-ranked subset's title) and colour: the facts omc-util's
  `generalConfig` holds.

*The store* (`src/model/store/`, `/api/model/v1`) holds every Version's records in one collection,
`model_records`, in its own database, `model`. A record is `{_id: 'version|kind|key', version, kind, key, body}`, its
kind `version`, `class`, `property`, `vocabulary`, `datatype`, `edge` or `term`. model.json is assembled on
request, once for every set of records a request compares (`records.assembleFrom`), with one read of
the Version's records.

- **Only local terms (`local:…`) are records.** Every other term comes from the vocabulary when
  model.json is assembled, so a vocabulary edit reaches every Version. `POST /versions/:version/reidentify`
  swaps a local term for a vocabulary term, in every record.
- **A Version imports Controlled Vocabularies from the view it names** (`vocabularyView`,
  `store/viewVocabularies.js`): each scheme the view places is one, assembled into model.json with
  `imported: true` and its values read from the vocabulary; its record, if any, holds only settings, and
  a save giving it values is refused. Freezing a Version copies the values into its records and drops
  the view. A clash with a vocabulary of its own, a settings-only record the view no longer holds, and a
  view that cannot be read come back from `store.check` as model errors.
- **An edge is keyed by its Edge Editor record's id** (`mlv:e-…`).
- **A save is refused only when it is stale (409), its Version is frozen, or it breaks model.json's
  shape (422)**, and the shape is checked first (`check.checkShape`). A save that breaks a model rule
  is written, and answers with the findings it introduced and resolved: an edit passes through
  states the check refuses, and a Build refuses them. Replacing or deleting a record needs
  `If-Match` with the `modified` read.
- **A Version is created as a fork, or empty with its settings whole** (its root Entity and each
  serialization's version block); settings that break the shape are refused, since nothing could be
  saved to such a Version.
- **The model check must run on any set of records**, since a delete can leave a reference
  dangling. `verify:model-store` deletes each record of the slice in turn to hold it to that.
- **Snapshots** are one file per kind, one record per line in id order (`records.js`).
  `tools/model/version-snapshot.mjs` makes them from a model.json, and loads them into the store: a dry
  run unless `--write`. The seed (`tools/model/seed-parity.mjs`) reads the vocabulary from the files
  `tools/model/dump-vocab.mjs` writes, and each Entity's group, colour and merge key from omc-util
  (`seed/presentation.js`), comparing the generalConfig facts it generates with omc-util's.
- **A change to the format reaches an existing Version by a migration** (`store/migrations.js`), run
  on snapshot files or the store by `tools/model/version-migrate.mjs` (a dry run unless `--write`):
  `fill-from-seed` adds what a fresh seed gives to records that do not hold it, `drop-mixins` takes
  the Mixin fields off, `bags-to-root` moves each unplaced v3.0 key from the first-level Subclasses
  onto its root once. A migration refuses or leaves what it cannot change without losing something.
  Reloading a Version from a fresh seed would replace everything else in it as well.

### Ids and labels

OMC's controlled values are terms in this store: a value that matched an existing term became a
*placement* of it, and the rest became terms of their own.

**Every id carries one namespace, `mlv:`** — `NAMESPACE` in `store/ids.js`, which minting, the scheme
and collection ids, and the SKOS prefix map all read. Stored ids carry it and are written out as
CURIEs exactly as stored, so changing it is a migration of the store, never just of that constant.

- **A view can name which kind of label it publishes** (`view.labelType`, default `pref`).
  **`view:asset-function-values` is the only one that does** — `omcToken` with
  `labelStyle: 'dotted'`, so `capture` + `witnessCamera` renders `capture.witnessCamera`, the string
  the schema actually holds. (There is no `view:omc-controlled-values`; that name is what this view
  used to be called, and the docs said it long after it stopped being true.)
  - **Every substituted name is counted in `problems.untyped`, and a CSV column cannot show you
    one.** Where a term carries no authored `omcToken`, `DERIVABLE` in `store/read.js` derives one
    from the preferred label, so the exported column is filled either way — a derived guess and an
    authored value are indistinguishable in the artifact. `problems.untyped` is the only thing that
    tells them apart, which is why it is worth reading rather than the file.
  - It should be zero for that view, because a wrong controlled value looks exactly like a right
    one. **It is not, and has not been for a long time** — most of that view's tokens are derived
    guesses rather than authored values. Check the count before trusting the view's output; do not
    read a filled column as a settled one.
- **A seed value must reach a facet that already exists.** A value missing from its set fails
  quietly and downstream: the SKOS export drops labels using it and the validator refuses the next
  edit to any term carrying one. So `addFacetSeeds` adds missing values to stored facets as well
  as missing facets, and a new seed value needs a migration that runs it.

### The drift report

`POST /api/vocab/v1/drift` with `{ schema, viewId?, status? }`, or `drift.js --schema <path>`. **The
schema is an argument, never an import** — this service must not depend on omc-util; the dependency
points the other way, from a build step that consumes a view.

Schema tables are matched to collections by **value overlap, never by name**: `assetFunctionType` is
the graph's `functionalType (Asset)`, and six schema tables correspond to properties all called
`narrativeType`. A name mapping would be one more copy of the same knowledge, drifting alongside it.

`x-controlledValues` is advisory (Ajv ignores `x-` keywords), so without this report the drift is
invisible. Run it rather than trusting a remembered count.

Things that will bite:

- **`broader`/`narrower` and `topConceptOf` are computed over terms only**, skipping grouping
  members — a scheme head is the vocabulary, not a concept broader than what is in it. `resolve.js`
  owns this, and `schemeHeads` decides which terms are schemes at all.
- **Filtering promotes, it does not strand.** A kept term under a filtered one attaches to the
  nearest surviving ancestor.
- **Unplaced terms are computed, never stored.** `coll:unplaced` was a snapshot that went stale the
  moment one of its terms was placed. `unplacedTerms()` asks the question instead — a term nothing
  places, counting views as placing, since a term attached straight to a view sits in no other term's
  arrangement and is not unplaced.
- `/api/vocab/v1` accepts **either** a Cognito user token or a Cognito machine token — the Portal and
  a build script are both legitimate callers and hold different credentials. They are told apart by
  their claims: a machine token carries a `scope` and no `cognito:groups`, a user's carries the
  reverse.
- **`GET /terms` answers two different questions.** With `?q=` it searches by name, prefix-first;
  with `?ids=` it looks up a named batch. The membership editor needs the second to put a name on
  each of an arrangement's members — 312 in the largest — and the client batches at 150 ids because a
  query string is not unbounded.
- **A collection's `_id` is minted from its name and never changes.** `createCollection` ignores an
  `_id` in the body, so a caller that sets one and then reads it back by that id finds nothing.
- **A collection is written whole.** `PUT /collections/:id` replaces the member array, which is what
  makes re-parenting and reordering ordinary edits. Validation refuses an orphan, a parent cycle and
  a self-inclusion, so the *intermediate* states of an ordinary rearrangement would each be rejected
  — which is why the editor holds the arrangement locally and writes once.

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
- `SECRET_ARN.LABKOAT` — AWS Secrets Manager, read at startup. It holds the service's own Atlas
  login, `LABKOAT_MONGO_USER` and `LABKOAT_MONGO_PASSWORD` (user `labkoat-api`, `readWrite` on
  `vocabulary`, `model` and `app_config` only), which `mongoLogin` reads for every connection. The
  service does not read fMam's secret.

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
