/**
 * Refusing a write, stamping one, and asserting what it was based on: the rules every store in this
 * service writes by, so a stale or invalid write is refused the same way whichever store it reaches.
 *
 * @module concurrency
 */

/**
 * Raised when a write is refused. Carries the reasons so a caller can show all of them at once
 * rather than the first.
 */
export class ValidationError extends Error {
    constructor(errors) {
        super(errors.join(' '));
        this.name = 'ValidationError';
        this.errors = errors;
    }
}

/**
 * Raised when a write was built on a copy somebody else has since changed.
 *
 * Carries the document as it now stands, so a caller can offer to reload without a second round
 * trip. Separate from `ValidationError` because it is not a complaint about the payload: the same
 * write would have been accepted a moment earlier.
 */
export class ConflictError extends Error {
    constructor(message, current) {
        super(message);
        this.name = 'ConflictError';
        this.errors = [message];
        this.current = current;
    }
}

/**
 * When a record last changed, and who changed it.
 *
 * **Every write sets these, including one that only touches a corner of a document.** They are what
 * a conditional write asserts against, so a document that changed without saying so is one a stale
 * writer would still be allowed to overwrite. Offered as fields as well as a whole-document wrapper
 * because a `$set` cannot use the latter.
 *
 * @param {string} [actor]
 * @returns {{modified: string, modifiedBy: string}}
 */
export const stampFields = ((actor) => ({
    modified: new Date().toISOString(),
    modifiedBy: actor ?? 'unknown',
}));

/** Stamped on every write, so a record can say when it last changed and who changed it. */
export const stamped = ((doc, actor) => ({ ...doc, ...stampFields(actor) }));

/**
 * The filter a write uses to assert what it was based on.
 *
 * **Concurrency-safe by filter, not by lock**: it needs no state on the server, so it survives more
 * than one replica. With no expectation it is an ordinary write by `_id`, so a client that does not
 * send one still works.
 *
 * @param {string} id
 * @param {string} [expected] - The `modified` the caller read
 * @returns {object}
 */
export const basedOn = ((id, expected) => (expected ? { _id: id, modified: expected } : { _id: id }));

/**
 * The refusal for a write whose precondition did not hold, given the document as it now stands.
 *
 * @param {object|null} current - Null when the document is gone rather than changed
 * @param {string} id
 * @param {string} what - What the caller was writing, for the message
 * @returns {ConflictError|ValidationError}
 */
export function staleRefusal(current, id, what) {
    if (!current) return new ValidationError([`No such ${what}: ${id}`]);
    return new ConflictError(
        `This ${what} was changed by ${current.modifiedBy ?? 'someone else'} while you were editing it.`,
        current,
    );
}
