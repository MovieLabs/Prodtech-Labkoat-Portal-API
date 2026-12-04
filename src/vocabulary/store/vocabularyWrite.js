/**
 * Every write to the vocabulary's terms, views and facets (ADR-0001).
 *
 * A write is a unit of work: open one for an actor, read and change documents through it, then
 * commit once. A read sees the unit's own earlier changes, so two edits to one document compose.
 *
 * ```js
 * const work = vocabularyWrite(actor);
 * await work.change('term', id, (term) => ({ ...term, status: 'review' }));
 * await work.remove('term', oldId);
 * const { written, conflicts } = await work.commit();
 * ```
 *
 * `commit` is where every rule of a write lives, so no caller has to remember one:
 *
 * - **Dictionary rules.** Each term written has the Dictionary invariants applied.
 * - **Validation, of what the write introduces.** Each term and view is checked as it would be
 *   stored, and a problem it already had does not refuse the write; one the write brings in does.
 *   The same goes for references: a link or a placement naming a term that does not exist, and a
 *   deleted term something outside the write still places or links.
 * - **Stamps.** Every document written carries the actor and the time.
 * - **Stale writes.** Each document is written only if it is still as it was read; otherwise the
 *   commit is refused (a `ConflictError`), or with `onConflict: 'skip'` that document is left alone
 *   and reported in `conflicts`.
 * - **One transaction.** The documents and their history entries land together or not at all.
 * - **History.** Each document changed gets one entry, all sharing the action's batch.
 * - **Membership.** When a change can alter what a view reaches, every term a view with a
 *   Dictionary reaches joins it, in the same transaction, so membership is settled when `commit`
 *   returns. A term replaced here keeps any membership added beside it meanwhile.
 *
 * @module vocabulary/store/vocabularyWrite
 */

import { randomUUID } from 'node:crypto';

import {
    ConflictError, ValidationError, basedOn, staleRefusal, stampFields,
} from '../../concurrency.js';
import { missingMembership, rowsOf } from '../arrangement.js';
import { dictionaryMap, withDictionaryInvariants } from '../dictionaries.js';

import { readArrangements } from './arrangements.js';
import {
    VOCAB_FACETS, VOCAB_HISTORY, VOCAB_TERMS, VOCAB_VIEWS, inVocabTransaction, vocabCollection,
} from './collections.js';
import { changedFields, historyEntry } from './history.js';
import { allowedFrom, validateTerm, validateView } from './validate.js';

/** The collection each kind of record is kept in. */
const STORES = { term: VOCAB_TERMS, view: VOCAB_VIEWS, facet: VOCAB_FACETS };

/** What a message calls each kind of record. */
const WHAT = { term: 'term', view: 'view', facet: 'controlled set' };

/** Fields whose change can change which terms a view reaches. */
const RESHAPING = { term: ['member', 'fork'], view: ['member', 'dictionary'], facet: [] };

const storeOf = ((kind) => {
    if (!STORES[kind]) throw new Error(`No such kind of record: ${kind}`);
    return STORES[kind];
});

/** The term ids a record refers to: its placements, and a term's links. */
const referencesOf = ((kind, doc) => {
    if (!doc || kind === 'facet') return [];
    const links = kind === 'term' ? (doc.link ?? []).map((link) => link.term) : [];
    return [...new Set([...rowsOf(doc).map((row) => row.term), ...links].filter(Boolean))];
});

/** The messages in `after` that `before` does not account for. */
const introduced = ((after, before) => {
    const left = [...before];
    return after.filter((message) => {
        const at = left.indexOf(message);
        if (at < 0) return true;
        left.splice(at, 1);
        return false;
    });
});

/**
 * Open a unit of work.
 *
 * @param {string} actor - Who the write is by: a person, or a name such as `seed` or `migration:…`
 * @param {object} [options]
 * @param {'refuse'|'skip'} [options.onConflict='refuse'] - What a document changed by somebody else
 *   since it was read does to the commit
 * @param {boolean} [options.settle=false] - Write the membership every view implies, whatever this
 *   write changes, and commit even when it changes nothing else
 * @returns {VocabularyWrite}
 */
export function vocabularyWrite(actor, { onConflict = 'refuse', settle = false } = {}) {
    /** @type {Map<string, {kind: string, id: string, base: object|null, next: object|null, expected?: string, as?: string}>} */
    const held = new Map();
    let committed = false;

    const open = (() => {
        if (committed) throw new Error('This write has been committed; open another');
    });

    /** The held entry for a record already read; an entry this write holds is kept as it is. */
    const holdRead = ((kind, id, base) => {
        const key = `${kind}|${id}`;
        if (!held.has(key)) held.set(key, { kind, id, base, next: base });
        return held.get(key);
    });

    /** The held entry for a record, read from the store the first time. */
    const entry = (async (kind, id) => {
        const key = `${kind}|${id}`;
        if (held.has(key)) return held.get(key);
        return holdRead(kind, id, await vocabCollection(storeOf(kind)).findOne({ _id: id }));
    });

    /** @namespace VocabularyWrite */
    return {
        /**
         * A record as this write currently has it: changed, created, or null when absent or removed.
         *
         * @param {'term'|'view'|'facet'} kind
         * @param {string} id
         * @returns {Promise<object|null>}
         */
        async read(kind, id) {
            return (await entry(kind, id)).next;
        },

        /**
         * The records a store query matches, each as this write has it. The query runs against the
         * store, so a record this write creates is not found by it.
         *
         * @param {'term'|'view'|'facet'} kind
         * @param {object} filter
         * @returns {Promise<Array<object>>}
         */
        async find(kind, filter) {
            const docs = await vocabCollection(storeOf(kind)).find(filter).toArray();
            return docs.map((doc) => holdRead(kind, doc._id, doc).next).filter(Boolean);
        },

        /**
         * Take records the caller has already read as this write's starting point, so they are not
         * read again. A record the write already holds keeps what it has.
         *
         * @param {'term'|'view'|'facet'} kind
         * @param {Array<object>} docs - As read from the store
         */
        hold(kind, docs) {
            open();
            docs.forEach((doc) => holdRead(kind, doc._id, doc));
        },

        /**
         * Write a record only if it is still at the `modified` a caller read it at, rather than at
         * the one this write read. Under `refuse` a record already moved past it refuses now.
         *
         * @param {'term'|'view'|'facet'} kind
         * @param {string} id
         * @param {string} [modified] - Nothing to check when absent
         * @throws {ConflictError|ValidationError}
         */
        async expect(kind, id, modified) {
            if (!modified) return;
            const held_ = await entry(kind, id);
            held_.expected = modified;
            if (onConflict === 'refuse' && held_.base?.modified !== modified) {
                throw staleRefusal(held_.base, id, WHAT[kind]);
            }
        },

        /**
         * Create a record whose id is new. Not read first, so a freshly minted id costs nothing; an id
         * that turns out to exist refuses the commit.
         *
         * @param {'term'|'view'|'facet'} kind
         * @param {object} doc - With its `_id`
         * @param {object} [options]
         * @param {string} [options.as] - What a refusal calls it, such as `Row 3`
         * @returns {object}
         */
        create(kind, doc, { as } = {}) {
            open();
            storeOf(kind);
            const key = `${kind}|${doc._id}`;
            if (held.get(key)?.next) throw new ValidationError([`${WHAT[kind]} ${doc._id} already exists`]);
            held.set(key, { kind, id: doc._id, base: held.get(key)?.base ?? null, next: doc, as });
            return doc;
        },

        /**
         * Change a record that exists.
         *
         * @param {'term'|'view'|'facet'} kind
         * @param {string} id
         * @param {function(object): object} change - Given the record as this write has it, returns it
         *   as it should be
         * @returns {Promise<object>} The changed record
         * @throws {ValidationError} When there is no such record
         */
        async change(kind, id, change) {
            open();
            const held_ = await entry(kind, id);
            if (!held_.next) throw new ValidationError([`No such ${WHAT[kind]}: ${id}`]);
            held_.next = change(held_.next);
            return held_.next;
        },

        /**
         * Write a record whole, creating it or replacing what is there.
         *
         * @param {'term'|'view'|'facet'} kind
         * @param {object} doc - With its `_id`
         * @returns {Promise<object>}
         */
        async put(kind, doc) {
            open();
            const held_ = await entry(kind, doc._id);
            held_.next = doc;
            return doc;
        },

        /**
         * Remove a record.
         *
         * @param {'term'|'view'|'facet'} kind
         * @param {string} id
         * @returns {Promise<boolean>} Whether there was one to remove
         */
        async remove(kind, id) {
            open();
            const held_ = await entry(kind, id);
            if (!held_.next) return false;
            held_.next = null;
            return true;
        },

        /**
         * Write every change, under the rules above.
         *
         * @param {object} [options]
         * @param {function(import('mongodb').ClientSession): Promise<void>} [options.alongside] -
         *   More writes to make in the same transaction, with the session given; the commit runs even
         *   when it changes no record
         * @returns {Promise<{written: Array<object>, removed: string[], conflicts: string[],
         *   joined: string[]}>} The records as stored, the ids removed, with `onConflict: 'skip'` the
         *   ids left alone, and the terms that joined a Dictionary
         * @throws {ValidationError|ConflictError}
         */
        async commit({ alongside } = {}) {
            open();
            committed = true;
            const pending = [...held.values()].filter((one) => changedFields(one.base, one.next).length);
            if (!pending.length && !settle && !alongside) {
                return {
                    written: [], removed: [], conflicts: [], joined: [],
                };
            }

            const facets = await facetsAfter(pending);
            const allowed = allowedFrom(facets);
            const dictionaries = dictionaryMap(facets);
            const stamps = stampFields(actor);
            pending.forEach((one) => {
                if (!one.next) return;
                const ruled = one.kind === 'term'
                    ? withDictionaryInvariants(one.next, dictionaries, allowed.get('tag') ?? new Set())
                    : one.next;
                one.next = { ...ruled, ...stamps };
            });

            const errors = await problemsIntroduced(pending, allowed);
            if (errors.length) throw new ValidationError(errors);

            const batch = randomUUID();
            const conflicts = [];
            const prepared = pending.map((one) => one.next);
            const { landed, joined } = await inVocabTransaction(async (session) => {
                // The driver retries this body: start each attempt from what was prepared.
                conflicts.length = 0;
                pending.forEach((one, at) => {
                    one.next = prepared[at];
                    delete one.joined;
                    delete one.intended;
                });
                const written = await writeAll(pending, session, onConflict, conflicts);
                const joins = settle || written.some(reshapes) ? await joinDictionaries(written, session) : [];
                const entries = [
                    ...written.map((one) => historyEntry(storeOf(one.kind), one.base, one.next, actor, batch)),
                    ...joins.map(({ before, after }) => historyEntry(VOCAB_TERMS, before, after, actor, batch)),
                ].filter(Boolean);
                if (entries.length) await vocabCollection(VOCAB_HISTORY).insertMany(entries, { session });
                if (alongside) await alongside(session);
                return { landed: written, joined: [...written.filter((one) => one.joined).map((one) => one.id), ...joins.map(({ after }) => after._id)] };
            });

            return {
                written: landed.filter((one) => one.next).map((one) => one.next),
                removed: landed.filter((one) => !one.next).map((one) => one.id),
                conflicts,
                joined,
            };
        },
    };
}

/**
 * The facets as they will stand once these changes are written.
 *
 * @param {Array<object>} pending
 * @returns {Promise<Array<object>>}
 */
async function facetsAfter(pending) {
    const changed = new Map(pending.filter((one) => one.kind === 'facet').map((one) => [one.id, one.next]));
    const stored = await vocabCollection(VOCAB_FACETS).find({}).toArray();
    const kept = stored.filter((facet) => !changed.has(facet._id));
    return [...kept, ...[...changed.values()].filter(Boolean)];
}

/**
 * The problems these changes bring in: validation errors a record did not already have, references
 * to terms that will not exist, and deleted terms something outside the write still refers to.
 *
 * @param {Array<object>} pending
 * @param {Map<string, Set<string>>} allowed
 * @returns {Promise<string[]>}
 */
async function problemsIntroduced(pending, allowed) {
    const errors = [];
    const prefix = ((one) => {
        if (one.as) return `${one.as}: `;
        return pending.length > 1 ? `${WHAT[one.kind]} ${one.id}: ` : '';
    });

    pending.forEach((one) => {
        if (!one.next) return;
        const check = { term: validateTerm, view: validateView }[one.kind];
        if (!check) return;
        const before = one.base ? check(one.base, allowed).errors : [];
        introduced(check(one.next, allowed).errors, before).forEach((message) => errors.push(`${prefix(one)}${message}`));
    });

    const created = new Set(pending.filter((one) => one.kind === 'term' && !one.base && one.next).map((one) => one.id));
    const deleted = new Set(pending.filter((one) => one.kind === 'term' && one.base && !one.next).map((one) => one.id));
    const named = [...new Set(pending.flatMap((one) => [
        ...referencesOf(one.kind, one.next), ...referencesOf(one.kind, one.base),
    ]))];
    const existing = new Set(named.length
        ? (await vocabCollection(VOCAB_TERMS).find({ _id: { $in: named } }, { projection: { _id: 1 } }).toArray()).map((doc) => doc._id)
        : []);
    const existsAfter = ((id) => (existing.has(id) && !deleted.has(id)) || created.has(id));

    pending.forEach((one) => {
        if (!one.next) return;
        const already = new Set(referencesOf(one.kind, one.base).filter((id) => !existing.has(id)));
        const missing = referencesOf(one.kind, one.next).filter((id) => !existsAfter(id) && !already.has(id));
        if (missing.length) errors.push(`${prefix(one)}These terms do not exist: ${missing.join(', ')}`);
    });

    if (deleted.size) {
        const ids = [...deleted];
        const [terms, views] = await Promise.all([
            vocabCollection(VOCAB_TERMS).find({
                $or: [{ 'member.term': { $in: ids } }, { 'fork.member.term': { $in: ids } }, { 'link.term': { $in: ids } }],
            }, { projection: { _id: 1 } }).toArray(),
            vocabCollection(VOCAB_VIEWS).find({ 'member.term': { $in: ids } }, { projection: { _id: 1 } }).toArray(),
        ]);
        const changing = new Set(pending.map((one) => `${one.kind}|${one.id}`));
        [...terms.map((doc) => ['term', doc._id]), ...views.map((doc) => ['view', doc._id])]
            .filter(([kind, id]) => !changing.has(`${kind}|${id}`) && !(kind === 'term' && deleted.has(id)))
            .forEach(([kind, id]) => errors.push(`${WHAT[kind]} ${id} still places or links a term this deletes`));
    }
    return errors;
}

/** Whether a change can change which terms a view reaches. */
const reshapes = ((one) => changedFields(one.base, one.next).some((field) => RESHAPING[one.kind].includes(field)));

/**
 * Add each term to the Dictionaries of the views that reach it, as the store stands inside the
 * transaction. A term this write changed takes the membership into the record it returns, and so
 * into its one history entry; any other term is changed only by `$addToSet`, leaving its stamp, so
 * an editor holding it can still save it.
 *
 * @param {Array<object>} written - The changes this transaction wrote; each one joining is marked
 * @param {import('mongodb').ClientSession} session
 * @returns {Promise<Array<{before: object, after: object}>>} The other terms that joined
 */
async function joinDictionaries(written, session) {
    const { views, terms } = await readArrangements({ session });
    const missing = missingMembership(views, terms);
    if (!missing.size) return [];

    const store = vocabCollection(VOCAB_TERMS);
    await store.bulkWrite([...missing].map(([id, dictionaries]) => ({
        updateOne: { filter: { _id: id }, update: { $addToSet: { dictionary: { $each: dictionaries } } } },
    })), { session, ordered: false });

    const ours = new Map(written.filter((one) => one.kind === 'term' && one.next).map((one) => [one.id, one]));
    ours.forEach((one, id) => {
        if (!missing.has(id)) return;
        one.next = { ...one.next, dictionary: [...(one.next.dictionary ?? []), ...missing.get(id)] };
        one.joined = true;
    });
    const otherIds = [...missing.keys()].filter((id) => !ours.has(id));
    if (!otherIds.length) return [];
    const afters = await store.find({ _id: { $in: otherIds } }, { session }).toArray();
    return afters.map((after) => {
        const dictionaries = missing.get(after._id);
        return { before: { ...after, dictionary: (after.dictionary ?? []).filter((key) => !dictionaries.includes(key)) }, after };
    });
}

/**
 * The membership to write for a term: what the store holds now, with what this write adds, less
 * what it takes away. Membership can be added beside a write (by another commit's `$addToSet`)
 * without changing the stamp, so writing this write's copy alone could drop it.
 *
 * @param {object} one - A pending term change
 * @param {string[]} [current] - The membership stored now
 * @returns {string[]|undefined}
 */
function mergedMembership(one, current) {
    one.intended ??= one.next.dictionary ?? [];
    const dropped = new Set((one.base.dictionary ?? []).filter((key) => !one.intended.includes(key)));
    const merged = [...new Set([...(current ?? []), ...one.intended])].filter((key) => !dropped.has(key));
    return merged.length ? merged : undefined;
}

/**
 * Write each change inside the transaction, each only if its record is as it was read.
 *
 * @param {Array<object>} pending
 * @param {import('mongodb').ClientSession} session
 * @param {'refuse'|'skip'} onConflict
 * @param {string[]} conflicts - Filled with the ids left alone, under `skip`
 * @returns {Promise<Array<object>>} The changes written
 * @throws {ConflictError} Under `refuse`, for the first record changed meanwhile
 */
async function writeAll(pending, session, onConflict, conflicts) {
    const landed = [];
    for (const one of pending) {
        const store = vocabCollection(storeOf(one.kind));
        const at = one.expected ?? one.base?.modified;
        // A record never stamped must still be unstamped.
        const unchanged = at ? basedOn(one.id, at) : { _id: one.id, modified: { $exists: false } };
        let ok;
        if (!one.base) {
            ok = !one.expected && !(await store.findOne({ _id: one.id }, { session, projection: { _id: 1 } }));
            if (ok) await store.insertOne(one.next, { session });
        } else if (!one.next) {
            ok = (await store.deleteOne(unchanged, { session })).deletedCount > 0;
        } else {
            if (one.kind === 'term') {
                const current = await store.findOne(unchanged, { session, projection: { dictionary: 1 } });
                if (current) {
                    const { dictionary: _held, ...rest } = one.next;
                    const membership = mergedMembership(one, current.dictionary);
                    one.next = membership ? { ...rest, dictionary: membership } : rest;
                }
            }
            ok = (await store.replaceOne(unchanged, one.next, { session })).matchedCount > 0;
        }
        if (ok) {
            landed.push(one);
        } else if (onConflict === 'skip') {
            conflicts.push(one.id);
        } else if (!one.base) {
            throw new ConflictError(`This ${WHAT[one.kind]} already exists: ${one.id}`, null);
        } else {
            throw staleRefusal(await store.findOne({ _id: one.id }, { session }), one.id, WHAT[one.kind]);
        }
    }
    return landed;
}
