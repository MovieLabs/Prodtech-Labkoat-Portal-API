/**
 * A Build: a Version's outputs (`outputs.js`), each at its path, ready to be zipped and unpacked at
 * the root of the model repository.
 *
 * A **test** Build takes any Version and writes every output a test writes, its report saying what
 * would stop it publishing. A **publication** Build also writes the outputs consumers read, and is
 * refused unless the Version is frozen, the check finds no error, and every term is published.
 *
 * @module model/build/build
 */

import { openModel } from '../openModel.js';

import { OUTPUTS, pathOf } from './outputs.js';

/** The two kinds of Build. */
export const BUILD_KINDS = ['test', 'publication'];

/**
 * Why a Version cannot be built for publication; empty where it can.
 *
 * @param {object} version - The Version record's body
 * @param {Array<object>} findings - The model check's
 * @returns {string[]}
 */
export function publicationRefusals(version, findings) {
    const count = ((severity) => findings.filter((f) => f.severity === severity).length);
    return [
        !version.frozen && 'The Version is not frozen.',
        count('error') && `The model check finds ${count('error')} errors.`,
        count('release') && `${count('release')} terms or records are not yet published.`,
    ].filter(Boolean);
}

/**
 * The outputs a Build of a Version writes, with where each goes.
 *
 * @param {object} version - The Version record's body, with its id
 * @param {'test'|'publication'} kind
 * @returns {Array<{id: string, label: string, path: string, publication: boolean}>}
 */
export function plannedOutputs(version, kind) {
    return OUTPUTS
        .filter((output) => kind === 'publication' || !output.publication)
        .map((output) => ({
            id: output.id, label: output.label, path: pathOf(output, version), publication: Boolean(output.publication),
        }))
        .filter((output) => output.path !== null);
}

/**
 * Make a Build's files.
 *
 * @param {object} params
 * @param {object} params.version - The Version record's body, with its id
 * @param {Array<object>} params.records - The Version's records
 * @param {object} params.raw - Its model.json
 * @param {Object<string, object>} [params.docTerms] - The terms its documents may cite that the model
 *   does not name, by id: its Dictionaries' members
 * @param {Array<object>} params.findings - Its model check's findings
 * @param {'test'|'publication'} params.kind
 * @param {string[]} [params.only] - Just these outputs, by id
 * @returns {{files: Array<{name: string, body: string}>, refusals: string[]}} No files where a
 *   publication Build is refused
 */
export function makeBuild({
    version, records, raw, docTerms = {}, findings, kind, only = null,
}) {
    const refusals = publicationRefusals(version, findings);
    if (kind === 'publication' && refusals.length) return { files: [], refusals };
    const context = {
        version, records, raw, docTerms, model: openModel(raw), findings, kind, refusals,
    };
    const files = plannedOutputs(version, kind)
        .filter((output) => !only || only.includes(output.id))
        .flatMap((planned) => {
            const made = OUTPUTS.find((output) => output.id === planned.id).make(context);
            if (!planned.path.endsWith('/')) return [{ name: planned.path, body: made }];
            return Object.entries(made).map(([name, body]) => ({ name: `${planned.path}${name}`, body }));
        });
    return { files, refusals };
}
