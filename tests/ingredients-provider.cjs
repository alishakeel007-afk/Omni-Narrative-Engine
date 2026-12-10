const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { loadTs } = require('../scripts/test-studio.cjs');

class StudioError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

const hash = 'a'.repeat(64);
const sent = [];
const inputs = {
  STUDIO_LTX_INGREDIENTS_URL: 'https://ingredients.example',
  STUDIO_LTX_INGREDIENTS_HQ_URL: 'https://ingredients-hq.example',
  STUDIO_LTX_INGREDIENTS_TOKEN: 'test',
};
const stages = [{
  index: 1,
  resolution_divisor: 1,
  width: 1280,
  height: 704,
  apply_ic_lora: true,
  steps: 8,
  sigmas: [1, .99375, .9875, .98125, .975, .909375, .725, .421875, 0],
  transformer_tiling: false,
}];
const generationConfig = {
  profile: 'native-1280x704',
  pipeline_version: 'ltx-2.5-distilled-ingredients-native-single-stage-v1',
  upstream_revision: 'be6d6d0a69d11a0a399c462ed92606692e5f8697',
  base_model: 'Lightricks/LTX-2.5',
  base_revision: '49b093a39c19169a8a81721dcc541e07e945232f',
  transformer: 'distilled',
  adapter_model: 'Lightricks/LTX-2.5-22b-IC-LoRA-Ingredients',
  adapter_revision: 'e7ab724d46630b9f8b974c7ed807826ab040f4e6',
  adapter_sha256: hash,
  adapter_strength: 1,
  conditioning_attention_strength: 1,
  output_width: 1280,
  output_height: 704,
  reference_input_width: 768,
  reference_input_height: 448,
  reference_conditioning_width: 1280,
  reference_conditioning_height: 704,
  reference_downscale_factor: 1,
  reference_resize_mode: 'bilinear-center-crop',
  frames: 121,
  fps: 24,
  native_audio: true,
  vae_decode_tiling: 'upstream-auto',
  stages,
};

const provider = loadTs('lib/studio/ingredients-provider.ts', {
  './store': { StudioError },
  '@/lib/env': { getEnvValue: keys => keys.map(key => inputs[key]).find(Boolean) || '' },
  fetch: async (url, options) => {
    if (url.endsWith('/health') && url.startsWith('https://ingredients-hq.example')) {
      return Response.json({
        status: 'ready',
        models_cached: true,
        native_audio: true,
        generation_workflow: 'ingredients-reference',
        contract_version: 'ingredients-reference-v2',
        generation_profile: 'native-1280x704',
        generation_config: generationConfig,
        adapter_model: generationConfig.adapter_model,
        adapter_revision: generationConfig.adapter_revision,
        adapter_sha256: hash,
        width: 1280,
        height: 704,
        reference_width: 768,
        reference_height: 448,
        frame_rate: 24,
        max_video_frames: 121,
      });
    }
    if (url.endsWith('/health')) {
      return Response.json({
        status: 'ready',
        models_cached: true,
        native_audio: true,
        generation_workflow: 'ingredients-reference',
        contract_version: 'ingredients-reference-v1',
        adapter_model: generationConfig.adapter_model,
        adapter_revision: generationConfig.adapter_revision,
        adapter_sha256: hash,
        width: 768,
        height: 448,
        frame_rate: 24,
        max_video_frames: 121,
      });
    }
    if (url.endsWith('/jobs')) {
      sent.push(JSON.parse(options.body));
      return Response.json({ id: 'saved', status: 'queued' });
    }
    if (url.endsWith('/file')) return new Response(Buffer.from([0, 0, 0, 12, 102, 116, 121, 112, 0]));
    return Response.json({ status: 'complete', has_audio: true });
  },
});

(async () => {
  const sheet = Buffer.from('sheet');
  const sha = createHash('sha256').update(sheet).digest('hex');
  const input = {
    requestId: '00000000-0000-4000-8000-000000000001',
    referenceSheet: sheet,
    referenceSha256: sha,
    referenceDescription: 'Ada',
    cinematicAction: 'Ada walks.',
    adapterSha256: hash,
  };
  const result = await provider.submitIngredientsVideo(input);
  assert.equal(result.providerId, 'saved');
  assert(!('profile' in sent[0]), 'the legacy endpoint keeps its original request schema');
  assert.equal(sent[0].width, 768);
  assert.equal(sent[0].seed, createHash('sha256').update(input.requestId).digest().readUInt32BE(0));
  assert(!('image_base64' in sent[0]));
  assert.equal(sent[0].reference_sha256, sha);
  assert.equal((await provider.pollIngredientsVideo('saved')).status, 'complete');
  assert.equal((await provider.readIngredientsVideo('saved')).subarray(4, 8).toString(), 'ftyp');
  await assert.rejects(() => provider.submitIngredientsVideo({ ...input, adapterSha256: 'bad' }), /checksum/);
  await assert.rejects(() => provider.submitIngredientsVideo({ ...input, referenceSha256: hash }), /changed/);

  const nativeHealth = await provider.assertIngredientsHealth(hash, 'native-1280x704');
  assert.equal(nativeHealth.configuration.stages.length, 1);
  assert.equal(nativeHealth.configuration.stages[0].resolutionDivisor, 1);
  assert.equal(nativeHealth.configuration.stages[0].applyIngredients, true);
  const native = await provider.submitIngredientsVideo({
    ...input,
    requestId: '00000000-0000-4000-8000-000000000002',
    profile: 'native-1280x704',
    expectedConfiguration: nativeHealth.configuration,
    seed: 1191642291,
  });
  assert.equal(native.profile, 'native-1280x704');
  assert.equal(sent[1].profile, 'native-1280x704');
  assert.equal(sent[1].width, 1280);
  assert.equal(sent[1].height, 704);
  assert.equal(sent[1].seed, 1191642291);
  assert.equal(sent[1].reference_sha256, sha);
  await assert.rejects(
    () => provider.submitIngredientsVideo({ ...input, profile: 'native-1280x704', expectedConfiguration: { ...nativeHealth.configuration, outputWidth: 768 } }),
    /configuration changed/,
  );
  await assert.rejects(() => provider.submitIngredientsVideo({ ...input, profile: 'unsupported' }), /unsupported/);
  await assert.rejects(() => provider.submitIngredientsVideo({ ...input, seed: 4294967296 }), /unsigned 32-bit/);
  delete inputs.STUDIO_LTX_INGREDIENTS_URL;
  await assert.rejects(() => provider.pollIngredientsVideo('saved'), /not configured/);
  console.log('PASS: Ingredients legacy/native profiles, exact stage health, no-fallback sizing, polling and retrieval (mocked).');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
