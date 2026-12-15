# Edges belong to the meta-model, as a Version's own records

The Edge Editor's edges are served on `/api/vocab/v1` and stored as `vocab_*` collections, but
they are part of the model, not the vocabulary. They are to become a Version's own `edge` records,
edited through `/api/model/v1`. `vocab_edges` will then be retired, and a Version's fork and freeze
will be the edges' release process. The vocabulary stays their source of classes, which they read
through its public reads, as the model reads terms. We rejected a shared edge library that Versions
import. It would keep two release processes for one thing, and an edge's status would still be
frozen at seed time while a term's is read live.

## Consequences

- Until the move, the edges use none of the vocabulary's internals: its write helpers, its id
  counters, or its collection constants. `edges/collections.js` owns their collections, id
  counters and stale-write refusal.
- The design of the move is still to be decided: naming, spread, how the editor picks a Version,
  and one projection to JSON and RDF.

## Done

A Version's edges are its own `edge` records, and the Edge Editor's code and routes are removed.
Its four collections are still in the `app_config` database (`vocab_edges`, `vocab_edge_predicates`,
`vocab_settings` and `vocab_counters`) until a migration drops them; the vocabulary's own
`vocab_counters`, in the `vocabulary` database, is a different collection and stays.
