# Each store is given its database; vocabulary and model have their own

Today every environment uses the one live database. The vocabulary also shares fMam's `app_config`
database and fMam's login. Each store (vocabulary, model) is now handed its database instead of
finding one itself. The vocabulary and the model will each have their own database, separate from
`app_config`, and Labkoat-API will have its own login. This lets checks run against in-memory
Mongo, and prepares for separate test, staging and production environments without the code
having to change when they arrive.

## Consequences

- **Environments.** For now these are separate databases on the same cluster, each with its own
  login, so a staging credential cannot write to production. Moving one to its own cluster later
  is a configuration change.
- **A new tier of checks.** Checks that need Mongo are `*.db-check.mjs`, run by `npm run check:db`
  and in CI against in-memory Mongo. `npm run verify` stays offline, and no check touches the live
  database.
- **The moves are migrations.** The vocabulary's move to its own database is its first real
  migration (ADR-0003). The model's move follows separately.
