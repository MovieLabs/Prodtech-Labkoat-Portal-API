/**
 * The named datatypes v3.0's patterns are, each with the name and definition it is given. v3.0
 * repeats each pattern on every property that uses it; the seed makes one datatype of each, and
 * names a datatype for a range after the property it narrows.
 *
 * @module model/seed/datatypes
 */

/** @type {Array<{pattern: string, label: string, definition: string}>} */
export const V3_0_DATATYPES = [
    {
        pattern: String.raw`^\d{4}-[01]\d-[0-3]\d$`,
        label: 'ISO Date',
        definition: 'A calendar date, written as ISO 8601 writes one: 2026-11-12.',
    },
    {
        pattern: String.raw`^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$`,
        label: 'ISO Date and Time',
        definition: 'A moment, written as ISO 8601 writes one, with its offset from UTC: 2026-11-12T09:30:00Z.',
    },
    {
        pattern: String.raw`^(-?)P(?=.)((\d+)Y)?((\d+)M)?((\d+)D)?(T(?=.)((\d+)H)?((\d+)M)?(\d*(\.\d+)?S)?)?$`,
        label: 'ISO Duration',
        definition: 'A length of time, written as an ISO 8601 duration: P1DT2H30M.',
    },
    {
        pattern: '^[A-Z][A-Z]$',
        label: 'Country Code',
        definition: 'A country, written as its ISO 3166-1 alpha-2 code: GB.',
    },
];
