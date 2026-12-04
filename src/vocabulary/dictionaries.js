/**
 * Dictionaries: named sets of terms — OMC, OMC-Model, Security, Creative — each with its own tags
 * and its own views.
 *
 * ## The records
 *
 * - **The list** is the facet `facet:dictionary`. Each value is
 *   `{ dictionary: <key>, label: { en }, definition?, tags: [tagKey…] }`. `tags` is the Dictionary's
 *   tag set, chosen from the one store-wide tag list (`facet:tag`); a tag may be in several sets.
 * - **A term** records the Dictionaries it is in as `dictionary: [key…]`, and its tags as
 *   `tag: [{ dictionary, tag }…]`. A tag is always a tag *in* a Dictionary.
 * - **A view** belongs to one Dictionary, `view.dictionary`, and offers that Dictionary's tags.
 *
 * ## Two invariants, applied on every write
 *
 * - Carrying a Dictionary's tag makes a term a member of that Dictionary.
 * - A tag pair whose tag is not in its Dictionary's set, or whose Dictionary no longer exists, is
 *   dropped — lazily, as `tags.js` drops a removed tag.
 *
 * ## Plain-string tags
 *
 * Terms tagged before Dictionaries existed carry `tag: ['entity', …]`. Those are read as tags in
 * `LEGACY_TAG_DICTIONARY` and stored back unchanged until the migration rewrites them as pairs, so a
 * deployed editor that still writes strings keeps working against the same store.
 *
 * @module vocabulary/dictionaries
 */

/** The Dictionary list. */
export const DICTIONARY_FACET_ID = 'facet:dictionary';

/** The kinds of link one term can make to another. */
export const LINK_TYPE_FACET_ID = 'facet:linkType';

/** The Dictionary a plain-string tag belongs to. */
export const LEGACY_TAG_DICTIONARY = 'omc-model';

/**
 * @typedef {object} Dictionary
 * @property {string} key
 * @property {string} word - What it is called
 * @property {Set<string>} tags - Its tag set
 */

/**
 * Every Dictionary, by key.
 *
 * @param {Array<object>} facetDocs
 * @param {string} [language='en']
 * @returns {Map<string, Dictionary>}
 */
export function dictionaryMap(facetDocs = [], language = 'en') {
    const found = new Map();
    facetDocs
        .filter((facet) => facet.appliesTo === 'dictionary')
        .forEach((facet) => (facet.values ?? []).forEach((value) => {
            const key = value[facet.key];
            if (!key) return;
            found.set(key, {
                key,
                word: value.label?.[language] ?? key,
                tags: new Set(Array.isArray(value.tags) ? value.tags : []),
            });
        }));
    return found;
}

/**
 * A term's tags as `{dictionary, tag}` pairs, plain strings read as `LEGACY_TAG_DICTIONARY` tags.
 *
 * @param {object} term
 * @returns {Array<{dictionary: string, tag: string}>}
 */
export const tagPairsOf = ((term) => (Array.isArray(term?.tag) ? term.tag : [])
    .map((entry) => (typeof entry === 'string' ? { dictionary: LEGACY_TAG_DICTIONARY, tag: entry } : entry))
    .filter((pair) => pair?.dictionary && pair?.tag));

/**
 * The Dictionary a view's tags come from: its own, or `LEGACY_TAG_DICTIONARY` for a view that has
 * not been given one.
 *
 * @param {object} view
 * @returns {string}
 */
export const tagDictionaryOf = ((view) => view?.dictionary ?? LEGACY_TAG_DICTIONARY);

/**
 * A term's tag keys within one Dictionary, in the term's order.
 *
 * @param {object} term
 * @param {string} dictionary
 * @returns {string[]}
 */
export const tagsInDictionary = ((term, dictionary) => tagPairsOf(term)
    .filter((pair) => pair.dictionary === dictionary)
    .map((pair) => pair.tag));

/**
 * The Dictionaries a term is in: those it is stored as a member of.
 *
 * @param {object} term
 * @returns {string[]}
 */
export const membershipOf = ((term) => (Array.isArray(term?.dictionary) ? term.dictionary : []));

/**
 * A term's `tag` and `dictionary` fields with the invariants applied.
 *
 * Plain-string tags are kept as strings, filtered against the tag list alone. A pair is kept when
 * its Dictionary exists, its tag is in that Dictionary's set and the tag list still holds the tag;
 * each kept pair adds its Dictionary to the membership. Membership in a Dictionary that no longer
 * exists is dropped.
 *
 * Only the fields present on the term are rewritten, plus `dictionary` when a pair implies one, so a
 * caller that sent neither keeps what is stored.
 *
 * @param {object} term
 * @param {Map<string, Dictionary>} dictionaries
 * @param {Set<string>} knownTags
 * @returns {object}
 */
export function withDictionaryInvariants(term, dictionaries, knownTags) {
    if (!term) return term;
    const next = { ...term };
    const implied = [];

    if (Array.isArray(term.tag)) {
        const seen = new Set();
        next.tag = term.tag.filter((entry) => {
            const pair = typeof entry === 'string' ? null : entry;
            const key = pair ? `${pair.dictionary}\u0000${pair.tag}` : `\u0000${entry}`;
            if (seen.has(key)) return false;
            seen.add(key);
            if (!pair) return knownTags.has(entry);
            const keep = knownTags.has(pair.tag) && !!dictionaries.get(pair.dictionary)?.tags.has(pair.tag);
            if (keep) implied.push(pair.dictionary);
            return keep;
        }).map((entry) => (typeof entry === 'string' ? entry : { dictionary: entry.dictionary, tag: entry.tag }));
    }

    if (Array.isArray(term.dictionary) || implied.length) {
        next.dictionary = [...new Set([...membershipOf(term), ...implied])]
            .filter((key) => dictionaries.has(key));
    }

    return next;
}

/**
 * A term with one Dictionary removed: its membership and every tag it carries in that Dictionary.
 *
 * @param {object} term
 * @param {string} dictionary
 * @returns {object}
 */
export const withoutDictionary = ((term, dictionary) => ({
    ...term,
    dictionary: membershipOf(term).filter((key) => key !== dictionary),
    tag: (Array.isArray(term.tag) ? term.tag : []).filter((entry) => (typeof entry === 'string'
        ? dictionary !== LEGACY_TAG_DICTIONARY
        : entry.dictionary !== dictionary)),
}));

/**
 * A key for a new Dictionary, from its name.
 *
 * @param {string} word
 * @param {Set<string>} taken
 * @returns {string}
 */
function mintKey(word, taken) {
    const base = String(word).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'dictionary';
    let key = base;
    for (let n = 2; taken.has(key); n += 1) key = `${base}-${n}`;
    return key;
}

/**
 * The Dictionary list, ready to store: each value named, a key minted for each new one, and each tag
 * set filtered to tags the tag list holds.
 *
 * A value arriving with a key keeps it, so renaming a Dictionary strands nothing.
 *
 * @param {Array<object>} values - Already tidied by `normaliseFacet`
 * @param {Set<string>} knownTags
 * @param {string} [language='en']
 * @returns {{values: Array<object>, errors: string[]}}
 */
export function prepareDictionaryValues(values = [], knownTags = new Set(), language = 'en') {
    const errors = [];
    const taken = new Set(values.map((value) => value.dictionary).filter(Boolean));
    const names = new Set();
    const keys = new Set();

    const prepared = values.map((value, index) => {
        const word = value.label?.[language] || value.dictionary || '';
        if (!word) errors.push(`Dictionary ${index + 1} has no name`);
        const folded = word.toLowerCase();
        if (word && names.has(folded)) errors.push(`"${word}" is in the list twice`);
        names.add(folded);

        const key = value.dictionary || mintKey(word, taken);
        taken.add(key);
        if (keys.has(key)) errors.push(`Two Dictionaries share the key "${key}"`);
        keys.add(key);

        const tags = [...new Set((Array.isArray(value.tags) ? value.tags : []).filter((tag) => knownTags.has(tag)))];
        return {
            ...value, dictionary: key, label: { ...value.label, [language]: word }, tags,
        };
    });

    return { values: prepared, errors };
}

/**
 * Check a term's links: each a known type pointing at another term, once.
 *
 * Whether the target exists is the caller's question, since it needs the store.
 *
 * @param {object} term
 * @param {Set<string>|undefined} linkTypes
 * @returns {string[]} Errors
 */
export function linkErrors(term, linkTypes) {
    if (term?.link === undefined) return [];
    if (!Array.isArray(term.link)) return ['A term’s links must be a list'];
    const errors = [];
    const seen = new Set();
    term.link.forEach((link) => {
        if (!link?.linkType || !link?.term || typeof link.term !== 'string') {
            errors.push('A link must say what kind it is and which term it points at');
            return;
        }
        if (linkTypes && !linkTypes.has(link.linkType)) {
            errors.push(`"${link.linkType}" is not a known kind of link. Use one of: ${[...linkTypes].join(', ')}`);
        }
        if (link.term === term._id) errors.push('A term cannot link to itself');
        const key = `${link.linkType} ${link.term}`;
        if (seen.has(key)) errors.push(`The ${link.linkType} link to ${link.term} is there twice`);
        seen.add(key);
    });
    return errors;
}
