// Regenerate the portable partner schemas from the production Zod contract.
const fs = require('node:fs');
const path = require('node:path');
const z = require('zod');
const { loadTs } = require('./test-studio.cjs');
const contract = loadTs('lib/film/identity-inference-contract.ts');
for (const [name, schema] of [['request', contract.identityInferenceRequestSchema], ['response', contract.identityInferenceResponseSchema]]) {
  fs.writeFileSync(path.join('docs', 'research', `identity-inference-${name}-v1.schema.json`), `${JSON.stringify(z.toJSONSchema(schema, { target: 'draft-2020-12' }), null, 2)}\n`);
}
