const assert = require('node:assert/strict');
const sharp = require('sharp');
const { loadTs } = require('../scripts/test-studio.cjs');

(async () => {
  const png = await sharp({ create: { width: 80, height: 100, channels: 3, background: 'blue' } }).png().toBuffer();
  const shot = {
    id: 'p',
    sceneId: 's',
    promptRecipe: 'film-bible-9',
    startingFrame: 'Ada stands in a garage.',
    visualAction: 'Ada walks forward.',
    camera: 'Wide full-body shot',
    framing: 'Keep head and feet visible',
    movement: 'Smooth lateral tracking',
    characterIds: ['a'],
    dialogueIds: [],
    wardrobe: {},
    referenceIds: [],
    expectedSeconds: 5,
  };
  const scene = {
    id: 's',
    title: 'Garage',
    description: 'Underground parking garage',
    visualAction: 'Ada walks',
    characterIds: ['a'],
    dialogues: [],
    direction: { location: 'Garage', timeOfDay: 'night', lighting: 'industrial overhead lights' },
    takes: [],
    plannedShots: [shot],
  };
  const person = { id: 'a', name: 'Ada', appearance: 'Straight hair', locked: true, referenceId: 'ref', generation: { source: 'ai' } };
  const originalAppearance = person.appearance;
  const state = { revision: 3, characters: [person], scenes: [scene] };
  const nativeConfiguration = { profile: 'native-1280x704', pipelineVersion: 'ltx-2.5-distilled-ingredients-native-single-stage-v1' };
  const api = loadTs('lib/studio/shot-request.ts', {
    './store': { loadStudio: async () => ({ state }), referenceData: async () => ({ data: png.toString('base64'), mimeType: 'image/png' }) },
    './ingredients-provider': {
      assertIngredientsHealth: async (_sha, profile) => ({ configuration: profile === 'native-1280x704' ? nativeConfiguration : undefined }),
      getIngredientsProfileDimensions: profile => profile === 'native-1280x704' ? { width: 1280, height: 704 } : { width: 768, height: 448 },
      resolveIngredientsProfile: value => value || 'legacy-768x448',
    },
    '@/lib/env': { getEnvValue: keys => keys[0] === 'STUDIO_LTX_INGREDIENTS_ADAPTER_SHA256' ? 'a'.repeat(64) : '' },
  });
  const input = { userId: 'u', workspaceId: 'w', sceneId: 's', shotId: 'p', expectedRevision: 3 };
  const prepared = await api.prepareIngredientsShotVideo(input);
  assert.equal(prepared.provenance.conditioning, 'ingredients-reference');
  assert(!('imageUrl' in prepared.request));
  assert.equal(prepared.provenance.ingredients.referenceId, 'ref');
  assert.equal(prepared.request.width, 768);
  assert.equal(prepared.request.height, 448);
  shot.characterIds.push('other');
  await assert.rejects(() => api.prepareIngredientsShotVideo(input), /exactly one/);
  shot.characterIds.pop();
  shot.expectedSeconds = 9;
  const longer = await api.prepareIngredientsShotVideo(input);
  assert.equal(longer.request.requestedFrames, 121); assert.equal(longer.request.fps, 24);
  assert.equal(longer.request.intendedSeconds, 9, 'the plan keeps its intended length');
  assert.equal(longer.request.seconds, 5, 'the provider clip stays the validated 5s');
  assert.equal(longer.request.requiresTrimReview, false);
  shot.expectedSeconds = 5;
  person.locked = false;
  await assert.rejects(() => api.prepareIngredientsShotVideo(input), /lock/);
  person.locked = true;

  const override = 'Ada has short naturally curly dark hair, matching the approved reference.';
  const highQuality = await api.prepareIngredientsShotVideo({
    ...input,
    generationProfile: 'native-1280x704',
    referenceDescriptionOverride: override,
    seed: 1191642291,
  });
  assert.equal(highQuality.request.width, 1280);
  assert.equal(highQuality.request.height, 704);
  assert.equal(highQuality.request.generationProfile, 'native-1280x704');
  assert.equal(highQuality.request.generationConfiguration, nativeConfiguration);
  assert.equal(highQuality.request.seed, 1191642291);
  assert.equal(highQuality.request.referenceDescription, `Portrait of Ada: ${override}`);
  assert(highQuality.request.prompt.includes(override));
  assert.equal(highQuality.provenance.ingredients.referenceDescriptionOverride, override);
  assert.equal(highQuality.provenance.ingredients.seed, 1191642291);
  assert.equal(person.appearance, originalAppearance, 'the request-scoped correction must not rewrite the saved character');
  await assert.rejects(() => api.prepareIngredientsShotVideo({ ...input, seed: -1 }), /unsigned 32-bit/);
  console.log('PASS: Ingredients shot preparation preserves the approved reference, selects native output, and scopes appearance correction to the request.');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
