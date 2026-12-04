/**
 * A view as flat CSV.
 *
 * What the columns are, what they are called and what order they come in is the view's profile
 * (`exportProfiles.js`). A view without one publishes the default columns, derived from the facets.
 *
 * One row per **term** by default, not per placement. A term in three collections is one row whose
 * `paths` cell names all three: a person editing a sheet wants one row to edit, and a term repeated
 * three times invites three divergent edits to the same definition. A profile may ask for a row per
 * placement instead, which is what a sheet of controlled values wants.
 *
 * @module vocabulary/generators/csv
 */

import { document } from '../../csv.js';

import { buildRows, joinCells } from './rows.js';
import { toZip } from './zip.js';

/**
 * A filename that cannot collide or surprise.
 *
 * Scheme names are written by people and reach a zip entry directly, so anything a filesystem reads
 * as a path or refuses outright has to go before it becomes a filename.
 *
 * @param {string} name
 * @returns {string}
 */
const fileSafe = ((name) => String(name)
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'sheet');

/**
 * @param {object} resolution
 * @param {object} profile
 * @param {Array<object>} facets
 * @returns {Promise<{body: string|Buffer, problems: object, contentType?: string, extension?: string}>}
 */
export async function toCsv(resolution, profile, facets) {
    const { groups, columns, problems } = buildRows(resolution, profile, facets);
    const delimiter = profile.delimiter ?? ',';
    const multi = profile.multi ?? ' | ';

    if (profile.split !== 'per-scheme') {
        return { body: document(columns, joinCells(groups[0].rows, multi), delimiter), problems };
    }

    // One CSV cannot hold several tables, so a split export is a zip of several files, and says so
    // in its extension.
    const files = groups.map((group) => ({
        name: `${fileSafe(group.name)}.csv`,
        body: document(columns, joinCells(group.rows, multi), delimiter),
    }));

    return {
        body: await toZip(files),
        problems,
        contentType: 'application/zip',
        extension: 'zip',
    };
}
