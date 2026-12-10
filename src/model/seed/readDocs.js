/**
 * The OMC model documents (OMC-Development `Model/*.md`) as the seed reads them: each Part, its
 * headings, and every attributes and relationships table, with each cell's notation taken apart.
 *
 * The notation is the documents' own (`Overview-NotationalConventions/ClassDefinitions.md`), as
 * they write it, variants included:
 *
 * - **A caption** `*Attributes for Asset (subclass of Entity); member of …*`, which may wrap across
 *   lines; `*Relationships for Narrative Scene*`, whose subject may be narrowed (`Asset\[Script\]`)
 *   or a group of classes (`Narrative Entities`).
 * - **An attribute** in italics where it names a class; `→` where it is a relationship to an Entity;
 *   `[…]` where it may hold more than one; `<br>←for` after it for the back edge.
 * - **A relationship** `features→<br>←featuresIn`, `*for→ \[…\]*`, `*refinedBy*→`, `uses←` (a
 *   reverse written after its verb), or forward only (`for→`).
 * - **An end** `*Asset\[Script\]*` (narrowed by a value), `*Asset\<Digital Moving Image\>*`, or
 *   `*Participant(Director)*`; several joined by `;<br>`. A blank Domain cell is the row above's.
 *
 * Pure: it is given the documents' text and reads nothing itself.
 *
 * @module model/seed/readDocs
 */

const MANY = '[…]';

/** A cell's text without emphasis or escapes, its parts split at line breaks. */
const lines = ((cell) => String(cell ?? '')
    .replace(/&nbsp;/g, ' ')
    .replace(/\\([[\]<>()])/g, '$1')
    .split(/<br\s*\/?>/i)
    .map((part) => part.replace(/\*/g, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean));

/** One end of a relationship: a class's name, and the value or class it is narrowed to. */
const endOf = ((text) => {
    const match = /^(.*?)\s*[[<(]\s*(.+?)\s*[\]>)]\s*$/.exec(text);
    const name = (match ? match[1] : text).replace(/[{}]/g, '').trim();
    const mark = match ? { '[': 'square', '<': 'angle', '(': 'round' }[text[text.indexOf(match[2]) - 1]] ?? 'square' : null;
    return { name, ...(match ? { narrow: match[2], mark } : {}), ...(/^\{.*\}$/.test(text.trim()) ? { group: true } : {}) };
});

/** The ends a cell names: several joined by `;`. */
const endsOf = ((cell) => lines(cell).join(' ').replace(MANY, '').split(';').map((one) => one.trim()).filter(Boolean).map(endOf));

/**
 * A relationship cell: its forward verb and its reverse one, each with whether it may reach more
 * than one.
 *
 * @param {string} cell
 * @returns {{forward: {verb: string, many: boolean}|null, reverse: {verb: string, many: boolean}|null}}
 */
export function readRelationship(cell) {
    let forward = null;
    let reverse = null;
    lines(cell).forEach((line) => {
        const many = line.includes(MANY);
        const text = line.replace(MANY, '').replace(/\s+/g, ' ').trim();
        if (text.startsWith('←')) reverse = { verb: text.slice(1).trim(), many };
        else if (text.endsWith('←')) reverse = { verb: text.slice(0, -1).trim(), many };
        else if (text.includes('→')) forward = { verb: text.replace('→', '').trim(), many };
    });
    return { forward, reverse };
}

/**
 * An attribute cell: its name, and whether it is a relationship, may hold more than one, and has a
 * back edge.
 *
 * @param {string} cell
 * @returns {{name: string, relationship: boolean, many: boolean, back: string[], italic: boolean, grouped: boolean}}
 */
export function readAttribute(cell) {
    const [first = '', ...rest] = lines(cell);
    const back = rest.filter((line) => line.startsWith('←') || line.endsWith('←'))
        .map((line) => line.replace('←', '').replace(MANY, '').trim());
    return {
        name: first.replace(MANY, '').replace('→', '').replace(/^\((.*)\)$/, '$1').trim(),
        relationship: first.includes('→'),
        many: first.includes(MANY),
        back,
        italic: /^\s*\*/.test(String(cell)),
        // `(Asset Version Properties)`: a group of rows written elsewhere, not a row of its own.
        grouped: /^\(.*\)$/.test(first.replace(/\*/g, '').trim()),
    };
}

/** A table's rows as cells, from the line after its header to the first line that is not a row. */
const tableAt = ((text, from) => {
    const all = text.split(/\r?\n/);
    const rows = [];
    let at = from;
    while (at < all.length && !all[at].trim().startsWith('|')) at += 1;
    const header = (all[at] ?? '').split('|').slice(1, -1).map((cell) => cell.replace(/\*/g, '').trim());
    at += 2;
    while (at < all.length && all[at].trim().startsWith('|')) {
        rows.push(all[at].trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((cell) => cell.trim()));
        at += 1;
    }
    return { header, rows, end: at };
});

/**
 * What a caption says: the kind of table, its subject, and for an attributes table its parent.
 *
 * @param {string} caption - Without its asterisks
 * @returns {{kind: 'attributes'|'relationships', subject: object, parent: string|null}|null}
 */
export function readCaption(caption) {
    const text = caption.replace(/\\([[\]<>()])/g, '$1').replace(/\s+/g, ' ').trim();
    const attributes = /^Attributes for (.+?)(?: \((?:s|S)ubclass of ([^)]+)\))?(?:;.*)?$/.exec(text);
    if (attributes) return { kind: 'attributes', subject: endOf(attributes[1]), parent: attributes[2]?.trim() ?? null };
    const relationships = /^Relationships (?:for|between) (.+)$/i.exec(text);
    if (relationships) return { kind: 'relationships', subject: endOf(relationships[1]), parent: null };
    return null;
}

/**
 * Every Part and table in the documents.
 *
 * @param {Object<string, string>} documents - File name → markdown
 * @returns {{parts: Array<{file: string, title: string, headings: Array<{level: number, text: string, line: number}>}>,
 *   tables: Array<object>}}
 */
export function readDocs(documents) {
    const parts = [];
    const tables = [];
    Object.entries(documents).sort(([a], [b]) => (a < b ? -1 : 1)).forEach(([file, text]) => {
        const all = text.split(/\r?\n/);
        const headings = [];
        let title = '';
        for (let at = 0; at < all.length; at += 1) {
            const heading = /^(#{1,6})\s+(.*?)\s*$/.exec(all[at]);
            if (heading) {
                const level = heading[1].length;
                const words = heading[2].replace(/\*/g, '').replace(/\\/g, '').trim();
                if (level === 1 && !title) title = words;
                headings.push({ level, text: words, line: at + 1 });
                continue;
            }
            if (!/^\*(Attributes|Relationships)\s/.test(all[at])) continue;
            // A caption may wrap: read on to its closing asterisk.
            let caption = all[at];
            let end = at;
            while (!/\*\s*$/.test(caption.trim()) || caption.trim() === '*') {
                end += 1;
                if (end >= all.length || !all[end].trim()) break;
                caption = `${caption} ${all[end].trim()}`;
            }
            const read = readCaption(caption.trim().replace(/^\*|\*$/g, ''));
            if (!read) continue;
            const { header, rows, end: after } = tableAt(text, end + 1);
            const under = [];
            headings.forEach((one) => {
                while (under.length && under[under.length - 1].level >= one.level) under.pop();
                under.push(one);
            });
            tables.push({
                file, line: at + 1, ...read, headings: under.map((one) => one.text), header, rows,
            });
            at = after - 1;
        }
        parts.push({ file, title, headings });
    });
    return { parts, tables };
}

export { endsOf };
