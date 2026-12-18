# The meta-model

Labkoat-API's `CLAUDE.md` holds the commands, routes and migrations; this file holds the area.

## The meta-model — Versions of records, model.json assembled from them

`src/model/` is the OMC meta-model: `openModel.js` wraps a model.json, `check.js` is the model
check, `serializations/` write it as JSON Schema, as RDF and SHACL, and as the model documents'
attributes tables. The `*.verify.mjs` beside each check them.

- **Ask `openModel`, never walk model.json yourself.** It answers the hierarchy (`ancestors`,
  `descendants`, `subclasses`), rows (`allRows`, `ownRows`, `holders`, `domains`), and which
  properties a datatype or vocabulary serves (`propertiesOfDatatype`, `propertiesUsing`). The hierarchy
  is indexed once when a model is opened, so a model.json must not change after it is opened, and
  the arrays it answers with are shared: copy one before changing it.
- **A property type is made and read by `classType`, `datatypeType`, `classIdOf` and `datatypeIdOf`**
  (`openModel.js`), never by writing or slicing `class:` and `datatype:` by hand. The base datatypes
  are `BASE_DATATYPES`.
- **Every term is the vocabulary's**, a model-only one in its `omc-model` Dictionary, and its
  status is the vocabulary's, carried exactly as it names it. A Version's terms are made in the
  vocabulary, never in the Version: the format still reads a local term (`local:…`, `terms.isLocal`),
  but nothing makes or edits one. An edge has no status. `isSettled` is the one test of a status a release may
  carry; never map one status set onto another.

**The model and its serializations are kept apart, and must stay so.** A model record says what a
class, property, vocabulary or edge *is*; nothing in it is JSON or RDF.

- **Names come from the model name**, the term's preferred label in words. Each serialization's
  names module (`serializations/json/openJson.js`, `serializations/rdf/openRdf.js`) is the only place
  its names are made. Never name anything for JSON or RDF elsewhere, and never read the vocabulary's
  `omcToken` for a name.
- **What only one serialization needs goes in that serialization's block** on the record (`json`,
  `rdf`): a name override, a class's Type field, the Version's schemaVersion. Model code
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
  override replaces and each override's title, and the generated fragment) and every name it gives a
  Version (`names`, with the edge directions an override names, `overridden`), served at
  `/api/model/v1/versions/:version/serializations/:name[/:kind/:key]`. The Portal draws each block's
  fields from its shape in `/format/editing` (`editingFormat` in `format.js`), so it holds no
  serialization's names or rules, nor where in model.json's shape a block sits.
- **A Doc Editor Table is served whole**: `/api/model/v1/versions/:version/tables/:view/:key`
  answers `{caption, markdown}`, or refuses with 422 and the reason the Version has no such Table,
  both from `openDocs`'s `tableFor`, which also makes the published `tables.json`. The ids of the
  terms a document may cite, the model's and its Dictionaries', as `tables.json` carries them, are
  served at `/versions/:version/docs/terms`, so the Doc Editor marks a reference the Build will not
  resolve.
- **A new serialization** is a folder under `serializations/` with its blocks, names, check, view
  and generators, listed in `serializations/index.js`. The model's part of the format does not
  change, and the editor gains its tab with no Portal change.
- **What a class is follows from where it sits, never from a field**: an Entity at or beneath the
  root Entity the Version names (`version.entity`), and otherwise a Property class (`propertyClass`).
  What every Entity has is the root Entity's own rows.
- **The model has no Mixins.** Adding LinkML's `mixins` means a format change, code in every
  serialization, and a migration.
- **A row says `required`, and a list says `cardinality: {minItems, maxItems}`**; with none it holds
  one value. A required list holds at least one, in JSON as in SHACL.
- **A record's only status is `deprecated`.** A term's status belongs to the vocabulary, and the
  release cut lists every vocabulary term that is not Published there (or Deprecated). A local
  term is the Version's own and is not listed.
- **JSON writes an abstract Entity as its concrete classes**, decided by each row's range, with no
  setting. A list row over one is a map: an object keyed by entityType, an array of references under
  each, written once as a shared definition (`$defs/entityMap` for the root Entity, `<name>Map` for
  another) and referred to. A single row over one is one of them (`rootEntity`, `root<Name>`). A row
  over named concrete classes is an array, whatever the property's other rows are. A key follows
  its row: Capitalised where the row holds references (omc-util reads a capital as a relationship),
  not where it is a map. Collection's Includes holds the root Entity, so a new Entity is covered, and
  is `includes`; Composition's names three classes and is the array `Includes`. The edge table writes each entityType of a map as its own row (`includes.Asset`). An
  abstract Entity with no concrete class beneath it is a JSON check error.
- **Where the JSON Schema writes a definition follows from the model**, never from a setting: a
  class at `$defs/<entities|propertyClasses>/properties/<group>/properties/<Name>`, its group its
  lowest-ranked subset or its nearest ancestor's (`openJson.groupOf`, which generalConfig's group
  also reads), so moving a class to another subset moves its published path. The schema has one
  `edges` object every Entity shares; a schema asked for one Entity or Type value
  (`genJsonSchema(model, { forClass })`) names that class's own edges, without refusing others.
- **A Specialization is documentation, never a restriction**: a class's `specializations` list a
  narrower range (`range`, optionally `narrow`ed as an edge end is, with a `note`) for a row it has,
  own or inherited, which is not restated. Only the documents write them (`openDocs`: the row once
  per Specialization, said to be suggested); the schema, ontology and edge table hold the row's
  whole range. A Subclass does not inherit them. The check refuses one whose row, range or
  narrowing the class cannot have.
- **What a JSON reference holds is a JSON setting**, the Version's `json.referenceProperty`: a row every
  Entity has (in OMC, Identifier). Never find it by what JSON names a class.
- **A serialization's view of one record reads the parts of its whole-Version output, cached per Version
  (`lastMade`)**. RDF's generators build their files as parts, each knowing the records it is about
  (`ontologyParts`, `shapeParts`, `aboutKey`); never read a record's Turtle back out of a file's text.
  A check reports name clashes through `serializations/findings.js`.
- **RDF merges properties that share a name.** Properties, verbs and the paths through a Property
  class share one set of names, and a clash among them is an error. An edge's direction named as a
  verb becomes that verb's own property: right only for a direction of that verb ("the verb alone",
  written as the verb's property, not a sub-property of itself), and an error for any other. A
  direction named as a property other than the one its path is, is merged with it, which the check
  warns of; every name override is listed as a warning.
- **An edge is one record of the Version** (OMC-Development ADR-0008), between two Entities, its
  `domain` holding the `forward` direction and its `range` the `reverse`. A direction is a `path` of
  rows to an intrinsic property, whose cardinality is the last row's, or a `verb` with a cardinality
  of its own, which only limits it: a verb's direction with none reaches any number; both directions may be paths. A missing `reverse` is the forward verb's `pair`, and
  `null` is none, which the check warns of. Ask `openModel` for an edge's directions (`edgeEnds`,
  `reverseOf`), never read `reverse` yourself.
- **A row reached from an Entity that holds an Entity is an edge, so an edge always records it**
  (`intrinsicLinks`, `recordedLinks`, `linkEdges`, `unrecordedLinks`, `rowInverses`). A link is an
  Entity reaching an Entity along a path of rows: one of its own, then a row of each Property class a
  row holds, the last holding the Entity. A direct row is a path of one; a row in a Property class
  makes a link from each Entity holding the class, and the edge recording it runs between the two
  Entities, its direction that path. An edge whose two directions are paths records both. Saving a
  class makes the edge for each link through its rows that no edge records, taking as its inverse the
  verb the row's other edges agree on (none where they have none or differ), and deletes the edges of
  a link it loses, unless the edge's other direction is a path too; the save's answer lists both under
  `also`. Deleting such an edge on its own is refused, and the check reports a link no edge records.
- **An edge reaches the Subclasses of its ends**, less `except` and the classes beneath them, and an
  end may be `narrow`ed to one value of a Controlled Vocabulary its class holds. `edgeCover` is the
  one answer to which classes an end is stated over, and both JSON and RDF take it, so the two never
  disagree on an edge's ends. Nothing leaves a direction out of one serialization only.
- **A verb is a record keyed by its term**, naming the verb for the other direction (`pair`, itself
  for a symmetric verb). JSON keys it in camelCase (`featuresIn`), RDF names it so as the
  super-property, and names a verb direction `{verb}{Range}`; each block may override.
- **omc-util's edge table is built from `build/edgeRows.js`** (`omc-model-edges`): each direction
  written as the rows OMC-JSON stores it in, one path on one entityType, with its predicate (the
  verb's key, or the property's), what it admits, its cap and its reverse's path from the model, and
  its RDF properties from the RDF serialization, so the table agrees with both. A row several edges
  land on lists each one's RDF property and where the model's end is narrower than the entityType
  (`narrowed`), which JSON Schema cannot check. omc-util only shapes the rows.
- **Subsets are LinkML's, and go further** (OMC-Development ADR-0009): the Version declares them
  (`version.subsets`, by name, each with a `rank` and an optional `title`, `description` and
  `parent`), and a class, property, Controlled Vocabulary or datatype names its own in `inSubset`,
  any number; a subset does not pass down `is_a`. A subset with a `parent` sits inside it, as a
  section in a document, and the docs block on a subset (`docs.path`) names the document it is. They
  are for readers and for organising the model, and change nothing a schema or ontology states. They
  are keyed by name, not term, as LinkML's are.
- **Sibling classes are ordered by `rank`** (LinkML's), lowest first, those with none last, and
  then by name (English collation, whatever the host); `openModel`'s `subclasses` answers in that
  order, and the Portal's tree draws it.
- **An Entity's `presentation` is how a UI draws it**, today its colour as a swatch name
  (`blue.150`): a hue and an intensity. Which swatches there are, and their fills, are the Portal's
  (`style/entitySwatches.js`); no serialization reads it.
- **An Entity's merge key is a JSON setting** (`json.mergeKey`): each part a row path
  (`$defs/rowPath`, property ids) to a value. `genGeneralConfig` writes it as dotted JSON keys, with
  each Entity's group (its lowest-ranked subset's title) and colour: the facts omc-util's
  `generalConfig` holds.

*The store* (`src/model/store/`, `/api/model/v1`) holds every Version's records in one collection,
`model_records`, in its own database, `model`. A record is `{_id: 'version|kind|key', version, kind, key, body}`, its
kind `version`, `class`, `property`, `vocabulary`, `datatype`, `verb`, `edge` or `term`. model.json is assembled on
request, once for every set of records a request compares (`records.assembleFrom`), with one read of
the Version's records.

- **A term is a record when the Version holds it**: a copy of a vocabulary term once the Version is
  frozen (OMC-Development ADR-0006). Freezing copies every term it
  names and every member of its Dictionaries, id, labels, definition and status, and a frozen Version
  reads nothing from the vocabulary.
  Its forks keep the copies, so a patch builds as its release did; deleting a copy makes the fork read
  that term from the vocabulary again, and a copy is never saved with new wording. Every other term
  comes from the vocabulary when model.json is assembled, so a vocabulary edit reaches every Version
  that is not frozen. `POST /versions/:version/reidentify` (`{from, to, kind}`) puts a vocabulary
  term in place of one record's term, a term the Version names wrongly or a local term: the record of
  `kind` and every record naming it take the new term, as `format.schema.json` says where each kind
  is named; another kind of record sharing the old term keeps it, and the local term's record goes
  once nothing names it. It is refused where the new term is already a record of that kind, or a
  class has a row for each, its inherited rows counted.
- **A term names one record the model refers to.** Classes, Controlled Vocabularies, named datatypes
  and verbs are referred to by term id, so one term naming two of them is a check error
  (`referencedAs`), and replacing one's term with another's is refused; two of one kind never share
  a term, since records are keyed by kind and term. A property and a vocabulary's value are never
  referred to, so either may share a term with anything (Version Info the class and the property;
  Annotation the class and Purpose's value).
- **A Version imports Controlled Vocabularies from the view it names** (`vocabularyView`,
  `store/viewVocabularies.js`): each scheme the view places is one, assembled into model.json with
  `imported: true` and its values read from the vocabulary; its record, if any, holds only settings, and
  a save giving it values is refused. Freezing a Version copies the values into its records and drops
  the view. A clash with a vocabulary of its own, a settings-only record the view no longer holds, and a
  view that cannot be read come back from `store.check` as model errors.
- **An edge is keyed by its id**, `edge:` and a number, which the service gives it when it is
  created (`POST /versions/:v/edges`, one past the highest number). A client never picks one. An
  edge is the Version's own, never a vocabulary term.
- **A Version may list `dictionaries`**, the keys of the vocabulary's Dictionaries a client looks for
  its terms in, beside the terms in no Dictionary: each once, and at least one, since a Version
  looking everywhere leaves the field out. The service stores the list and reads nothing from it.
- **A Version may name a `defaultVerb`**, the verb a new edge is named by until it is given another;
  the check gives an error for one that is not among its verbs. `GET /versions/:v/edges/facts` gives a client
  each edge's reach, the reverse each verb gives, the links each edge records and those no edge
  records, and the edges each class lists, grouped (`byClass`), so it need not hold `edgeReach`,
  `reverseOf`, `recordedLinks`, `unrecordedLinks` or `classEdges`.
- **`GET /versions` marks one Version `default: true`**: the last, in id order read as numbers
  (`v3.10` after `v3.9`), that is not a fork. A reader that names no Version takes it.
- **A save is refused only when it is stale (409), its Version is frozen, or it breaks model.json's
  shape (422)**, and the shape is checked first (`check.checkShape`). A save that breaks a model rule
  is written, and answers with the findings it introduced and resolved: an edit passes through
  states the check refuses, and a Build refuses them. Replacing or deleting a record needs
  `If-Match` with the `modified` read.
- **A Version is created as a fork, or empty with its settings whole** (its root Entity and each
  serialization's version block); settings that break the shape are refused, since nothing could be
  saved to such a Version.
- **The model check must run on any set of records**, since a delete can leave a reference
  dangling. `store/store.verify.mjs` deletes each record of the slice in turn to hold it to that.
- **Snapshots** are one file per kind, one record per line in id order (`records.js`), kept in the
  model repo (OMC-Development) under `snapshot/meta-model/<version>/`, which is where a Version's
  record of truth is committed. `tools/model/version-snapshot.mjs` makes them from a model.json or
  from the store (`from-db`), and loads them into the store: a dry run unless `--write`.
- **A change to the format reaches an existing Version by a migration** (`store/migrations.js`), run
  on snapshot files or the store by `tools/model/version-migrate.mjs` (a dry run unless `--write`),
  which lists them. A migration refuses or leaves what it cannot change without losing something.
- **Freezing is final** (ADR-0006): a frozen Version refuses every write, its own record included, and
  is corrected by a **Patch**, a fork of it, which keeps the frozen copies of its terms. `termDrift`
  lists the terms the vocabulary now words otherwise, held and new; `takeTerms` takes the chosen ones
  into the copies, which stay copies.
- **A fork keeps its base** (`model_bases`, and `base/` in its snapshot): its parent's records when
  it was made. `mergePlan` compares fork, parent and base record by record (ADR-0007): changed in the
  fork only is taken, in the parent only is kept, in both is a conflict, one side chosen whole.
  `merge` writes it all at once and reports, then brings the fork level with its parent, its base
  the merged parent, so a later merge compares only what follows. A frozen parent, or a fork with no
  base (one made before bases were kept), is refused: fork again to merge.
- **A Build writes a Version's outputs as a zip laid out like the model repo** (`build/build.js`,
  `GET /versions/:v/build?kind=test|publication`): the records as snapshot files, model.json, the
  JSON Schema, subclass table and generalConfig, the ontology and shapes, the edge document, the
  docs tables and term names (`docs/tables.json`, which the model repo's `scripts/docs/resolve.mjs`
  reads), and a report of the check. A document may cite any term of the Version's Dictionaries
  (`dictionaries`), so `tables.json` carries those beside the model's, every term with its status,
  read from the vocabulary at each Build until the Version is frozen; an unpublished one does not
  refuse a publication Build, and the resolver warns where a document cites it. **Where each goes is
  settings, not code**: `build/outputs.js` gives each output a default path template (`{version}`),
  and a Version moves one or leaves it out
  (null) in its record's `build.paths`. A test Build takes any Version and writes under
  `build/<version>/`; only a publication Build writes where consumers read (`publication` outputs),
  and it is refused unless the Version is frozen, error-free and every term published.
  `…/build/plan` lists what a Build would write and why publication is refused. A new output is an
  entry in `OUTPUTS`.
