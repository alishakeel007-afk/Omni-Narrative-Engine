const assert = require('assert/strict');
const {
  loadTs
} = require('../scripts/test-studio.cjs');
const {
  storyOrder,
  appendSelectedShots
} = loadTs('lib/film/shot-timeline.ts');
const {
  pushHistory,
  undo,
  redo,
  splitClip
} = loadTs('lib/film/edit.ts');
const {
  buildShotPrompt
} = loadTs('lib/film/shot-prompt.ts');
const shots = Array.from({
  length: 10
}, (_, i) => ({
  id: 'stable-' + [8, 3, 9, 1, 7, 4, 2, 6, 5, 0][i],
  sceneId: 'scene',
  visualAction: 'An operator types at a workstation',
  startingFrame: 'Hands resting on a keyboard',
  camera: 'Hand detail',
  characterIds: [],
  dialogueIds: [],
  expectedSeconds: 2,
  referenceIds: [],
  wardrobe: {},
  promptRecipe: 'film-bible-6'
}));
const takes = shots.map((p, i) => ({
  id: 'take-' + i,
  sceneId: 'scene',
  shotId: p.id,
  assetUrl: 'https://example.test/' + i,
  assetId: 'asset-' + i,
  status: 'complete',
  duration: 2,
  prompt: '',
  createdAt: String(10 - i)
})).reverse();
const state = {
  title: 'Fixture',
  visualStyle: 'Cinematic realism',
  world: 'A university computer laboratory with blue monitors',
  visualBible: {
    version: 1,
    environment: 'Cinematic realism',
    artisticTreatment: 'Cinematic realism'
  },
  scenes: [{
    id: 'scene',
    title: 'Lab',
    description: 'Other people take actions in later shots.',
    characterIds: [],
    dialogues: [],
    takes: [],
    plannedShots: shots
  }],
  characters: [],
  clips: [],
  selectedShotVideos: Object.fromEntries(takes.map(t => [JSON.stringify([t.sceneId, t.shotId]), t.id])),
  shotVideoTakes: takes
};
const assembled = appendSelectedShots(state);
assert(!assembled.problem);
assert.deepEqual(assembled.clips.map(c => c.shotId), shots.map(s => s.id));
const special = {
  ...assembled.clips[1],
  sourceIn: .25,
  sourceOut: 1.75,
  clipVolume: .7,
  fadeIn: .2,
  texts: [{
    text: 'Preserve',
    start: 0,
    end: 1.5,
    x: .4,
    y: .7,
    size: 32,
    color: '#fff'
  }]
};
const split = splitClip({
  ...state,
  clips: [special]
}, [special], special.id, .75);
assert(!split.problem);
const manuallyOrdered = [split.clips[0], assembled.clips[0], split.clips[1], ...assembled.clips.slice(2).filter(c => c.shotId !== shots[3].id)];
const restored = storyOrder(state, manuallyOrdered);
assert.deepEqual(restored.map(c => c.id), [assembled.clips[0].id, split.clips[0].id, split.clips[1].id, ...manuallyOrdered.slice(3).map(c => c.id)]);
for (const c of restored) assert.strictEqual(c, manuallyOrdered.find(x => x.id === c.id));
assert(!restored.some(c => c.shotId === shots[3].id));
const next = pushHistory({
  ...state,
  clips: manuallyOrdered
}, restored);
assert.deepEqual(undo(next).clips, manuallyOrdered);
assert.deepEqual(redo(undo(next)).clips, restored);
const unknown = [{
  sceneId: 'unknown',
  shotId: 'unknown',
  id: 'unknown'
}];
assert.equal(storyOrder(state, [...unknown, ...restored]).at(-1).id, 'unknown');
const shot = shots[0],
  scene = state.scenes[0];
const old = buildShotPrompt({
  state,
  scene,
  shot,
  provider: 'cloudflare',
  kind: 'image'
});
assert(old.prompt.includes('Film environment continuity: Cinematic realism.'));
const fixed = buildShotPrompt({
  state,
  scene,
  shot: {
    ...shot,
    promptRecipe: 'film-bible-7'
  },
  provider: 'cloudflare',
  kind: 'image'
});
assert(fixed.prompt.includes(state.world));
assert(!fixed.prompt.includes(scene.description));
assert.equal(fixed.provenance.recipeVersion, 'film-bible-7');
const location = buildShotPrompt({
  state,
  scene: {
    ...scene,
    direction: {
      location: 'Specific control room'
    }
  },
  shot: {
    ...shot,
    promptRecipe: 'film-bible-7'
  },
  provider: 'cloudflare',
  kind: 'image'
});
assert(location.prompt.includes('Current scene location: Specific control room.'));
assert(!location.prompt.includes('Film environment continuity:'));
console.log('PASS: reverse-arrival/default/numeric order, stable split and removed-clip preservation, audio/captions/undo/redo, v6 compatibility and v7 authored-setting correction.');

const partial={...state,timelineOrder:'story',clips:[special]};const earlier=appendSelectedShots(partial,'scene',shots[0].id);assert(!earlier.problem);assert.equal(earlier.clips[0].shotId,shots[0].id);assert.strictEqual(earlier.clips[1],special);const deliberate=appendSelectedShots({...partial,timelineOrder:'manual'},'scene',shots[0].id);assert.equal(deliberate.clips[0].id,special.id);const historicalPartial=appendSelectedShots({...partial,timelineOrder:undefined},'scene',shots[0].id);assert.equal(historicalPartial.clips[0].id,special.id);const policyBefore={...state,clips:manuallyOrdered,timelineOrder:'manual'};const policyAfter={...pushHistory(policyBefore,restored),timelineOrder:'story'};assert.equal(undo(policyAfter).timelineOrder,'manual');assert.equal(redo(undo(policyAfter)).timelineOrder,'story');console.log('PASS: late-arriving earlier shots enter automatic narrative order, manual/unknown timelines remain untouched, and order policy survives undo/redo.');
