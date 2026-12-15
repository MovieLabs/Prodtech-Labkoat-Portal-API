# Checks run on Node's test runner, and each is written as its type says

Both repos check their code with Node's built-in runner (`node:test`, `node:assert/strict`), and every
check is one of ten types, each written one way. A file's name says what it needs to run:
`*.verify.mjs` nothing beyond Node, `*.db-check.mjs` the in-memory Mongo, `pipelines/test/*.test.js`
the fixture data in `PIPELINE_FIXTURES`. We chose this over keeping a hand-written runner and helper
in each repo because the checks had drifted into fourteen assertion styles and seven summary
formats, half stopping at the first failure and half collecting them, and over a third-party
framework because Node's runner needs nothing installed and the pipeline tests already use it.

| # | Type | What it checks | Written as |
|---|---|---|---|
| 1 | Rule cases | a pure function, input → output | a table of `[case, input, wanted]`, one test per row |
| 2 | Refusal cases | a valid fixture changed one way is refused, with this message | a table of `[case, change, /message/]` against a fresh copy |
| 3 | Store behaviour | a store's writes, re-reads, stale refusals and announcements | scenario tables over one shared fake per service |
| 4 | Plans and verbs | what a verb asks, where it stops, what it writes and reports | a table of `[verb, subject, outcome]` |
| 5 | Database writes | writes, transactions, preconditions and migrations on real Mongo | `*.db-check.mjs` over the one shared server |
| 6 | Generated output | a whole generated document | a snapshot file; a rule about one part stays an assertion |
| 7 | Round trips | out and back again gives the same; run twice moves nothing | one test per round trip |
| 8 | Sweeps | one rule over every slot, version or record | one test naming each failing item, guarded against seeing none |
| 9 | Layout | geometry: no overlap, order, rooting | one test per invariant, naming the offending pair |
| 10 | Runs against stubs | a pipeline or flow end to end, external APIs stubbed | one run in `before()`, many tests; fake timers |

## Consequences

- **Each behaviour is checked once, by the layer that decides it.** The service's rules are checked
  in the API. The Portal checks its own half, as ADR-0005 has it: the request it sends, and that an
  answer is put in untouched.
- **A fake answers with fixed data and never re-implements a service rule.** There is one fake per
  service, shared by every check that needs it.
- **Assertions compare values,** so a failure shows what came and what was wanted: `deepStrictEqual`,
  `match` for wording, `rejects` with a message pattern for a refusal. A bare boolean is the last
  resort.
- **A test is a behaviour, not a loop iteration.** A check that cannot fail, or that restates a
  constant or a fake's own answer, is deleted.
- **Fixtures are built once per repo and changed through one helper,** never copied by hand. A schema
  version comes from omc-util, never a hardcoded URL.
- **Both repos refuse a commit whose lint or offline checks fail** (`.githooks/pre-commit`); CI runs
  them again with the database checks, on pull requests and on a push to `main`.
- **Rules that both repos hold a copy of stay copied until the repos share a home:**
  `vocabularyRules`, the placement rules (`placementRules.js` ↔ `store/ids.js`, `resolve.js`,
  `store/read.js`), column values (`vocabColumns.js` ↔ `fields.js`) and the swatch palette. Each side
  checks its copy with the same case table, and they are the first candidates to share.
