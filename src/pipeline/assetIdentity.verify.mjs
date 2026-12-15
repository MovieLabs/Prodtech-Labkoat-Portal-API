/**
 * Identity for an ingested file: the Asset and AssetStructure minted from its content hash, linked,
 * and given where the bytes landed (ADR-0006, types 1 and 2).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { omcTemplate } from 'omc-util';

import mintAssetPair from './assetIdentity.js';

const MD5 = '9e107d9d372bb6826bd81d3542a419d6';
const OTHER = 'e4d909c290d0fb1ca068ffaddf22cbd0';
const identifierScope = 'movielabs.com/omc/europa';
const schemaVersion = omcTemplate.versions().at(-1);
const mint = ((given = {}) => mintAssetPair({
    asset: { name: 'Scene 12 Script' },
    assetStructure: { assetStructureProperties: { fileDetails: { fileName: 'Scene_12_Script.pdf' } } },
    md5: MD5,
    identifierScope,
    schemaVersion,
    storageUrl: `s3://bucket/${MD5}`,
    contentType: 'application/pdf',
    ...given,
}));
const ids = ((pair) => pair.map((one) => one.identifier));
const fileDetails = (async (given) => (await mint(given))[1].assetStructureProperties.fileDetails);

const CASES = [
    ['the Asset and its AssetStructure are identified from the hash, each with its own prefix', async () => ids(await mint()), [
        [{ identifierScope, identifierValue: `ast-${MD5}` }],
        [{ identifierScope, identifierValue: `asts-${MD5}` }],
    ]],
    // Where omc-util files the edge is its own; what matters is the one reference it holds.
    ['the Asset gains one reference, to its AssetStructure', async () => {
        const {
            name: _name, identifier: _identifier, schemaVersion: _version, entityType: _type, ...gained
        } = (await mint())[0];
        return Object.values(gained).flat().map((reference) => reference.identifier);
    }, [[{ identifierScope, identifierValue: `asts-${MD5}` }]]],
    ['the same bytes under another name keep their identity', async () => ids(await mint({ assetStructure: { assetStructureProperties: { fileDetails: { fileName: 'copy.pdf' } } } })), ids(await mint())],
    ['different bytes are a different identity', async () => ids(await mint({ md5: OTHER }))[0], [{ identifierScope, identifierValue: `ast-${OTHER}` }]],
    ['the stored copy is the AssetStructure\'s path, its type the media type', async () => fileDetails(), {
        fileName: 'Scene_12_Script.pdf', filePath: `s3://bucket/${MD5}`, mediaType: 'application/pdf',
    }],
    ['a media type the client gave is kept', async () => (await fileDetails({
        assetStructure: { assetStructureProperties: { fileDetails: { mediaType: 'text/plain' } } },
    })).mediaType, 'text/plain'],
    ['a type stored only as bytes is no media type', async () => 'mediaType' in (await fileDetails({ contentType: 'application/octet-stream' })), false],
];
for (const [name, got, wanted] of CASES) test(name, async () => assert.deepStrictEqual(await got(), await wanted));

test('a project record with no schema version or scope is refused, naming both', () => assert.rejects(
    mint({ schemaVersion: undefined, identifierScope: undefined }),
    /the project record has no schemaVersion and no primaryScope/,
));
