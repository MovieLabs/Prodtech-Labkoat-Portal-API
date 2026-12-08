# The edges

Labkoat-API's `CLAUDE.md` holds the commands, routes and migrations; this file holds the area.

## The edges — one stored edge, two projections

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
  it posts the old name back as a hand-set override.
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
`markdown`. RDF and SHACL are generated from a Version's model.json, by the meta-model (`docs/model.md`). For
what the Portal's tab draws, `Labkoat-Portal/src/Components/Vocabulary/CLAUDE.md`.
