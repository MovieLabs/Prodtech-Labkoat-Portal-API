/**
 * Read-only: the vocabulary the meta-model seed works from, written as files. Every term (id,
 * labels, definition, status, tags), every view, every edge record and predicate, every facet, and
 * each view resolved as the server publishes it, every status included.
 *
 *     node tools/model/dump-vocab.mjs [folder]
 *
 * Writes `vocab-terms.json`, `vocab-views.json`, `vocab-edges.json`, `vocab-view-trees.json` and
 * `vocab-facets.json` into the folder, `.scratchpad/` by default, which `seed-parity.mjs` and
 * `seed-report.mjs` read. Run from the Labkoat-API root.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { awsSecrets } from 'mlHelpers';

import config from '../../src/config.js';
import { closeDatabase, connectDatabase } from '../../src/database.js';
import { EDGES, EDGE_PREDICATES, edgeCollection } from '../../src/vocabulary/edges/collections.js';
import { toViewJson } from '../../src/vocabulary/generators/json.js';
import { resolveView } from '../../src/vocabulary/resolve.js';
import {
    VOCAB_VIEWS, vocabCollection,
} from '../../src/vocabulary/store/collections.js';
import { allTerms, listFacets } from '../../src/vocabulary/store/read.js';

const folder = process.argv[2] ?? '.scratchpad';
mkdirSync(folder, { recursive: true });
const write = ((name, value) => writeFileSync(join(folder, name), JSON.stringify(value, null, 1)));

const secrets = await awsSecrets({ region: config.AWS_REGION, arn: config.SECRET_ARN });
await connectDatabase({ username: secrets.FMAM.FMAM_MONGO_USER, password: secrets.FMAM.FMAM_MONGO_PASSWORD, mongoUrl: config.VOCAB_MONGO_URL });
try {
    const [terms, views, edges, predicates, facets] = await Promise.all([
        allTerms(),
        vocabCollection(VOCAB_VIEWS).find({}).toArray(),
        edgeCollection(EDGES).find({}).toArray(),
        edgeCollection(EDGE_PREDICATES).find({}).toArray(),
        listFacets(),
    ]);
    write('vocab-terms.json', terms);
    write('vocab-views.json', views);
    write('vocab-edges.json', { edges, predicates });
    write('vocab-facets.json', facets);
    console.log(`${terms.length} terms, ${views.length} views, ${edges.length} edges, ${predicates.length} predicates`);

    const statusFacet = facets.find((facet) => facet.appliesTo === 'status');
    const statuses = (statusFacet?.values ?? []).map((value) => value[statusFacet.key]);
    const resolved = {};
    for (const view of views) {
        resolved[view._id] = toViewJson(await resolveView({ viewId: view._id, status: statuses }), facets);
    }
    write('vocab-view-trees.json', resolved);
    console.log(`resolved ${Object.keys(resolved).length} views`);
} finally {
    await closeDatabase();
}
