/**
 * Check, read-only, that every view id the code or the live data names exists in the live vocabulary:
 * `KNOWN_VIEWS`, the edge settings' view, and each model Version's `vocabularyView`.
 *
 * `npm run check:live`. Exits 1, listing each missing id, when any is missing.
 */

import { withDatabases } from '../../src/database.js';
import { MODEL_RECORDS } from '../../src/model/store/collections.js';
import { EDGE_SETTINGS } from '../../src/vocabulary/edges/collections.js';
import { VOCAB_VIEWS } from '../../src/vocabulary/store/collections.js';
import { KNOWN_VIEWS } from '../../src/vocabulary/views.js';

const missing = await withDatabases(async ({ vocabulary, model, app }) => {
    const views = new Set((await vocabulary.collection(VOCAB_VIEWS).find({}, { projection: { _id: 1 } }).toArray())
        .map((view) => view._id));
    const named = [
        ...Object.entries(KNOWN_VIEWS).map(([key, id]) => [`KNOWN_VIEWS.${key}`, id]),
        ...(await app.collection(EDGE_SETTINGS).find({ viewId: { $exists: true } }).toArray())
            .map((settings) => [`edge settings ${settings._id}`, settings.viewId]),
        ...(await model.collection(MODEL_RECORDS).find({ 'kind': 'version', 'body.vocabularyView': { $exists: true } }).toArray())
            .map((record) => [`Version ${record.version}`, record.body.vocabularyView]),
    ];
    console.log(`${named.length} view ids named, ${views.size} views in the vocabulary`);
    return named.filter(([, id]) => !views.has(id));
});

missing.forEach(([where, id]) => console.error(`  missing: ${id} (${where})`));
process.exitCode = missing.length ? 1 : 0;
console.log(missing.length ? `${missing.length} missing` : 'every named view exists');
