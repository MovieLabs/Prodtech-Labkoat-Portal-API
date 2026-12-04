# Every vocabulary write goes through one write module

Every write to a term, view or facet goes through one module: API requests, merges, bulk changes,
seeds and migrations alike. It validates the change, applies the Dictionary invariants, stamps it,
refuses a stale write, records history with the actor, and settles Dictionary membership before it
returns. We chose this over leaving each caller to combine those steps because the callers had
drifted apart: merges went unvalidated, the startup seed recorded no history, and membership lagged
behind the write.

## Consequences

- Validation refuses only the problems a write introduces. A write may leave a problem that was
  already in the data, so stricter checking can be rolled out against the live data as it stands.
- A migration is an ordinary caller with an actor of its own, so history shows which migration
  touched a term.
- Membership is settled before a write returns, which needs one answer to "which views reach this
  term". The arrangement module gives that answer.
