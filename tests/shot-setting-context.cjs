const assert = require('node:assert/strict');
const { loadTs } = require('../scripts/test-studio.cjs');
const { buildShotPrompt } = loadTs('lib/film/shot-prompt.ts');
const { initialShotPlan } = loadTs('lib/film/planned-shots.ts');
const { normalizeStudioState } = loadTs('types/studio.ts');
const { storyboardRequirements, storyboardApprovalCurrent } = loadTs('lib/studio/storyboard-approval.ts');
const { shotVideoCurrent } = loadTs('lib/studio/shot-video-state.ts');
const { createHash } = require('node:crypto');
const alex = { id: 'alex', name: 'Alex', appearance: 'Short black hair', locked: true, referenceId: 'alex-ref', wardrobeDefault: 'White lab coat and blue shirt' };
const sarah = { id: 'sarah', name: 'Sarah', appearance: 'Blonde hair', locked: true, referenceId: 'sarah-ref' };
const shot = { id: 'shot', sceneId: 'scene', promptRecipe: 'film-bible-5', visualAction: 'Alex turns toward the panel', startingFrame: 'Alex rises from the desk chair', camera: 'Medium shot', characterIds: ['alex'], dialogueIds: [], expectedSeconds: 5, wardrobe: {}, referenceIds: [] };
const scene = { id: 'scene', title: 'Lab', visualAction: 'Alex rises. Sarah enters carrying a tablet. An alarm sounds later.', description: 'Sarah enters carrying a tablet.', characterIds: ['alex', 'sarah'], dialogues: [], takes: [], plannedShots: [shot] };
const state = { premise: 'A system wakes', visualStyle: 'Cinematic realism', world: 'Steel laboratory with computer workstations', characters: [alex, sarah], scenes: [scene] };
const build = (stateArg = state, sceneArg = scene, shotArg = shot, kind = 'image') => buildShotPrompt({ state: stateArg, scene: sceneArg, shot: shotArg, kind, provider: kind === 'image' ? 'cloudflare' : 'modal-ltx' });
// Golden v5 text: historical fallback and every other instruction stay byte-identical.
const expectedV5 = [
  'Starting frame. Camera: Medium shot. ',
  'Visible at the beginning: Alex rises from the desk chair. Show one instant only; later motion, dialogue and effects do not need to appear simultaneously.',
  'Current scene context: Alex rises. Sarah enters carrying a tablet. An alarm sounds later.. Use the location described by this scene.',
  'Film-wide style: medium unspecified; treatment Cinematic realism; palette unspecified.',
  'Characters intended in frame: Alex: Short black hair.',
  'Wardrobe where visible: Alex: White lab coat and blue shirt.',
  'References guide identity, hair and clothing only; do not copy their background, pose or framing. Respect the requested composition; do not add faces or full bodies to an object or hand detail.',
].join('\n');
assert.equal(build().prompt, expectedV5);
const historical = build();
const upgradedShot = { ...shot, promptRecipe: 'film-bible-6' };
const fixed = build(state, scene, upgradedShot);
assert.match(fixed.prompt, /Film environment continuity: Steel laboratory with computer workstations/);
assert.doesNotMatch(fixed.prompt, /Sarah|tablet|alarm sounds|Current scene context/);
assert.match(fixed.prompt, /Alex rises from the desk chair/);
assert.deepEqual(fixed.selection, historical.selection);
assert.deepEqual(fixed.provenance.identityRevisions, historical.provenance.identityRevisions);
assert.deepEqual(fixed.provenance.wardrobe, historical.provenance.wardrobe);
assert.equal(fixed.provenance.recipeVersion, 'film-bible-6');
const bibleState = { ...state, visualBible: { version: 1, environment: 'Underground laboratory with concrete pillars' }, creativeBrief: { setting: 'Orbital laboratory' } };
assert.match(build(bibleState, scene, upgradedShot).prompt, /Underground laboratory with concrete pillars/);
assert.doesNotMatch(build(bibleState, scene, upgradedShot).prompt, /Orbital laboratory|Steel laboratory/);
assert.match(build({ ...state, creativeBrief: { setting: 'Orbital laboratory' } }, scene, upgradedShot).prompt, /Orbital laboratory/);
const directed = { ...scene, direction: { location: 'Central control room', timeOfDay: 'Night', lighting: 'Blue monitor light', props: 'Computer keyboard', background: 'Steel racks and concrete pillars' } };
const local = build(bibleState, directed, upgradedShot).prompt;
assert.match(local, /Current scene location: Central control room/);
assert.match(local, /Time: Night/); assert.match(local, /Blue monitor light/); assert.match(local, /Computer keyboard/); assert.match(local, /Steel racks and concrete pillars/);
assert.doesNotMatch(local, /Underground laboratory|Sarah|tablet/);
const override = build(bibleState, directed, { ...upgradedShot, locationOverride: '  Exterior service hatch  ' }).prompt;
assert.match(override, /Shot location: Exterior service hatch/); assert.doesNotMatch(override, /Central control room|Underground laboratory/);
const noSetting = build({ ...state, world: '', visualBible: undefined }, { ...scene, visualAction: '', direction: { location: ' ' } }, upgradedShot);
assert.doesNotMatch(noSetting.prompt, /Sarah|tablet|Current scene context|Film environment continuity|Current scene location/);
const object = build(state, scene, { ...upgradedShot, characterIds: [], startingFrame: 'Speaker grille on a concrete pillar', visualAction: 'Speaker emits a voice' });
assert.deepEqual(object.selection.referenceIds, []); assert.doesNotMatch(object.prompt, /Alex|Sarah|tablet/);
assert.match(object.prompt, /Speaker grille/);
assert.doesNotMatch(build(state, scene, upgradedShot, 'video').prompt, /Sarah|tablet|alarm sounds/);
// Existing saved recipes stay unchanged. New plans and JSON reload support v6.
assert.equal(initialShotPlan(scene, 5)[0].promptRecipe, 'film-bible-9');
assert.equal(normalizeStudioState({ ...state, scenes: [{ ...scene, plannedShots: [upgradedShot] }] }).scenes[0].plannedShots[0].promptRecipe, 'film-bible-6');
assert.equal(build().prompt, expectedV5);
// Historical approval/video remain current until an explicit upgrade, which
// correctly invalidates requirements without altering the saved media/approval.
const fingerprint = storyboardRequirements(state, scene, shot).fingerprint;
const board = { id: 'board', sceneId: scene.id, shotId: shot.id, status: 'complete', assetId: 'asset', fingerprint, approvedAt: 'saved', approvedFingerprint: fingerprint };
state.storyboards = [board]; state.selectedStoryboards = { '["scene","shot"]': 'board' };
const video = build(state, scene, shot, 'video');
const provenance = { ...video.provenance, prompt: video.prompt, storyboardId: 'board', storyboardFingerprint: fingerprint, conditioningAssetIds: ['asset'], requestedFrames: 121 };
const take = { id: 'take', sceneId: scene.id, shotId: shot.id, storyboardId: 'board', fingerprint: createHash('sha256').update(JSON.stringify(provenance)).digest('hex') };
const approval = { storyboardId: 'board', fingerprint };
assert(storyboardApprovalCurrent({ state, scene, shot, storyboard: board, approval }));
assert(shotVideoCurrent(state, take));
scene.plannedShots = [upgradedShot];
assert(!storyboardApprovalCurrent({ state, scene, shot: upgradedShot, storyboard: board, approval }));
assert(!shotVideoCurrent(state, take));
assert.equal(board.approvedFingerprint, fingerprint); assert.equal(state.storyboards.length, 1);
scene.plannedShots = [shot]; assert(shotVideoCurrent(state, take));
// Actual environment edits change the fingerprint even without narrative edits.
assert.notEqual(storyboardRequirements(state, scene, upgradedShot).fingerprint, storyboardRequirements({ ...state, world: 'Exterior courtyard' }, scene, upgradedShot).fingerprint);
console.log('PASS: shot-scoped setting, cast isolation, setting precedence, unknown context, v5 golden compatibility, v6 reload and storyboard/video freshness.');
