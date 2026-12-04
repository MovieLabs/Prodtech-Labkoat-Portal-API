# Every database's structure comes from recorded migrations; startup never writes

A database's structure is built only by numbered migrations, each database with its own set. A
migration ledger in each database records the migrations applied to it, so "this database is at
migration N" describes it completely, and a new environment is built by running every migration.
The service writes nothing at startup, because a deploy would otherwise change production data with
no record of it.

## Running a migration

- **Rehearse first.** A rehearsal runs the migrations against an in-memory copy of production and
  reports what they would change.
- **A vocabulary migration is applied in one transaction**, with its ledger entry and its history,
  so it lands whole and need not be safe to run twice. The other databases' migrations run directly
  and are recorded after, so they must be safe to run again.
- **Declare compatibility.** Each migration says whether the code already deployed can work with
  the data before and after it. A compatible migration can run either side of a deploy. An
  incompatible one is run when nobody is editing.

## Considered options

- **A lock on writes during a migration.** Rejected for now. The transaction stops a migration and
  an edit from both changing the same term, and the refusal of stale writes catches an edit made
  from data read before the migration. The gap that remains is a term or view created during the
  migration's second or two, in the old shape. That is acceptable for a vocabulary under 2,000
  entries edited by a few people. If it ever matters, the lock is one check in the write module
  (ADR-0001).
