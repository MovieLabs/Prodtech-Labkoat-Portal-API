/**
 * Writing a table as CSV.
 *
 * @module csv
 */

/**
 * Quote a cell for CSV.
 *
 * Everything is quoted rather than only what needs it: a definition containing a comma, a newline
 * or a quote is ordinary in this data, and conditional quoting is where CSV writers go wrong.
 *
 * @param {*} value
 * @returns {string}
 */
export const cell = ((value) => `"${String(value ?? '').replace(/"/g, '""')}"`);

/**
 * One table as a CSV document.
 *
 * @param {Array<{header: string}>} columns
 * @param {Array<string[]>} rows
 * @param {string} delimiter
 * @returns {string}
 */
export function document(columns, rows, delimiter) {
    const lines = [
        columns.map((column) => cell(column.header)).join(delimiter),
        ...rows.map((row) => row.map(cell).join(delimiter)),
    ];
    return `${lines.join('\n')}\n`;
}
