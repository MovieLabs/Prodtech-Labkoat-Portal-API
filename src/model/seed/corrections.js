/**
 * Corrections to v3.0 the seed applies before it assembles the Version: each a decision about a v3.0
 * bug, made by a person and recorded here with its reason, so the seeded model is the corrected one
 * and the parity report says which differences they explain.
 *
 * A correction is applied to the read schema (`readSchema`'s output), so the assembly sees v3.0 as
 * it should have been written.
 *
 * @module model/seed/corrections
 */

/**
 * @typedef {object} Correction
 * @property {'typeValue'} kind - `typeValue`: give a class's `<name>Type` another value
 * @property {string} class - The class, by its v3.0 name
 * @property {string} value - The value it gains
 * @property {string} because
 */

/** @type {Correction[]} */
export const V3_0_CORRECTIONS = [
    {
        kind: 'typeValue',
        class: 'TaskStructure',
        value: 'taskGroup',
        because: 'taskStructureProperties holds taskGroup, but taskStructureType offers no Task Group: Task Group is a Subclass of Task Structure, as Asset Group and Participant Group are (decided 2026-11-12)',
    },
];

/**
 * A read schema with the corrections applied, and what each did.
 *
 * @param {object} read - From `readSchema`
 * @param {Correction[]} corrections
 * @returns {{read: object, decisions: Array<{kind: string, where: string, message: string}>}}
 */
export function applyCorrections(read, corrections) {
    const out = structuredClone(read);
    const decisions = [];
    corrections.forEach((correction) => {
        const cls = out.classes.find((one) => one.name === correction.class);
        const key = `${correction.class[0].toLowerCase()}${correction.class.slice(1)}Type`;
        const row = cls?.rows.find((one) => one.key === key);
        if (!row) {
            decisions.push({ kind: 'correction', where: `${correction.class}.${key}`, message: `not found, so not applied: ${correction.because}` });
            return;
        }
        row.value.values = [...new Set([...(row.value.values ?? []), correction.value])];
        decisions.push({ kind: 'correction', where: `${correction.class}.${key}`, message: `gains the value ${correction.value}: ${correction.because}` });
    });
    return { read: out, decisions };
}
