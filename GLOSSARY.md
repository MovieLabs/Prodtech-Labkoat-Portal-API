# Labkoat vocabulary

The controlled vocabulary behind OMC: terms, how they are arranged and published, and how its data
is changed safely. The model's own language, Versions, records and serializations, lives in
CLAUDE.md for now.

## Language

### The vocabulary

**Term**:
One concept in the vocabulary, with its labels, definition, tags and links to other terms.
_Avoid_: concept, entry, word

**Arrangement**:
The ordered members a term holds, which make it the head of a list or tree of other terms.
_Avoid_: collection (there is no separate collection store), hierarchy

**View**:
A published selection of the vocabulary, starting from chosen terms and following their
arrangements.
_Avoid_: scheme, export

**Reach**:
The terms a view arrives at by following arrangements from its starting terms. There is one answer
to "which views reach this term".
_Avoid_: shown by, visible in

**Dictionary**:
A named set of terms, such as OMC, OMC-Model, Security or Creative, with its own tags and views.
A term's membership follows from the tags it carries and the views that reach it.
_Avoid_: namespace, domain

**Facet**:
A named list of allowed values that terms, views and Dictionaries draw on, such as the tag list or
the Dictionary list.
_Avoid_: enum, picklist

**Edge**:
A relationship between two classes. Edges belong to the meta-model (ADR-0002); the vocabulary is
only where their classes come from.
_Avoid_: vocabulary edge

### Changing the data

**Write**:
Any change to a term, view or facet, from any source: a person, a merge, a bulk change, a seed or a
migration. Every write is recorded in history with its actor.
_Avoid_: save, update (when meaning the whole act)

**Migration**:
A numbered, recorded change to the structure or shape of a database's data.
_Avoid_: script, fix-up, seed (a seed is migration #1)

**Migration ledger**:
The record, held in the database itself, of which migrations have been applied to it.
_Avoid_: migration log, version marker

**Rehearsal**:
A run of a migration against a copy of production, which reports what it would change and leaves
production untouched.
_Avoid_: dry run

**Compatible migration**:
A migration the code already deployed can work with, both before and after it is applied.
_Avoid_: safe migration, additive migration

**Environment**:
One deployment and its own databases and login: test, staging or production.
_Avoid_: stage, tier, `env=local` (which picks a configuration, not an environment)
