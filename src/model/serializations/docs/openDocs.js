/**
 * How the OMC model documents write a model: a class's attributes table, in the notation of
 * `Model/Docs/Overview-NotationalConventions/ClassDefinitions.md`. Every cell is made here, from the
 * model, so every table is written the same way.
 *
 * - **Caption:** `Attributes for Asset (subclass of Entity)`.
 * - **Columns:** Attribute, Type, Description.
 * - **Attribute:** the model name. In italics where the attribute is the defined concept it holds
 *   (*Bounding Box*); `[…]` after it where it may hold more than one.
 * - **A relationship to an Entity** (an intrinsic edge, held by reference) ends in `→`, the Entity in
 *   the Type column: `Asset Structure →` | *Asset Structure*. Every other attribute holds its value.
 * - **An included Mixin** is a row of its own, `(Entity Properties)`: its attributes are the class's
 *   own, not nested.
 * - **Type:** a datatype by name (String, ISO Date); a defined class in italics, linked by its term
 *   id to the heading that defines it (`[*Entity Name*](mlv:c-000560)`); several joined by `or`.
 * - **Description:** whether it is required, the definition, the Controlled Vocabulary its values
 *   come from and whether that list is enumerated or suggested, then the row's note.
 *
 * @module model/serializations/docs/openDocs
 */

const DATATYPE = {
    string: 'String',
    integer: 'Integer',
    number: 'Number',
    boolean: 'Boolean',
    date: 'ISO Date',
    dateTime: 'ISO Date and Time',
    uri: 'URI',
    any: 'Any',
};
const FORMAT = {
    'date': 'ISO Date', 'date-time': 'ISO Date and Time', 'uri': 'URI', 'language': 'Language code', 'country': 'Country code',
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
    const many = ((row) => row.max === null || row.max > 1);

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
        const shown = markdown && isTheConcept ? `*${name}*` : name;
        return `${shown}${kind === 'relationship' ? ' →' : ''}${many(row) ? ' […]' : ''}`;
    });

    /** The type cell. */
    const type = ((propertyId) => {
        const p = model.prop(propertyId);
        if (!p) return '';
        return p.types.map((one) => {
            const classId = model.classIdOf(one);
            if (classId) return raw.classes[classId] ? linked(classId) : classId;
            if (one === 'string' && p.format) return FORMAT[p.format] ?? 'String';
            return DATATYPE[one] ?? one;
        }).join(' or ');
    });

    /** Whether a row must be given, and how many it may hold. */
    const requirement = ((row) => {
        let said = 'Optional.';
        if (row.min === 1 && row.max === 1) said = 'Required.';
        else if (row.min >= 1) said = row.min === 1 ? 'At least one required.' : `At least ${row.min} required.`;
        if (row.max !== null && row.max > 1) said = `${said} Up to ${row.max}.`;
        return said;
    });

    /** The description cell. */
    const description = ((row) => {
        const p = model.prop(row.property);
        const vocabulary = p?.vocabulary && raw.vocabularies[p.vocabulary];
        return [
            p?.status === 'deprecated' && 'Deprecated.',
            requirement(row),
            sentence(model.term(row.property)?.definition),
            vocabulary && `Values from ${linked(p.vocabulary)}, ${vocabulary.strictness === 'closed' ? 'enumerated' : 'suggested'}.`,
            p?.minimum_value !== undefined && p?.maximum_value !== undefined && `From ${p.minimum_value} to ${p.maximum_value}.`,
            p?.minimum_value !== undefined && p?.maximum_value === undefined && `At least ${p.minimum_value}.`,
            p?.minimum_value === undefined && p?.maximum_value !== undefined && `At most ${p.maximum_value}.`,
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
        if (c.kind === 'mixin') {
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
            made.length ? table(['Attribute', 'Type', 'Description'], made.map((row) => row.cells)) : 'No attributes of its own.',
            key(made) && `*${key(made)}.*`,
            subclasses.length && `Subclasses: ${subclasses.map(linked).join(', ')}.`,
        ].filter(Boolean).join('\n\n');
    });

    return {
        attribute, type, description, requirement, rows, caption, classMarkdown, linked, kindOf,
    };
}
