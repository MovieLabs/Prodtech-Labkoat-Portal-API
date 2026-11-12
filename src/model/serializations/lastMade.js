/**
 * The output a generator last made, kept while the model it was made from is unchanged, so an
 * editor asking about one record after another does not regenerate a whole Line each time.
 *
 * @module model/serializations/lastMade
 */

/**
 * @param {function(object): *} make - From a model (`openModel`) to what it generates
 * @returns {function(object): *} The same, made again only when the model differs from the last one
 */
export const lastMade = ((make) => {
    let made = null;
    return ((model) => {
        // model.json is assembled in id order, so one model always gives one string.
        const key = JSON.stringify(model.raw);
        if (made?.key !== key) made = { key, value: make(model) };
        return made.value;
    });
});
