/**
 * The output a generator last made for each Version, kept while the model it was made from is
 * unchanged, so an editor asking about one record after another does not regenerate a whole Version
 * each time.
 *
 * @module model/serializations/lastMade
 */

/**
 * @param {function(object): *} make - From a model (`openModel`) to what it generates
 * @returns {function(object): *} The same, made again only when the Version's model differs from the last one
 */
export const lastMade = ((make) => {
    const made = new Map();
    return ((model) => {
        // model.json is assembled in id order, so one model always gives one string.
        const key = JSON.stringify(model.raw);
        const version = model.raw.version.id;
        if (made.get(version)?.key !== key) made.set(version, { key, value: make(model) });
        return made.get(version).value;
    });
});
