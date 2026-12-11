# The Portal never assembles model entries; every write answers with them

The Portal holds a Version's records exactly as stored, and model.json as the service assembled it.
It never derives one from the other. Every write to a record (save, create edge, delete, and a
refusal as stale) answers with the record's model entry as model.json now shows it, and with the
model.json entries of the terms it names. The Portal puts those in as given.

We chose this over the Portal patching model.json from the body it saved and rebuilding a record
from model.json. Each was a copy of the service's assembly, and each was wrong for a Controlled
Vocabulary imported from the Version's view: its value settings never reach model.json, so a record
rebuilt from it lost them on the next save, and a deleted record took a vocabulary the view still
holds off the screen. Re-reading the whole of model.json after each write was the other choice; it
assembles the Version from the vocabulary view again on every save.

## Consequences

- **A save starts from the record as stored** (`store.record`). Model entries are for showing and for
  rules, never for building a body to save.
- **Whether the model shows something is its own question** (`store.has`): a Controlled Vocabulary
  the view holds shows with no record, and so does a property a row uses.
- **A new kind of record, or a change to how one is assembled, is made in the service alone.** The
  Portal needs no change to show it right after a write.
- **Each side checks its own half.** The service checks that a write's answer matches assembling the
  whole Version; the Portal checks that a stored body round-trips and an answer is put in untouched.
