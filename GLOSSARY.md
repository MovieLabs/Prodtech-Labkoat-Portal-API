# Model glossary

The language of the OMC Model: the Vocabulary, the Meta-model, and the Versions they are published
in. Each entry says what a thing is; how things relate is listed at the end of each section. This
is the one glossary for these words: other repos link here rather than defining them again.

The Vocabulary is SKOS-inspired, not SKOS. Our words are our own. Where SKOS or LinkML has a close
match, it is named on its own line, and that is what the export writes.

## The Model

**Model**:
The whole of OMC as authored here: the Vocabulary, the Meta-model, the schemas derived from them and
their documentation.
_Avoid_: data model, Vocabulary (for the whole)

**Vocabulary**:
Every MovieLabs term, in one namespace.
_Avoid_: Model (for this part), dictionary (for the whole)

**Meta-model**:
The description of the Model's classes, properties and relationships.
_Avoid_: schema, Entity Structure

**Serialisation**:
One encoding of the Meta-model, such as OMC-JSON or OMC-RDF. The editors' **Format** select
chooses whose names are shown: the Meta-model's own, or one Serialisation's.
_Avoid_: schema (for RDF)

**Store of record**:
The one authoritative copy of a part of the Model.
_Avoid_: master, source (alone)

**Published**:
Made public by MovieLabs. A term, a View, a document, a schema or a Release can be published.
_Avoid_: released, live, approved

## The Vocabulary

**Term**:
One concept, with its labels, definition, status, tags and links to other terms.
_SKOS_: `skos:Concept`
_Avoid_: concept, entry, word

**Dictionary**:
A named set of terms for one field of work, such as OMC, Security or Creative.
_SKOS_: `skos:Collection`
_Avoid_: namespace, domain, group, area, scheme

**Tag**:
A word from the one shared tag list, given to a term within one Dictionary.
_Avoid_: kind, category

**Dictionary tag**:
A tag as one Dictionary offers it, written with a dot: `omc.ctrl-value`.
_Avoid_: `omc:ctrl-value` (a colon reads as a namespace)

**Facet**:
A named list of allowed values, such as the tag list, the status list or the Dictionary list.
_Avoid_: enum, picklist

**Arrangement**:
An ordered tree of terms that a term holds beneath it. A term may hold several arrangements, each
with its own name.
_SKOS_: a View's starting term with an arrangement is exported as a `skos:ConceptScheme`
_Avoid_: collection, hierarchy, fork

**Placement**:
One appearance of a term at one position in an arrangement or a View.
_Avoid_: copy, instance, row (outside the code)

**View**:
A tree of one Dictionary's terms, built from chosen terms and their arrangements.
_SKOS_: `skos:Collection`
_Avoid_: scheme, export, arrangement (that is a term's)

**Reach**:
The terms a View contains, following every arrangement from its starting terms.
_Avoid_: shown by, visible in

**Unplaced**:
Held by no arrangement and no View.
_Avoid_: orphan, loose

**Issue**:
A note on a term raising a problem with it, open until resolved.
_Avoid_: review (that is a status), flag

**Term history**:
Every earlier state of a term, with who changed it and when.
_Avoid_: changelog, audit trail, history note (a SKOS note type)

**Correction**:
A change to a term's wording that keeps its meaning and its identifier.
_Avoid_: fix, edit (alone)

**Replacement**:
A new term for one whose meaning had to change.
_Avoid_: redefinition, new version of a term

### How they relate

- A term may be in several Dictionaries and has one definition in all of them; two meanings are two
  terms.
- A term joins a Dictionary when a View of that Dictionary reaches it, or by hand. It leaves only by
  hand, and not while a View of that Dictionary still reaches it.
- A tag classifies a term within a Dictionary and never makes the term a member of it.
- A View belongs to one Dictionary; a Dictionary may have many Views.

## The Meta-model

Every class, property, value and datatype is named by a term of the Vocabulary's; one only the
model uses is in its omc-model Dictionary. The Meta-model adds only structure. Its words follow LinkML's, except where OMC already
has a word in use; there OMC's is kept and LinkML's is given beside it.

**Class**:
A kind of thing the Model describes, defined by the rows it has.
_LinkML_: class
_Avoid_: type (for a class), object

**Entity**:
A class with an identifier of its own: any class beneath the Version's root Entity.
_LinkML_: a class with an `identifier` slot
_Avoid_: RDF-Entity, object

**Property class**:
A class with no identifier, for a structured value such as a coordinate: any class not beneath the
root Entity.
_LinkML_: a class used inlined
_Avoid_: utility class (Utility is a subset), value class, record, data structure

**Abstract class**:
A class that is only inherited from, never instantiated.
_LinkML_: `abstract`
_Avoid_: RDF-Abstract

**Concrete classes**:
The classes at or beneath a class that a document can hold. JSON has no classes, so it writes an
abstract Entity as its concrete classes: a list as a map keyed by each (`entityMap` for Entity), a
single one as one of them (`rootEntity`). Edges expand their ends the same way.
_Avoid_: spread (the edge table's compact form of an every-pair edge), expanded classes

**Subclass**:
A narrower kind of another class, inheriting its rows.
_LinkML_: `is_a`
_Avoid_: subtype (for a class)

**Generic class**:
A Subclass that has Subclasses of its own and is itself valid when nothing narrower fits, such as Audio.
_Avoid_: abstract (it is instantiated), catch-all

**Property**:
A named value that classes can have, defined once in the Model.
_LinkML_: slot
_Avoid_: attribute (outside rendered tables), field

**Row**:
One property as one class has it: what it holds, whether it is required, and its cardinality.
_LinkML_: `slot_usage`
_Avoid_: attribute, field

**Cardinality**:
How many values a row holds: one, or a list with a minimum and a maximum.
_LinkML_: `multivalued`, `minimum_cardinality`, `maximum_cardinality`
_Avoid_: arity, count

**Primitive**:
One of the four built-in value types: string, integer, number, boolean.
_LinkML_: the built-in types
_Avoid_: base type, scalar

**Datatype**:
A primitive restricted by a pattern or a range, and named by a term, such as a duration string.
_LinkML_: type
_Avoid_: base type, custom type

**Controlled Vocabulary**:
An ordered list of terms that a row's values are drawn from, either suggested or closed. It is
either imported from the Vocabulary or the Version's own.
_LinkML_: `enum`, when closed
_SKOS_: `skos:ConceptScheme`
_Avoid_: ctrl-value, enum, value set

**Local term**:
A term a Version holds that is not in the Vocabulary. No term is made local: a term the model needs
is made in the Vocabulary.
_Avoid_: draft term, proposed term

**Edge**:
A relationship between two Entities, named by a verb in each direction.
_Avoid_: vocabulary edge, link (that is between terms)

**Intrinsic edge**:
An edge stored in a row of the Entity at its start, the row's value being the other Entity. The row
and the edge come and go together.
_LinkML_: a slot whose range is an identified class, not inlined
_Avoid_: inherent relationship, structural edge, attached edge

**Specialization**:
A narrower range a class documents for one of its rows, own or inherited, as practice, such as
Asset[Material] for a Composite Material's Includes. The row still holds its whole range; only the
documents write it.
_LinkML_: an annotation on `slot_usage`
_Avoid_: restriction, narrowing (an edge end's), suggested edge

**Verb**:
The word an edge is named by in one direction, paired with the word for the other direction.
_Avoid_: predicate, relationship name

**Subset**:
A named group that classes are filed in for readers, such as Utility: a section of a document, or an
accordion in a UI.
_LinkML_: `subsets`, named by a class's `in_subset`
_Avoid_: chapter, group

**Merge key**:
The values that identify an Entity within a project, such as an Asset's full name.
_Avoid_: identifier (that is the Entity's own row), unique key

**Finding**:
Something the model check, or a Serialisation's check, says about a Version: an error, a warning,
or a term not yet published. It names the records it is about, where it is fixed.
_Avoid_: issue (a person's note on a term), error (for every finding)

### How they relate

- Every class is an Entity or a Property class; which one depends on where the class sits, and is
  never chosen.
- A Subclass belongs only to the subsets it names itself; it does not inherit its parent's.
- A Specialization restricts nothing, and a Subclass does not inherit its parent's.
- An edge's forward direction belongs to its start; its reverse belongs to its end.

## Versions and publishing

**Version**:
One labelled copy of the whole Meta-model, edited on its own. It is either a release Version
(3.0, 3.1) or an experimental one (3.1-test-something).
_Avoid_: line, branch, edition, view

**Record**:
What a Version stores for one class, property, Controlled Vocabulary, datatype, verb, edge or local
term, or for the Version itself. It reads back exactly as it was saved.
_Avoid_: model entry, document

**Model entry**:
A record as the assembled Meta-model shows it. For a Controlled Vocabulary the Version's View
supplies, that is the View's values beside the record's settings. A model entry is never saved.
_Avoid_: record (for this)

**Fork**:
A Version made from another, with that Version's records as its base.
_Avoid_: branch, copy

**Frozen**:
A Version that can no longer be written to, holding its own copy of every term it names.
_Avoid_: locked, final

**Release**:
A public, numbered version of the whole Model, such as 3.1.
_Avoid_: Version (for a Release), drop

**Patch**:
A correction to a published Release, numbered internally (3.0.1) and published as that Release (3.0).
_Avoid_: hotfix, minor release

**Snapshot**:
The Model's database content written out as files and committed to git.
_Avoid_: dump, backup, export

**Public repository**:
The repository that holds only what is published.
_Avoid_: release repo, dist

### How they relate

- A release Version leads to a Release and its Patches; an experimental Version is either merged
  back or dropped.
- Releases within a major version are additive and backward compatible.
- Everything a Release contains has Published terms.

## Documentation

**Docs project**:
A set of documents under one folder, sharing one navigation.
_Avoid_: vault, doc set, site

**Table**:
A table drawn from a Version's Meta-model where a document cites one on a line of its own: a
class's properties or relationships, or a Controlled Vocabulary's values. The document keeps the
citation, never the table.
_Avoid_: doc table, generated table, table view

## Changing the data

**Write**:
Any recorded change to a term, View or facet, by a person, a merge, a bulk change, a seed or a
migration.
_Avoid_: save, update (for the whole act)

**Migration**:
A numbered, recorded change to the shape of a database's data.
_Avoid_: script, fix-up, seed

**Migration ledger**:
The record, held in the database itself, of which migrations it has had.
_Avoid_: migration log, version marker

**Rehearsal**:
A run of a migration against a copy of production.
_Avoid_: dry run

**Compatible migration**:
A migration that the deployed code works with both before and after.
_Avoid_: safe migration, additive migration

**Environment**:
One deployment, with its own databases and login: test, staging or production.
_Avoid_: stage, tier
