// Real application evaluation + production adapter against an isolated, test-only local service.
const assert = require('node:assert/strict');
const http = require('node:http');
const sharp = require('sharp');
const { loadTs } = require('../scripts/test-studio.cjs');
class StudioError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }
(async () => {
  const image = await sharp({ create: { width: 64, height: 64, channels: 3, background: 'white' } }).png().toBuffer();
  let calls = 0, extractionCount = 0, imageReads = 0, referenceReads = 0, mode = 'match', clothingFail = false, current = true;
  const server = http.createServer((req, res) => { const chunks = []; req.on('data', c => chunks.push(c)); req.on('end', () => {
    calls++; const body = Buffer.concat(chunks).toString('latin1'); const m = JSON.parse(body.match(/Content-Type: application\/json\r\n\r\n([^\r\n]+)/)[1]);
    if (mode === 'offline') { res.writeHead(503).end(); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ contractVersion: 'identity-inference-v1', requestId: m.requestId, modelVersion: m.expectedModelVersion, preprocessingVersion: m.preprocessingVersion, executionStatus: 'completed', score: { raw: mode === 'review' ? 0.65 : 0.8, semantics: mode === 'cosine' ? 'cosine_similarity' : 'normalized_similarity_higher_is_better', range: mode === 'cosine' ? [-1, 1] : [0, 1], direction: 'higher_is_better', calibrated: false }, frames: [{ assetId: m.candidates[0].assetId, usable: true, subjectCount: 1, targetAssociated: false }] }));
  }); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const env = { STUDIO_FACE_ACCEPTANCE_THRESHOLD: '', NODE_ENV: 'test', STUDIO_IDENTITY_MODEL_ENABLED: 'true', STUDIO_IDENTITY_ALLOW_LOCAL: 'true', STUDIO_IDENTITY_MODEL_URL: `http://127.0.0.1:${server.address().port}/infer`, STUDIO_IDENTITY_MODEL_TOKEN: 'test-only', STUDIO_IDENTITY_MODEL_VERSION: 'model-v1', STUDIO_IDENTITY_PREPROCESSING_VERSION: 'prep-v1', STUDIO_IDENTITY_CONTRACT_VERSION: 'identity-inference-v1', NEXT_PUBLIC_SUPABASE_URL: 'https://storage.test', STUDIO_WARDROBE_EVALUATOR: 'vision' };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]])); Object.assign(process.env, env);
  let state = { revision: 0, scenes: [{ id: 'scene', plannedShots: [{ id: 'shot' }], takes: [{ id: 'legacy' }] }], timeline: ['legacy'], shotVideoTakes: [{ id: 'take', sceneId: 'scene', shotId: 'shot', status: 'complete', assetId: 'video', assetUrl: 'unused', fingerprint: 'fingerprint', identityRevisions: [{ characterId: 'c', key: 'identity-revision' }], expectedIdentities: [{ characterId: 'c', key: 'identity-revision', name: 'Ada', appearance: 'Dark hair', referenceIds: ['ref'] }], wardrobe: { c: 'Blue coat' } }] };
  const store = { StudioError, loadStudio: async (user, workspace) => { if (user !== 'owner' || workspace !== 'workspace') throw new StudioError('Not found', 404); return { project: { id: workspace }, state: structuredClone(state) }; }, saveStudio: async (loaded, next) => { if (loaded.state.revision !== state.revision) throw new StudioError('Conflict', 409); state = { ...structuredClone(next), revision: state.revision + 1 }; return state; }, referenceData: async (workspace, id) => { referenceReads++; assert.equal(workspace, 'workspace'); assert.equal(id, 'ref'); return { data: image.toString('base64'), mimeType: 'image/png' }; } };
  const api = loadTs('lib/studio/shot-evaluation.ts', { './store': store, './shot-video-state': { shotVideoCurrent: () => current }, './evaluation-frames': { extractEvaluationFrames: async (_workspace, _take, evaluationId) => { extractionCount++; return [{ id: `${evaluationId}-0`, timeMs: 500, url: `https://storage.test/storage/v1/object/public/generated-images/studio/workspace/evaluation/${evaluationId}/0.jpg` }]; } }, './ltx': { imagePayload: async () => { imageReads++; return image.toString('base64'); } }, './ai': { askModel: async () => { if (clothingFail) throw new Error('provider secret must not leak'); return { checks: [{ characterId: 'c', verdict: 'match', reason: 'Blue coat visible.' }] }; } } });
  const { correctionSuggestions } = loadTs('lib/film/quality-report.ts');
  try {
    await assert.rejects(() => api.executeShotEvaluation('intruder', 'workspace', 'take', 0), /Not found/);
    const first = await api.executeShotEvaluation('owner', 'workspace', 'take', 0);
    assert.equal(first.evaluation.results[0].face.status, 'match'); assert.equal(first.evaluation.results[0].clothing.status, 'match'); assert.equal(first.evaluation.results[0].face.rawInference.modelVersion, 'model-v1');
    assert.equal(imageReads, 1); assert.equal(referenceReads, 1);
    const cached = await api.executeShotEvaluation('owner', 'workspace', 'take', state.revision); assert.equal(cached.evaluation.id, first.evaluation.id); assert.equal(calls, 1); assert.equal(extractionCount, 1);
    current = false; await assert.rejects(() => api.executeShotEvaluation('owner', 'workspace', 'take', state.revision), error => error.status === 409); current = true; assert.equal(calls, 1);
    state.shotVideoTakes[0].expectedIdentities[0].key = 'identity-revision-2'; state.shotVideoTakes[0].identityRevisions[0].key = 'identity-revision-2';
    const changedReference = await api.executeShotEvaluation('owner', 'workspace', 'take', state.revision); assert.notEqual(changedReference.evaluation.id, first.evaluation.id); assert.equal(calls, 2); assert.equal(extractionCount, 2);
    process.env.STUDIO_IDENTITY_MODEL_VERSION = 'model-v2'; mode = 'cosine';
    const incompatible = await api.executeShotEvaluation('owner', 'workspace', 'take', state.revision); assert.equal(incompatible.evaluation.results[0].face.status, 'uncertain'); assert.equal(incompatible.evaluation.results[0].face.score, undefined); assert.equal(incompatible.evaluation.results[0].face.rawInference.score.semantics, 'cosine_similarity'); assert.equal(incompatible.evaluation.results[0].clothing.status, 'match'); assert.deepEqual(correctionSuggestions(incompatible.evaluation, state.shotVideoTakes[0]), []);
    process.env.STUDIO_IDENTITY_PREPROCESSING_VERSION = 'prep-v2'; mode = 'review';
    const review = await api.executeShotEvaluation('owner', 'workspace', 'take', state.revision); assert.equal(review.evaluation.results[0].face.status, 'uncertain'); assert.deepEqual(correctionSuggestions(review.evaluation, state.shotVideoTakes[0]), []);
    process.env.STUDIO_IDENTITY_MODEL_VERSION = 'model-v3'; mode = 'offline';
    const unavailable = await api.executeShotEvaluation('owner', 'workspace', 'take', state.revision); assert.equal(unavailable.evaluation.status, 'complete'); assert.equal(unavailable.evaluation.results[0].face.status, 'unavailable'); assert.equal(unavailable.evaluation.results[0].clothing.status, 'match');
    const beforeRetry = calls; mode = 'match'; const retried = await api.executeShotEvaluation('owner', 'workspace', 'take', state.revision); assert.equal(calls, beforeRetry + 1); assert.equal(retried.evaluation.results[0].face.status, 'match'); assert.notEqual(retried.evaluation.id, unavailable.evaluation.id);
    process.env.STUDIO_IDENTITY_MODEL_VERSION = 'model-v4'; mode = 'match'; clothingFail = true;
    const clothingUnavailable = await api.executeShotEvaluation('owner', 'workspace', 'take', state.revision); assert.equal(clothingUnavailable.evaluation.results[0].face.status, 'match'); assert.equal(clothingUnavailable.evaluation.results[0].clothing.status, 'unavailable'); assert(!JSON.stringify(clothingUnavailable).includes('provider secret'));
    assert.deepEqual(state.timeline, ['legacy']); assert.equal(state.scenes[0].takes[0].id, 'legacy'); assert.equal(state.shotEvaluations.length, 7);
    process.env.STUDIO_FACE_ACCEPTANCE_THRESHOLD='0.65'; mode='review'; clothingFail=false;
    const adjusted=await api.executeShotEvaluation('owner','workspace','take',state.revision);
    assert.equal(adjusted.evaluation.results[0].face.status,'match');
    assert.equal(adjusted.evaluation.policy.faceAcceptance,0.65);
    assert.equal(first.evaluation.policy.faceAcceptance,0.7,'historical policy stays unchanged');
    assert.notEqual(adjusted.evaluation.cacheKey,review.evaluation.cacheKey);
    const afterAdjusted=calls;
    assert.equal((await api.executeShotEvaluation('owner','workspace','take',state.revision)).evaluation.id,adjusted.evaluation.id);
    assert.equal(calls,afterAdjusted,'same-policy cache prevents another inference');
    process.env.STUDIO_FACE_ACCEPTANCE_THRESHOLD='65%';
    await assert.rejects(()=>api.executeShotEvaluation('owner','workspace','take',state.revision),/decimal/);
    assert.equal(calls,afterAdjusted,'invalid policy never contacts evaluator');
    console.log('PASS: configured adapter, versioned 0.65 policy, historical policy snapshot, cache, independent clothing, invalid-config refusal and provenance.');
  } finally { for (const [key, value] of Object.entries(previous)) value === undefined ? delete process.env[key] : process.env[key] = value; await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error); process.exitCode = 1; });
