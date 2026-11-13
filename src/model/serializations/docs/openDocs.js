/**
 * How the OMC model documents write a model: a class's attributes table, in the notation of
 * `Model/Docs/Overview-NotationalConventions/ClassDefinitions.md`. Every cell is made here, from the
 * model, so every table is written the same way.
 *
 * - **Caption:** `Attributes for Asset (subclass of Entity)`.
 * - **Columns:** Attribute, Type, Notes.
 * - **Attribute:** the model name, linked by its term id to where its definition is. In italics
 *   where the attribute is the defined concept it holds (*Bounding Box*); `[…]` after it where it
 *   may hold more than one.
 * - **A relationship to an Entity** (an intrinsic edge, held by reference) ends in `→`, the Entity in
 *   the Type column: `Asset Structure →` | *Asset Structure*. Every other attribute holds its value.
 * - **An included Mixin** is a row of its own, `(Entity Properties)`: its attributes are the class's
 *   own, not nested.
 * - **Type:** a base datatype by name (String, Integer); a named datatype or a defined class in
 *   italics, linked by its term id to the heading that defines it (`[*ISO Date*](mlv:…)`); several
 *   joined by `or`.
 * - **Notes:** only what a reader must be told: Deprecated, Required (an attribute is otherwise
 *   optional, so that goes unsaid), the Controlled Vocabulary its values come from and whether that
 *   list is enumerated or suggested, then the row's own note.
 *
 * @module model/serializations/docs/openDocs
 */

const DATATYPE = {
    string: 'String',
    integer: 'Integer',
    number: 'Number',
    boolean: 'Boolean',
    any: 'Any',
};

/** A cell's text, with the pipes and line breaks a table cannot hold taken out. */
const cell = ((text) => String(text ?? '').replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim());
/** A sentence, ending in a full stop. */
const sentence = ((text) => {
    const trimmed = String(text ?? '').trim();
    if (!trimmed) return '';
    return /[.!?)]$/.test(trimmed) ? trimmed : `${trimmed}.`;
});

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

/**
 * @param {object} model - From `openModel`
 * @returns {object}
 */
export function openDocs(model) {
    const { raw } = model;

    /** A defined concept in italics, linked to its heading where the vocabulary holds its term. */
    const linked = ((id) => (id.startsWith('mlv:') ? `[*${model.label(id)}*](${id})` : `*${model.label(id)}*`));
    const many = ((row) => model.isList(row));

    /** What a row is: a relationship to an Entity, a defined structure, or a value. */
    const kindOf = ((row) => {
        if (model.isIntrinsic(row.property)) return 'relationship';
        if (model.classTypes(row.property).length) return 'structure';
        return 'value';
    });

    /** The attribute cell, as plain text (for a tree) or as markdown. */
    const attribute = ((row, { markdown = true } = {}) => {
        const name = model.label(row.property);
        const kind = kindOf(row);
        // The attribute is the concept it holds: Bounding Box holding a Bounding Box.
        const isTheConcept = kind === 'structure' && model.classTypes(row.property).includes(row.property);
        let shown = name;
        if (markdown) {
            const text = isTheConcept ? `*${name}*` : name;
            shown = row.property.startsWith('mlv:') ? `[${text}](${row.property})` : text;
        }
        return `${shown}${kind === 'relationship' ? ' →' : ''}${many(row) ? ' […]' : ''}`;
    });

    /** The type cell. */
    const type = ((propertyId) => {
        const p = model.prop(propertyId);
        if (!p) return '';
        return p.types.map((one) => {
            const classId = model.classIdOf(one);
            if (classId) return raw.classes[classId] ? linked(classId) : classId;
            const named = model.datatypeIdOf(one);
            if (named) return raw.datatypes[named] ? linked(named) : named;
            return DATATYPE[one] ?? one;
        }).join(' or ');
    });

    /** Whether a row must be given (only when it must), and, for a list, how many it holds. */
    const requirement = ((row) => {
        const range = row.cardinality;
        const said = row.required ? ['Required.'] : [];
        if (range && range.minItems > 1) said.push(`At least ${range.minItems}.`);
        if (range && range.maxItems !== null) said.push(`Up to ${range.maxItems}.`);
        return said.join(' ');
    });

    /** The notes cell. */
    const description = ((row) => {
        const p = model.prop(row.property);
        const vocabulary = p?.vocabulary && raw.vocabularies[p.vocabulary];
        return [
            p?.deprecated && 'Deprecated.',
            requirement(row),
            vocabulary && `Values from ${linked(p.vocabulary)}, ${vocabulary.strictness === 'closed' ? 'enumerated' : 'suggested'}.`,
            row.note,
        ].filter(Boolean).join(' ');
    });

    /** The rows of a class's attributes table: its Mixins, then its own rows in order. */
    const rows = ((classId) => {
        const c = model.cls(classId);
        if (!c) return [];
        return [
            ...c.mixins.map((mixinId) => ({
                kind: 'mixin',
                cells: [`(${linked(mixinId)})`, '', `Included: each of its attributes is an attribute of ${model.label(classId)} itself.`],
                plain: `(${model.label(mixinId)})`,
            })),
            ...c.properties.filter((row) => raw.properties[row.property]).map((row) => ({
                kind: kindOf(row),
                property: row.property,
                cells: [attribute(row), type(row.property), description(row)],
                plain: attribute(row, { markdown: false }),
            })),
        ];
    });

    /** What the class is, for the table's caption. */
    const caption = ((classId) => {
        const c = model.cls(classId);
        if (model.kindOf(classId) === 'mixin') {
            const takers = model.includers(classId).map((id) => model.label(id));
            return `${model.label(classId)}${takers.length ? `, included in ${takers.join(', ')}` : ''}`;
        }
        return `Attributes for ${model.label(classId)}${c.is_a && raw.classes[c.is_a] ? ` (subclass of ${model.label(c.is_a)})` : ''}`;
    });

    /** The key under a table to the marks it uses, or empty where it uses none. */
    const key = ((made) => [
        made.some((row) => row.kind === 'relationship') && '→ a relationship to an Entity, held by reference',
        made.some((row) => row.cells[0].endsWith('[…]')) && '[…] more than one may be given',
        made.some((row) => row.kind === 'mixin') && '( ) an included Mixin',
    ].filter(Boolean).join('; '));

    /**
     * A class's attributes table as markdown, captioned, with its key and its Subclasses.
     *
     * @param {string} classId
     * @returns {string}
     */
    const classMarkdown = ((classId) => {
        const made = rows(classId);
        const subclasses = model.subclasses(classId);
        return [
            `*${caption(classId)}*`,
            made.length ? table(['Attribute', 'Type', 'Notes'], made.map((row) => row.cells)) : 'No attributes of its own.',
            key(made) && `*${key(made)}.*`,
            subclasses.length && `Subclasses: ${subclasses.map(linked).join(', ')}.`,
        ].filter(Boolean).join('\n\n');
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

    return {
        datatypeMarkdown,
        attribute, type, description, requirement, rows, caption, classMarkdown, linked, kindOf,
    };
}
