# Each store is given its database; vocabulary and model have their own

When this was decided, every environment used the one live database, and the vocabulary shared
fMam's `app_config` database and fMam's login. Each store is now handed its database rather than
finding one itself. The vocabulary and the model each have their own database, and Labkoat-API has
its own login. This lets checks run against in-memory Mongo, and prepares for separate test,
staging and production environments without the code changing when they arrive.

## Consequences

- **Environments.** Each environment has its own databases and its own login, so a staging
  credential cannot write to production. Moving one to its own cluster is a configuration change.
- **A tier of checks.** Checks that need Mongo are `*.db-check.mjs`, run by `npm run check:db` and
  in CI against in-memory Mongo. `npm run verify` stays offline, and no check touches the live
  database.
