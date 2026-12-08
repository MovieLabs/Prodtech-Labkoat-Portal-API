/**
 * Identity for ingested asset files.
 *
 * Identifiers are derived from the file's content, and only this service sees the bytes, so this
 * service mints them. The client sends the OMC unidentified and unlinked.
 *
 * Every OMC fact used here is asked of omc-util — the prefixes, the reference shape, where the
 * edge is stored and whether it has an inverse. Nothing about the schema is restated.
 *
 * @namespace namespace:LabkoatApi.assetIdentity
 */

/**
 * Mint and link the `Asset` / `AssetStructure` pair for one uploaded file.
 *
 * The MD5 is used **verbatim as the identifier body**, with the entity type's own prefix:
 *
 * ```
 * Asset            ast-9e107d9d372bb6826bd81d3542a419d6
 * AssetStructure   asts-9e107d9d372bb6826bd81d3542a419d6
 * ```
 *
 * `idMint` with `hash: false`, so the MD5 is not hashed again and stays readable straight off the
 * identifier. The prefixes are what keep the pair distinct, so nothing trips the import pipeline's
 * rule that no two entities share an identifier.
 *
 * Re-uploading the same bytes reproduces the same identifiers. That is the point: the Portal's
 * staging lookup then finds the entities already in fMam and the import is an update rather than a
 * second copy. There is deliberately no de-duplication logic; identity already carries it.
 *
 * @param {Object} params
 * @param {object} params.asset - The client's unidentified Asset
 * @param {object} params.assetStructure - The client's unidentified AssetStructure
 * @param {string} params.md5 - The uploaded file's content hash
 * @param {string} params.identifierScope - The project's scope
 * @param {string} params.schemaVersion - The project's OMC schema version
 * @param {string} params.storageUrl - Where the bytes landed, recorded on the AssetStructure
 * @param {string} [params.contentType] - The stored type, recorded as the AssetStructure's
 *   `mediaType` when the client supplied none
 * @returns {Promise<Array<object>>} The identified, linked pair
 */
export default async function mintAssetPair({
    asset, assetStructure, md5, identifierScope, schemaVersion, storageUrl, contentType,
}) {
    // Both come from the project's record; name the missing field rather than fail inside omc-util.
    const missing = [
        !schemaVersion && 'schemaVersion',
        !identifierScope && 'primaryScope',
    ].filter(Boolean);
    if (missing.length) {
        throw new Error(`cannot mint asset identifiers: the project record has no ${missing.join(' and no ')}`);
    }

    // Loaded on first use: omc-util compiles the OMC JSON Schemas on import, which the gateway's boot
    // should not pay for.
    const { omcEdges, omcIdentifier } = await import('omc-util');

    const identify = (entity, entityType) => ({
        ...entity,
        schemaVersion,
        entityType,
        identifier: [omcIdentifier.idMint({
            identifierScope, value: md5, hash: false, entityType, schemaVersion,
        })],
    });

    const identifiedAsset = identify(asset ?? {}, 'Asset');
    let identifiedStructure = identify(assetStructure ?? {}, 'AssetStructure');

    // The storage location is this service's fact. The media type is the client's when it gave one,
    // and otherwise the type the file was stored under.
    if (storageUrl) {
        const fileDetails = identifiedStructure.assetStructureProperties?.fileDetails;
        const mediaType = fileDetails?.mediaType
            || (contentType && contentType !== 'application/octet-stream' ? contentType : undefined);
        identifiedStructure = {
            ...identifiedStructure,
            assetStructureProperties: {
                ...identifiedStructure.assetStructureProperties,
                fileDetails: {
                    ...fileDetails,
                    filePath: storageUrl,
                    ...(mediaType ? { mediaType } : {}),
                },
            },
        };
    }

    // The pair cannot be linked until both identities exist, because an edge references an
    // identifier. omcEdges decides the path, the storage shape and whether an inverse is written.
    const linked = omcEdges.edgeCreate({
        fromEntity: identifiedAsset,
        toEntity: identifiedStructure,
        inverse: false,
    });

    return linked
        ? [linked.fromEntity, linked.toEntity]
        : [identifiedAsset, identifiedStructure];
}
