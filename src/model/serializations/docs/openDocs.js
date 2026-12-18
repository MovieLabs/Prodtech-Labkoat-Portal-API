/**
 * How the OMC model documents write a model: a class's attributes table, in the notation of
 * `Model/Docs/Overview-NotationalConventions/ClassDefinitions.md`. Every cell is made here, from the
 * model, so every table is written the same way.
 *
 * - **Caption:** `Attributes for Asset (subclass of Entity)`.
 * - **Columns:** Attribute, Type, Notes.
 * - **Attribute:** the model name, as text: the table is where the attribute is defined. In italics
 *   where the attribute is the defined concept it holds (*Bounding Box*); `[…]` after it where it
 *   may hold more than one.
 * - **A relationship to an Entity** (an intrinsic edge, held by reference) ends in `→`, the Entity in
 *   the Type column: `Asset Structure →` | *Asset Structure*. Every other attribute holds its value.
 * - **Type:** a base datatype by name (String, Integer); a named datatype or a defined class in
 *   italics, linked by its term id to the heading that defines it (`[*ISO Date*](mlv:…)`); several
 *   joined by `or`.
 * - **Notes:** only what a reader must be told: Deprecated, Required (an attribute is otherwise
 *   optional, so that goes unsaid), the Controlled Vocabulary its values come from and whether that
 *   list is enumerated or suggested, then the row's own note, or the property's definition where the
 *   row has none.
 * - **The back edge of an intrinsic edge** follows its attribute: `Production Scene →<br>←for`.
 * - **A row the class specializes**, its own or inherited, is written once per Specialization: the
 *   narrower range in the Type column (`Asset[Material]`), the attribute named on the first line
 *   only, and Notes saying it is suggested, what the row allows, then its own note.
 *
 * A document's `{{inherited=…}}` draws the same table going on with the rows the class inherits, a
 * group for each class they come from, its nearest parent first: a row in bold naming the class and
 * marked `<!-- inherited -->`, then that class's own rows as its own table writes them. Any viewer
 * shows one table; the Portal folds each group, closed to begin with.
 *
 * A class's relationships table, `Relationships for Narrative Scene`, has the columns Domain,
 * Relationship, Range and Notes, a row for each edge from it, grouped as the model groups them
 * (`classEdges`), the groups an editor lists too:
 *
 * - **A verb edge**, `features→[…]<br>←featuresIn[…]`, `[…]` after a verb that may reach more than one.
 * - **Then each intrinsic edge's back edge**, on the class it reaches: `for→`, noted as the inverse of
 *   the attribute. So one edge record is written in both places it is read.
 * - **An end narrowed** to a Controlled Vocabulary value is written `Asset[Script]`, or
 *   `Asset<Digital Moving Image>` where the vocabulary's docs block says so.
 *
 * A Controlled Vocabulary's values table, `Values of Material Type (suggested)`, has a row for each
 * of its terms, each indented beneath its broader term, and a Definition column where any term has a
 * definition. A term the vocabulary does not list as a value is in italics, noted under the table.
 *
 * @module model/serializations/docs/openDocs
 */

import { definitionText } from '../../../vocabulary/store/normalise.js';
import { isLocal } from '../../terms.js';
import { broaderOf } from '../../vocabularyRules.js';
import { camel } from '../casing.js';

const DATATYPE = {
    string: 'String',
    integer: 'Integer',
    number: 'Number',
    boolean: 'Boolean',
    any: 'Any',
};

/** A cell's text, with the pipes and line breaks a table cannot hold taken out. */
const cell = ((text) => String(text ?? '').replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim());
/** A definition as a sentence, ended as the vocabulary stores one; a Version's own terms are not stored through it. */
const sentence = ((text) => definitionText(String(text ?? '')));

/**
 * @param {string[]} headers
 * @param {string[][]} rows
 * @returns {string}
 */
export const table = ((headers, rows) => [
    `| ${headers.map((header) => `**${header}**`).join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${row.map(cell).join(' | ')} |`),
].join('\n'));

const ATTRIBUTE_COLUMNS = ['Attribute', 'Type', 'Notes'];
const NO_OWN = 'No attributes of its own.';

/** What marks the row naming a group of inherited rows; the Portal's `markdownHtml.js` folds by it. */
const INHERITED_MARK = '<!-- inherited -->';

/** The kind of record each Table is drawn from, by the view a document cites it with (`{{view=id}}`). */
export const TABLE_VIEWS = {
    properties: 'class', inherited: 'class', edges: 'class', values: 'vocabulary',
};

/**
 * @param {object} model - From `openModel`
 * @returns {object}
 */
export function openDocs(model) {
    const { raw } = model;

    /** A defined concept in italics, linked to its heading where the vocabulary holds its term. */
    const linked = ((id) => (isLocal(id) ? `*${model.label(id)}*` : `[*${model.label(id)}*](${id})`));
    const many = ((row) => model.isList(row));

    /** What a row is: a relationship to an Entity, a defined structure, or a value. */
    const kindOf = ((row) => {
        if (model.isIntrinsic(row)) return 'relationship';
        if (model.classTypes(row).length) return 'structure';
        return 'value';
    });

    /** A verb as the documents write it: `featuresIn`. */
    const verbWord = ((verbId) => camel(model.label(verbId)));
    /** A direction of an edge as the documents write its word: a verb, or an intrinsic property. */
    const directionWord = ((end) => (end.verb ? verbWord(end.verb) : camel(model.label(end.path[end.path.length - 1]))));
    /** Whether a direction of an edge may reach more than one. */
    const reachesMany = ((end) => {
        if (end.verb) return (model.verbMax(end) ?? Infinity) > 1;
        const last = end.path[end.path.length - 1];
        return Object.keys(raw.classes).flatMap(model.allRows).some((row) => row.property === last && model.isList(row));
    });

    /** One end of an edge, in italics and linked, with the value it is narrowed to: `Asset[Script]`. */
    const endCell = ((edge, at) => {
        const id = edge[at];
        const value = edge.narrow?.[at];
        if (!value) return linked(id);
        const by = model.narrowingOf(id, value);
        const [open, close] = by?.kind === 'value' && raw.vocabularies[by.vocabulary]?.docs?.narrowMark === 'angle' ? ['<', '>'] : ['\\[', '\\]'];
        const text = `*${model.label(id)}${open}${model.label(value)}${close}*`;
        return isLocal(id) ? text : `[${text}](${id})`;
    });

    /** The back edges an attribute's row carries: the reverse of each intrinsic edge it is the forward direction of. */
    const backEdges = ((classId, propertyId) => model.edgeEnds()
        .filter(({ edge, side, end }) => side === 'forward' && end.path?.[end.path.length - 1] === propertyId
            && (edge.domain === classId || end.path.length > 1))
        .map(({ edge }) => model.reverseOf(edge)).filter(Boolean));

    /** The attribute cell, as plain text (for a tree) or as markdown. */
    const attribute = ((row, { markdown = true, classId = null } = {}) => {
        const name = model.label(row.property);
        const kind = kindOf(row);
        // The attribute is the concept it holds: Bounding Box holding a Bounding Box.
        const isTheConcept = kind === 'structure' && model.classTypes(row).includes(row.property);
        const shown = markdown && isTheConcept ? `*${name}*` : name;
        const back = markdown && classId && kind === 'relationship'
            ? [...new Set(backEdges(classId, row.property).map(directionWord))].map((word) => `<br>←${word}`).join('')
            : '';
        return `${shown}${kind === 'relationship' ? ' →' : ''}${many(row) ? ' […]' : ''}${back}`;
    });

    /** The type cell: what the row holds. */
    const type = ((row) => row.types.map((one) => {
        const classId = model.classIdOf(one);
        if (classId) return raw.classes[classId] ? linked(classId) : classId;
        const named = model.datatypeIdOf(one);
        if (named) return raw.datatypes[named] ? linked(named) : named;
        return DATATYPE[one] ?? one;
    }).join(' or '));

    /** Whether a row must be given (only when it must), and, for a list, how many it holds. */
    const requirement = ((row) => {
        const range = row.cardinality;
        const said = row.required ? ['Required.'] : [];
        if (range && range.minItems > 1) said.push(`At least ${range.minItems}.`);
        if (range && range.maxItems !== null) said.push(`Up to ${range.maxItems}.`);
        return said.join(' ');
    });

    /** The notes cell: what the row says, its note, or the property's definition where it has no note. */
    const description = ((row) => {
        const vocabulary = row.vocabulary && raw.vocabularies[row.vocabulary];
        return [
            model.prop(row.property)?.deprecated && 'Deprecated.',
            requirement(row),
            vocabulary && `Values from ${linked(row.vocabulary)}, ${vocabulary.strictness === 'closed' ? 'enumerated' : 'suggested'}.`,
            row.note || model.term(row.property)?.definition,
        ].filter(Boolean).join(' ');
    });

    /** A class's own rows, in order. */
    const rows = ((classId) => (model.cls(classId)?.properties ?? []).map((row) => ({
        kind: kindOf(row),
        property: row.property,
        cells: [attribute(row, { classId }), type(row), description(row)],
        plain: attribute(row, { markdown: false }),
    })));

    /** A Specialization's range, narrowed as an edge's end is: `Asset[Material]`. */
    const specializedType = ((one) => endCell({ range: one.range, narrow: one.narrow ? { range: one.narrow } : undefined }, 'range'));
    /** Its notes: what the row requires, that this is practice and what the row allows, and its own note. */
    const specializedNotes = ((row, one) => [
        model.prop(row.property)?.deprecated && 'Deprecated.',
        requirement(row),
        `Suggested; any ${type(row)} is valid.`,
        one.note,
    ].filter(Boolean).join(' '));

    /**
     * The cells of a class's attributes table: each own row, and each inherited row it specializes,
     * in the order it has them. A specialized row gives its Specializations as its type, one per line,
     * the attribute named on the first.
     */
    const tableRows = ((classId) => {
        const specializations = model.cls(classId)?.specializations ?? [];
        const of = ((propertyId) => specializations.filter((one) => one.property === propertyId));
        return model.allRows(classId).filter((row) => !row.inherited || of(row.property).length).flatMap((row) => {
            const mine = of(row.property);
            if (!mine.length) return [[attribute(row, { classId }), type(row), description(row)]];
            return mine.map((one, at) => [at ? '' : attribute(row, { classId }), specializedType(one), specializedNotes(row, one)]);
        });
    });

    /** The notes on an edge's row: its exceptions, then its own note. */
    const edgeNotes = ((edge, inverseOf = '') => [
        inverseOf,
        edge.deprecated && 'Deprecated.',
        ...['domain', 'range'].filter((at) => edge.except?.[at]).map((at) => `Not ${model.label(edge[at])}: ${edge.except[at].map((id) => model.label(id)).join(', ')}.`),
        edge.docs?.note,
    ].filter(Boolean).join(' '));

    /** A relationships-table row for each group of a class's edges it holds; the intrinsic ones are its attributes. */
    const ROW_OF = {
        verbs: ((edge, classId) => {
            const end = edge.forward;
            const reverse = model.reverseOf(edge);
            const back = reverse ? `<br>←${directionWord(reverse)}${reachesMany(reverse) ? '[…]' : ''}` : '';
            return {
                edge: edge.id,
                classId,
                verbs: [end.verb, reverse?.verb].filter(Boolean),
                cells: [endCell(edge, 'domain'), `${verbWord(end.verb)}→${reachesMany(end) ? '[…]' : ''}${back}`, endCell(edge, 'range'), edgeNotes(edge)],
            };
        }),
        reverses: ((edge, classId) => {
            const end = model.reverseOf(edge);
            const inverse = `The inverse of ${model.label(edge.domain)}'s ${model.label(edge.forward.path[edge.forward.path.length - 1])} attribute.`;
            return {
                edge: edge.id,
                classId,
                verbs: [end.verb],
                cells: [endCell(edge, 'range'), `${verbWord(end.verb)}→${reachesMany(end) ? '[…]' : ''}`, endCell(edge, 'domain'), edgeNotes(edge, inverse)],
            };
        }),
    };
    /**
     * The rows of every class's relationships table, in the groups and the order the model gives a
     * class's edges (`classEdges`): its verb edges, then each intrinsic edge's reverse to it.
     */
    const relationshipRows = (() => Object.keys(raw.classes).flatMap((classId) => Object.entries(model.classEdges(classId))
        .filter(([group]) => ROW_OF[group])
        .flatMap(([group, directions]) => directions.map(({ edge: id }) => ROW_OF[group](raw.edges.find((one) => one.id === id), classId)))));
    /** The rows of a class's relationships table. */
    const relationships = ((classId) => relationshipRows().filter((row) => row.classId === classId).map((row) => row.cells));

    /** What the class is, for the table's caption. */
    const caption = ((classId) => {
        const c = model.cls(classId);
        return `Attributes for ${model.label(classId)}${c.is_a && raw.classes[c.is_a] ? ` (subclass of ${model.label(c.is_a)})` : ''}`;
    });

    /**
     * A class's attributes table as markdown, captioned, with its key and its Subclasses.
     *
     * @param {string} classId
     * @returns {string}
     */
    const classMarkdown = ((classId) => {
        const attributes = attributesTable(classId);
        const related = relationshipsTable(classId);
        return [
            `*${attributes.caption}*`,
            attributes.markdown,
            related && `*${related.caption}*`,
            related?.markdown,
        ].filter(Boolean).join('\n\n');
    });

    /**
     * A class's attributes table, for a document's `{{properties=…}}`: its caption, and the table with
     * its Subclasses beneath it. For `{{inherited=…}}`, the same table goes on with the rows it
     * inherits.
     *
     * @param {string} classId
     * @param {{inherited?: boolean}} [options]
     * @returns {{caption: string, markdown: string}}
     */
    const attributesTable = ((classId, { inherited = false } = {}) => {
        const own = tableRows(classId);
        const held = inherited ? inheritedRows(classId) : [];
        // A class with only inherited rows says so in the table's first row.
        const made = [...(own.length || !held.length ? own : [[`*${NO_OWN}*`, ...ATTRIBUTE_COLUMNS.slice(1).map(() => '')]]), ...held];
        const subclasses = model.subclasses(classId);
        return {
            caption: caption(classId),
            markdown: [
                made.length ? table(ATTRIBUTE_COLUMNS, made) : NO_OWN,
                subclasses.length && `Subclasses: ${subclasses.map(linked).join(', ')}.`,
            ].filter(Boolean).join('\n\n'),
        };
    });

    /**
     * The rows a class inherits, a group for each class they come from, its nearest parent first:
     * a row marked `<!-- inherited -->` naming the class, then that class's own rows.
     */
    const inheritedRows = ((classId) => model.ancestors(classId).flatMap((from) => {
        const held = rows(from).map((row) => row.cells);
        if (!held.length) return [];
        const named = `${INHERITED_MARK}**Inherited from ${model.label(from)} (${held.length} ${held.length === 1 ? 'attribute' : 'attributes'})**`;
        return [[named, ...ATTRIBUTE_COLUMNS.slice(1).map(() => '')], ...held];
    }));

    /**
     * A class's relationships table, for a document's `{{edges=…}}`, or null where it has none.
     *
     * @param {string} classId
     * @returns {{caption: string, markdown: string}|null}
     */
    const relationshipsTable = ((classId) => {
        const related = relationships(classId);
        return related.length
            ? { caption: `Relationships for ${model.label(classId)}`, markdown: table(['Domain', 'Relationship', 'Range', 'Notes'], related) }
            : null;
    });

    /**
     * A Controlled Vocabulary's values table, for a document's `{{values=…}}`.
     *
     * @param {string} vocabularyId
     * @returns {{caption: string, markdown: string}}
     */
    const valuesTable = ((vocabularyId) => {
        const vocabulary = raw.vocabularies[vocabularyId];
        const listed = new Set(model.listedValues(vocabularyId));
        // Top down, each term then those beneath it; a missing broader term puts a term at the top.
        // Terms in a loop (the model check reports it) and those beneath them follow last, unindented.
        const ordered = [];
        const seen = new Set();
        const walk = ((broader, depth) => vocabulary.values
            .filter((one) => (broader ? one.broader === broader : !broaderOf(vocabulary.values, one)) && !seen.has(one.term))
            .forEach((one) => {
                seen.add(one.term);
                ordered.push({ value: one, depth });
                walk(one.term, depth + 1);
            }));
        walk(null, 0);
        vocabulary.values.filter((one) => !seen.has(one.term)).forEach((one) => ordered.push({ value: one, depth: 0 }));
        const defined = ordered.some(({ value }) => model.term(value.term)?.definition);
        const lines = ordered.map(({ value, depth }) => {
            const name = listed.has(value) ? model.label(value.term) : `*${model.label(value.term)}*`;
            const cells = [`${'&emsp;'.repeat(depth)}${name}`];
            if (defined) cells.push(sentence(model.term(value.term)?.definition));
            return cells;
        });
        const grouping = ordered.length > listed.size;
        return {
            caption: `Values of ${model.label(vocabularyId)} (${vocabulary.strictness === 'closed' ? 'enumerated' : 'suggested'})`,
            markdown: [
                lines.length ? table(defined ? ['Value', 'Definition'] : ['Value'], lines) : 'No values.',
                grouping && 'Terms in italics group the values beneath them and are not values themselves.',
            ].filter(Boolean).join('\n\n'),
        };
    });

    /** A named datatype's own table: what it narrows, and how. */
    const datatypeMarkdown = ((datatypeId) => {
        const d = model.datatype(datatypeId);
        let range = '';
        if (d.minimum_value !== undefined && d.maximum_value !== undefined) range = `From ${d.minimum_value} to ${d.maximum_value}`;
        else if (d.minimum_value !== undefined) range = `At least ${d.minimum_value}`;
        else if (d.maximum_value !== undefined) range = `At most ${d.maximum_value}`;
        return [
            `*Datatype ${model.label(datatypeId)}*`,
            table(['Base', 'Pattern', 'Range', 'Definition'], [[DATATYPE[d.base] ?? d.base, d.pattern !== undefined ? `\`${d.pattern}\`` : '', range, sentence(model.term(datatypeId)?.definition)]]),
        ].join('\n\n');
    });

    /**
     * The Table a document's `{{view=id}}` draws: `{caption, markdown}`, or `{refused}` saying why there
     * is none. A class with no relationships has a table saying so.
     *
     * @param {string} view
     * @param {string} key
     * @returns {{caption: string, markdown: string}|{refused: string}}
     */
    const tableFor = ((view, key) => {
        if (!Object.hasOwn(TABLE_VIEWS, view)) return { refused: `A document draws no ${view} table; it draws ${Object.keys(TABLE_VIEWS).join(', ')}` };
        if (TABLE_VIEWS[view] === 'vocabulary') {
            return Object.hasOwn(raw.vocabularies, key) ? valuesTable(key) : { refused: `${key} is not a Controlled Vocabulary of this Version, so it has no values` };
        }
        if (!Object.hasOwn(raw.classes, key)) return { refused: `${key} is not a class in the entity structure, so it has no ${view}` };
        if (view === 'properties') return attributesTable(key);
        if (view === 'inherited') return attributesTable(key, { inherited: true });
        return relationshipsTable(key) ?? { caption: `Relationships for ${model.label(key)}`, markdown: 'No relationships.' };
    });

    return {
        datatypeMarkdown, attribute, type, description, rows, relationships, relationshipRows, classMarkdown, valuesTable, tableFor, linked, verbWord,
    };
}
