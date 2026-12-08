import '../../types.js'; // Type definitions, resolved globally by JSDoc

import { ASSET_FUNCTION_TYPE } from './documentTypes.js';

/** The `customData.domain` under which Script-E's own columns are carried. */
const DOMAIN = 'Script-E';

/**
 * Columns withheld from the customData catch-all. `distance` is a verbatim copy of
 * `lensHeight` in the Script-E export and carries no information — see
 * `docs/scriptE-source-analysis.md`. `productionName` is context repeated on every row.
 */
const NO_INFORMATION = ['distance', 'productionName'];

/**
 * How Script-E's interim tables become OMC entities.
 *
 * This is data, not code. The generic builder in `pipelines/omc/build.js` applies it; nothing
 * here knows how to construct an entity, and nothing in the builder knows about Script-E.
 *
 * The two grains reflect what Script-E actually records. A **Slate** is what is held at the
 * head of a take, so there is one per row of `takes`. A **ProductionScene** is a scene from
 * the breakdown, covered by however many takes, so it groups those rows.
 *
 * @memberof namespace:DataPipeline
 * @type {Array<DataPipeline.EntityMapping>}
 */
export const omcMappings = [
    {
        id: 'productionScene',
        entityType: 'ProductionScene',
        table: 'takes',
        grain: 'group',
        key: 'productionScene',
        // A wild track is slated and recorded but belongs to no breakdown scene, so those
        // rows yield a Slate and no ProductionScene.
        skipWhenKeyEmpty: true,
        properties: {
            'label': 'productionScene',
            'productionSceneName.fullName': 'productionScene',
            'sceneDescriptor': 'productionScene',
            // shotDescription is take-level in Script-E and does vary within a slate, so it
            // is promoted to the scene only when every take agrees.
            'description': { from: 'shotDescription', when: 'unanimous' },
        },
        customData: {
            domain: DOMAIN,
            rest: true,
            // `slate` repeats the key; `slateFullName` and `take` identify a take, not the scene.
            exclude: [...NO_INFORMATION, 'slate', 'slateFullName', 'take'],
        },
        edges: [
            { to: 'slate', via: 'slateFullName', inverse: true },
        ],
    },
    {
        // One Realization per production scene and narrative scene it covers (R13/15 makes two):
        // NarrativeScene -> Realization -> ProductionScene, each inverse written too.
        id: 'realization',
        entityType: 'Realization',
        table: 'productionSceneNarrativeScenes',
        grain: 'group',
        key: 'pairKey',
        edges: [
            { to: 'narrativeScene', via: 'narrativeScene', inverse: true },
            // Named, since RealizedBy also reaches a ProductionScene.
            { to: 'productionScene', via: 'productionScene', inverse: true, edgeKey: 'edges.usedIn.ProductionScene' },
        ],
    },
    {
        id: 'slate',
        entityType: 'Slate',
        table: 'takes',
        grain: 'row',
        key: 'slateFullName',
        properties: {
            'label': 'slateFullName',
            'slateName.fullName': 'slateFullName',
            'description': 'shotDescription',
            'cameraLabel': 'camera',
            'cameraUnit': 'unit',
            'cameraRoll': 'cameraRoll',
            'soundRoll': 'soundRoll',
            'shootDate': 'shootDate',
            'shootDay': { from: 'shootDay', as: 'number' },
            'recordingFPS': { from: 'recordingFPS', as: 'number' },
        },
        notes: {
            annotation: [
                { title: 'Comment', from: 'comment' },
                { title: 'Technical Comment', from: 'technicalComment' },
                { title: 'VFX Notes', from: 'vfxNotes' },
            ],
        },
        // Everything else Script-E records for the take; for a wild track, the only record of its
        // narrative scene.
        customData: {
            domain: DOMAIN,
            rest: true,
            exclude: [...NO_INFORMATION, 'slate', 'productionScene'],
        },
        // The inverse of ProductionScene's has.Slate is written from that side, so this
        // edge is declared there rather than here.
    },
    {
        id: 'narrativeScene',
        entityType: 'NarrativeScene',
        table: 'narrativeScenes',
        // Narrative scenes recur across filming days; grouping on the scene number makes one entity each.
        grain: 'group',
        key: 'narrativeScene',
        properties: {
            'label': 'heading',
            'sceneNumber': 'narrativeScene',
            // The scene as the script names it: `INT. JULIA'S APARTMENT - NIGHT`.
            'narrativeSceneName.fullName': 'heading',
        },
        notes: {
            // Script-E's `scene_slug` is the one-line synopsis of the scene's action, which
            // is what OMC's `slugline` holds, as its `full` piece.
            slugline: [{ piece: 'full', from: 'slug' }],
            annotation: [{ title: 'Script Supervisor Questions', from: 'questions' }],
        },
        customData: {
            domain: DOMAIN,
            rest: true,
            // `heading` is the name; `shootDay` is which day's export the row came from,
            // not a fact about the scene — `shootDayStarted` and `shootDayCredited` are.
            exclude: [...NO_INFORMATION, 'heading', 'shootDay', 'scriptRevision'],
        },
        edges: [
            // Characters are built by another pass; the reference is seeded as that entity will be, so it
            // resolves once that pass runs.
            {
                toType: 'Character',
                from: { table: 'narrativeSceneCharacters', on: 'narrativeScene' },
                via: 'characterName',
            },
        ],
    },

    // The delivered files: three mappings read the `assets` table keyed on file name, and each
    // entityType's identifier prefix keeps the three entities apart.
    {
        id: 'asset',
        entityType: 'Asset',
        table: 'assets',
        grain: 'row',
        key: 'fileName',
        properties: {
            'label': 'description',
            'assetName.fullName': 'description',
            'description': 'description',
            'assetFunction.assetFunctionType': { const: ASSET_FUNCTION_TYPE },
        },
        customData: {
            domain: DOMAIN,
            rest: true,
            // Carried by the AssetStructure and Provenance instead.
            exclude: [...NO_INFORMATION, 'fileName', 'filePath', 'fileExtension', 'mediaType',
                'fileSize', 'assetStructureType', 'assetFunctionType', 'printDate'],
        },
        edges: [
            { to: 'assetStructure', via: 'fileName' },
            { to: 'provenance', via: 'fileName' },
        ],
    },
    {
        id: 'assetStructure',
        entityType: 'AssetStructure',
        table: 'assets',
        grain: 'row',
        key: 'fileName',
        properties: {
            'label': 'fileName',
            'assetStructureName.fullName': 'fileName',
            // Required and controlled: `digital.document` for the printed reports,
            // `digital.data` for the machine-readable exports.
            'assetStructureType': 'assetStructureType',
            'assetStructureProperties.fileDetails.fileName': 'fileName',
            'assetStructureProperties.fileDetails.filePath': 'filePath',
            'assetStructureProperties.fileDetails.fileExtension': 'fileExtension',
            'assetStructureProperties.fileDetails.mediaType': 'mediaType',
        },
    },
    {
        id: 'provenance',
        entityType: 'Provenance',
        table: 'assets',
        grain: 'row',
        key: 'fileName',
        properties: {
            // The print date from the report header, which tells reports apart; promoted to midnight UTC, as
            // Script-E prints no time.
            createdOn: { from: 'printDate', as: 'datetime' },
            reason: { const: 'Generated by Script-E as a production day deliverable' },
        },
        // `CreatedBy` → Participant is left for a later pass: the script supervisor's name
        // appears only in the PDF footers, which this pass does not read.
    },
];
