const assert = require('node:assert/strict');
const {loadTs} = require('../scripts/test-studio.cjs');
const routing = loadTs('lib/film/character-generation.ts');
let env = {}, calls = [], failure;
const {trainedCharacterCatalog} = loadTs('lib/studio/trained-character-catalog.ts', {
  '@/lib/env': {getEnvValue: names => names.map(key => env[key]).find(Boolean) || ''},
  // The user-trained library is exercised by user-trained-routing.cjs; here it is an empty, database-free fixture.
  './user-trained-registry': {refreshUserTrainedRegistry: async () => {}},
  './user-trained-characters': {listUserTrainedCharacters: async () => []},
  './ltx': {assertLtxGenerationHealth: async (route, frames) => {
    calls.push({route, frames}); if (failure) throw failure;
  }},
});
(async () => {
  let items = await trainedCharacterCatalog();
  assert.equal(calls.length, 0);
  for (const item of items) {
    assert.equal(item.availability, 'unavailable');
    assert(item.statusMessage.includes(`STUDIO_LTX_TRAINED_${item.id.toUpperCase()}_URL`));
    assert.equal(item.endpointKey, undefined); assert.equal(item.referenceSha256, undefined);
    env[`STUDIO_LTX_TRAINED_${item.id.toUpperCase()}_URL`] = 'https://fixture.example';
  }
  items = await trainedCharacterCatalog();
  assert.equal(calls.length, 0);
  assert(items.every(item => item.availability === 'unavailable' && item.statusMessage.includes('authentication')));
  env.STUDIO_LTX_TOKEN = 'fixture-only';
  failure = new Error('PRIVATE provider detail https://private.example?token=secret');
  items = await trainedCharacterCatalog();
  assert(items.every(item => item.availability === 'unavailable' && !item.statusMessage.includes('PRIVATE') && !item.statusMessage.includes('token=secret')));
  failure = undefined; calls = [];
  items = await trainedCharacterCatalog();
  assert(items.every(item => item.availability === 'ready'));
  assert.equal(calls.length, 3);
  calls.forEach(({route, frames}, i) => {
    const item = routing.trainedCharacters[i];
    assert.equal(frames, 121); assert.equal(route.workflow, 'dev-character');
    assert.deepEqual(route.characters, [{characterId:item.id,libraryId:item.id,artifactId:item.artifactId,artifactVersion:item.artifactVersion}]);
  });
  const cast = routing.trainedCharacters.map(item => ({id:`story-${item.id}`, generation:{source:'trained',characterId:item.id,artifactId:item.artifactId,artifactVersion:item.artifactVersion}}));
  for (const character of cast) assert.equal(routing.resolveVideoGeneration(cast, [character.id]).workflow, 'dev-character');
  assert.throws(() => routing.resolveVideoGeneration(cast, cast.map(item => item.id)), /Multiple trained/);
  console.log('PASS: missing endpoint/auth explanations, private-error redaction, all three exact health bindings, three-character story routing and multi-LoRA shot rejection. Mocked, no writes or inference.');
})().catch(error => {console.error(error); process.exitCode = 1;});
