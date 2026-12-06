// Test-only local inference service. Never imported by the application.
const assert = require('node:assert/strict');
const http = require('node:http');
const sharp = require('sharp');
const { loadTs } = require('../scripts/test-studio.cjs');
const fs = require('node:fs');
const z = require('zod');

(async () => {
  const image = await sharp({ create: { width: 64, height: 64, channels: 3, background: 'white' } }).png().toBuffer();
  let scenario = 'match', calls = 0, referenceImage = image, frameImage = image;
  const server = http.createServer((request, response) => {
    const chunks = []; request.on('data', chunk => chunks.push(chunk)); request.on('end', () => {
      calls++;
      const body = Buffer.concat(chunks).toString('latin1');
      assert.equal(request.headers.authorization, 'Bearer test-token');
      const metadata = JSON.parse(body.match(/Content-Type: application\/json\r\n\r\n([^\r\n]+)/)[1]);
      assert.equal(metadata.contractVersion, 'identity-inference-v1');
      assert.equal(metadata.candidates[0].frameTimeMs, 500);
      assert(!JSON.stringify(metadata).includes('storage.test'));
      assert(body.includes('name="reference_0"')); assert(body.includes('name="frame_0"'));
      if (scenario === 'auth') { response.writeHead(401).end(); return; }
      if (scenario === 'redirect') { response.writeHead(302, { Location: 'http://127.0.0.1/private' }).end(); return; }
      if (scenario === 'timeout') { setTimeout(() => response.end(), 1300).unref(); return; }
      if (scenario === 'invalid') { response.writeHead(200, { 'Content-Type': 'application/json' }).end('{}'); return; }
      if (scenario === 'content_type') { response.writeHead(200, { 'Content-Type': 'text/html' }).end('{}'); return; }
      if (scenario === 'oversize') { response.writeHead(200, { 'Content-Type': 'application/json' }).end(' '.repeat(65537)); return; }
      const output = { contractVersion: scenario === 'contract' ? 'future-contract' : 'identity-inference-v1', requestId: metadata.requestId, executionStatus: scenario === 'unavailable' || scenario === 'not_applicable' ? scenario : 'completed', modelVersion: scenario === 'version' ? 'wrong' : 'partner-v1', preprocessingVersion: scenario === 'preprocessing' ? 'wrong' : 'prep-v1', durationMs: 12,
        score: scenario === 'unavailable' || scenario === 'not_applicable' ? null : { raw: scenario === 'out_of_range' ? 1.5 : scenario === 'mismatch' ? 0.4 : 0.8, semantics: scenario === 'incompatible' ? 'cosine_similarity' : 'normalized_similarity_higher_is_better', range: scenario === 'incompatible' ? [-1, 1] : [0, 1], direction: 'higher_is_better', calibrated: false },
        frames: [{ assetId: metadata.candidates[0].assetId, usable: true, subjectCount: scenario === 'multiple' ? 2 : scenario === 'no_subject' ? 0 : 1, targetAssociated: false }] };
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(output));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const api = loadTs('lib/studio/identity-model.ts', {
    './store': { referenceData: async (workspace, id) => { assert.equal(workspace, 'workspace'); assert.equal(id, 'reference'); return { data: referenceImage.toString('base64'), mimeType: 'image/png' }; } },
    './ltx': { imagePayload: async () => frameImage.toString('base64') },
  });
  const contract = loadTs('lib/film/identity-inference-contract.ts');
  for (const [name, schema] of [['request', contract.identityInferenceRequestSchema], ['response', contract.identityInferenceResponseSchema]]) assert.deepEqual(JSON.parse(fs.readFileSync(`docs/research/identity-inference-${name}-v1.schema.json`, 'utf8')), z.toJSONSchema(schema, { target: 'draft-2020-12' }));
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://storage.test';
  const settings = { NODE_ENV: 'test', STUDIO_IDENTITY_MODEL_ENABLED: 'true', STUDIO_IDENTITY_ALLOW_LOCAL: 'true', STUDIO_IDENTITY_MODEL_URL: `http://127.0.0.1:${server.address().port}/infer`, STUDIO_IDENTITY_MODEL_TOKEN: 'test-token', STUDIO_IDENTITY_MODEL_VERSION: 'partner-v1', STUDIO_IDENTITY_PREPROCESSING_VERSION: 'prep-v1', STUDIO_IDENTITY_CONTRACT_VERSION: 'identity-inference-v1', STUDIO_IDENTITY_TIMEOUT_MS: '1000' };
  try {
    assert.equal(api.identityModelConfiguration({ ...settings, NODE_ENV: 'production' }).config, undefined);
    assert.equal(api.identityModelConfiguration({ ...settings, STUDIO_IDENTITY_MODEL_ENABLED: 'false' }).config, undefined);
    assert.equal(api.publicInferenceAddress('10.0.0.2'), false); assert.equal(api.publicInferenceAddress('169.254.169.254'), false); assert.equal(api.publicInferenceAddress('::1'), false); assert.equal(api.publicInferenceAddress('::ffff:127.0.0.1'), false); assert.equal(api.publicInferenceAddress('8.8.8.8'), true);
    const config = api.identityModelConfiguration(settings).config; assert(config);
    const id = '00000000-0000-4000-8000-000000000001';
    const evidence = [{ id: `${id}-0`, timeMs: 500, url: `https://storage.test/storage/v1/object/public/generated-images/studio/workspace/evaluation/${id}/0.jpg` }];
    const take = { id: 'take', shotId: 'shot', identityRevisions: [{ characterId: 'character', key: 'revision' }], expectedIdentities: [{ characterId: 'character', key: 'revision', referenceIds: ['reference'] }] };
    async function run(mode) { scenario = mode; const adapter = api.createIdentityModelAdapter('workspace', config); const requests = await adapter.prepare(take, evidence, id); assert.equal(requests.length, 1); return { result: await adapter.evaluator.evaluate(requests[0]), raw: adapter.rawResults.get(requests[0].evaluationId) }; }
    assert.equal((await run('match')).result.status, 'match');
    assert.equal((await run('mismatch')).result.status, 'mismatch');
    const incompatible = await run('incompatible'); assert.equal(incompatible.result.status, 'uncertain'); assert.equal(incompatible.raw.score.semantics, 'cosine_similarity');
    assert.equal((await run('multiple')).result.status, 'uncertain'); assert.equal((await run('no_subject')).result.status, 'uncertain');
    assert.equal((await run('unavailable')).result.status, 'unavailable');
    assert.equal((await run('not_applicable')).result.status, 'not_applicable');
    for (const [mode, code] of [['invalid','INVALID_RESPONSE'],['content_type','INVALID_RESPONSE'],['oversize','INVALID_RESPONSE'],['out_of_range','INVALID_RESPONSE'],['contract','UNSUPPORTED_CONTRACT'],['version','MODEL_VERSION_MISMATCH'],['preprocessing','PREPROCESSING_VERSION_MISMATCH'],['auth','AUTH_FAILED'],['redirect','REDIRECT_REJECTED'],['timeout','TIMEOUT']]) await assert.rejects(() => run(mode), error => error.code === code && !error.message.includes('test-token'));
    const adapter = api.createIdentityModelAdapter('workspace', config);
    const before = calls;
    const privateConfig = api.identityModelConfiguration({ ...settings, NODE_ENV: 'production', STUDIO_IDENTITY_MODEL_URL: 'https://127.0.0.1/internal' }).config;
    const privateAdapter = api.createIdentityModelAdapter('workspace', privateConfig);
    const [privateRequest] = await privateAdapter.prepare(take, evidence, id);
    await assert.rejects(() => privateAdapter.evaluator.evaluate(privateRequest), error => error.code === 'ENDPOINT_REJECTED');
    await assert.rejects(() => adapter.prepare(take, [{ ...evidence[0], url: 'https://storage.test/storage/v1/object/public/generated-images/studio/other/evaluation/0.jpg' }], id));
    referenceImage = Buffer.from('not a png'); assert.equal((await adapter.prepare(take, evidence, id)).length, 0); referenceImage = image;
    frameImage = Buffer.from('not a jpeg'); await assert.rejects(() => adapter.prepare(take, evidence, id), error => error.code === 'INVALID_IMAGE');
    assert.equal(calls, before);
    console.log('PASS: secure local model transport, image and ownership validation, versions, score semantics, ambiguity and failures.');
  } finally { await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error); process.exitCode = 1; });
