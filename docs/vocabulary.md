# The vocabulary

Labkoat-API's `CLAUDE.md` holds the commands, routes and migrations; this file holds the area.

## The vocabulary — one store, in Mongo

**`/api/vocab/v1` is the vocabulary.** It reads and writes terms, views and facets. **There is no
collection store**: a collection is a `member` array on the term that carries it, and an
arrangement has no identifier of its own. See the Portal's
`src/Components/Vocabulary/CLAUDE.md`.

*The store:* `src/vocabulary/{store,generators}/`, `resolve.js`, `generate.js`, `driftReport.js`,
`drift.js`, `skosCheck.js` and `src/routes/vocab-v1-router.js`. The three top-level `.js` files with
a usage block at the top — `generate.js`, `drift.js`, `skosCheck.js` — are command-line tools, not
modules the router imports. **The vocabulary's database is `vocabulary`**: `vocab_terms`,
`vocab_views`, `vocab_facets`, `vocab_history`, `vocab_counters` and the ledger `vocab_migrations`.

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

## Ids and labels

OMC's controlled values are terms in this store: a value that matched an existing term became a
*placement* of it, and the rest became terms of their own.

**Every id carries one namespace, `mlv:`** — `NAMESPACE` in `store/ids.js`, which minting, the scheme
and collection ids, and the SKOS prefix map all read. Stored ids carry it and are written out as
CURIEs exactly as stored, so changing it is a migration of the store, never just of that constant.

- **A view can name which kind of label it publishes** (`view.labelType`, default `pref`).
  **`view:asset-function-values` is the only one that does** — `omcToken` with
  `labelStyle: 'dotted'`, so `capture` + `witnessCamera` renders `capture.witnessCamera`, the string
  the schema actually holds.
  - **Every substituted name is counted in `problems.untyped`, and a CSV column cannot show you
    one.** Where a term carries no authored `omcToken`, `DERIVABLE` in `store/read.js` derives one
    from the preferred label, so the exported column is filled either way — a derived guess and an
    authored value are indistinguishable in the artifact. `problems.untyped` is the only thing that
    tells them apart, which is why it is worth reading rather than the file.
  - It should be zero for that view, because a wrong controlled value looks exactly like a right
    one. **It is not**: most of that view's tokens are derived
    guesses rather than authored values. Check the count before trusting the view's output; do not
    read a filled column as a settled one.
- **A seed value must reach a facet that already exists.** A value missing from its set fails
  quietly and downstream: the SKOS export drops labels using it and the validator refuses the next
  edit to any term carrying one. So `addFacetSeeds` adds missing values to stored facets as well
  as missing facets, and a new seed value needs a migration that runs it.

## How exports read the facets

An export's label, note, example and link types come from the stored facets, read on every export
(`listFacets()` in `generators/index.js`). Nothing in a generator lists them.

- **A facet value** carries its type name (`value[facet.key]`, e.g. `labelType: 'synonym'`), a
  heading (`label`), and `skos`: the SKOS property it is written as, or `null` to leave it out of
  SKOS. A value a user adds reaches every format that way.
- **SKOS** maps each type through `skosProjectionIndex` (`store/facetSeeds.js`), with a view's
  `export.skos` overrides applied (`exportProfiles.js`). A type with no facet value is left out
  and reported in `problems.unknownTypes`. **`pref` is the exception**: it is always
  `skos:prefLabel`, since a concept has one.
- **CSV, XLSX and Markdown** take their columns from the view's profile (`exportProfiles.js`). The
  CSV/XLSX default is one column per label, note and example type, from the facets; a view that has
  saved its own columns gets those instead, so a type added later needs adding to it. Markdown's
  default is three fixed columns. Links appear in no table.
- **JSON** writes each entry with its type name, whatever the facets say.

## The drift report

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
- **Unplaced terms are computed, never stored.** `unplacedTerms()` returns each term nothing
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
