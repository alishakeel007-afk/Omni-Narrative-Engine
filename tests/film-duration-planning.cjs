const assert = require('node:assert/strict');
const {loadTs} = require('../scripts/test-studio.cjs');
class StudioError extends Error {}
let replies = [], prompts = [];
const ai = loadTs('lib/film/ai.ts', {
  '@/lib/studio/ai': {askModel: async prompt => {prompts.push(prompt); return structuredClone(replies.shift());}},
  '@/lib/studio/store': {StudioError},
});
const {normalizeStudioState} = loadTs('types/studio.ts');
const {trainedCharacters} = loadTs('lib/film/character-generation.ts');
const {plannedShotProblem} = loadTs('lib/film/planned-shots.ts');
const {generatedDurationProblem, runtimePlanSummary} = loadTs('lib/film/runtime-plan.ts');
const production = loadTs('lib/film/production-plan.ts', {
  '@/lib/studio/ai': {askModel: async () => ({})},
  './generate': {MAX_FILM_CLIPS: 24},
});
const targets = [30, 60, 120, 150, 180, undefined];
const shotCounts = new Map([[30, 6], [60, 8], [120, 16], [150, 20], [180, 24]]);
const names = ['Ali', 'Hashir', 'Nadeem'];

function fixture(trained, target) {
  const characters = names.map((name, index) => {
    const registered = trainedCharacters.find(item => item.name === name);
    return {
      id: trained ? registered.id : `ordinary-${index}`,
      name, appearance: 'A distinct adult engineer.', origin: 'user', locked: false,
      ...(trained ? {generation: {
        source: 'trained', characterId: registered.id,
        artifactId: registered.artifactId, artifactVersion: registered.artifactVersion,
      }} : {}),
    };
  });
  const state = normalizeStudioState({
    title: 'The Platform', premise: 'Three friends confront a mystery at an empty station.',
    roughIdea: 'Three friends return to an abandoned station and discover a photograph.',
    characters, scenes: [], clipSeconds: 5,
    storyPlan: {sceneCount: 3, characterCount: 3, ...(target === undefined ? {} : {targetSeconds: target})},
  });
  const count = target === undefined ? 3 : shotCounts.get(target);
  const perScene = Array.from({length: 3}, (_, index) => Math.floor(count / 3) + (index < count % 3 ? 1 : 0));
  const weights = Array.from({length: count}, (_, index) => index % 2 ? 1.14 : 0.86);
  const weightTotal = weights.reduce((sum, item) => sum + item, 0);
  let globalIndex = 0;
  const scenes = perScene.map((sceneShotCount, sceneIndex) => {
    const dialogues = target === undefined ? [] : names.map((character, index) => ({
      character, text: ['Check the clock.', 'It is stopped.', 'We should leave.'][index],
    }));
    const shots = Array.from({length: sceneShotCount}, (_, localIndex) => {
      const characterIndex = localIndex % names.length;
      const visibleCharacters = trained || localIndex < 3 ? [names[characterIndex]] : [names[characterIndex]];
      let lines = [];
      if (dialogues.length) {
        if (sceneShotCount >= 3 && localIndex < 3) lines = [localIndex + 1];
        else if (sceneShotCount === 2) lines = localIndex === 0 ? [1] : [2, 3];
      }
      const number = ++globalIndex;
      const action = localIndex < 3
        ? `${names[characterIndex]} examines the station clock from a new position in section ${sceneIndex + 1}, then reacts to the others off-screen.`
        : [
          'The tape recorder reels turn beside the photograph.',
          'The stopped clock hand jerks forward above the locked gate.',
          'A fluorescent tube dims over the empty platform.',
          'The photograph slides across the bench in a cold draft.',
          'The chain at the exit gate pulls taut and falls still.',
        ][localIndex - 3] + ` Section ${sceneIndex + 1}.`;
      return {
        visualAction: action, visualContext:{location:'Railway platform'}, lines, startingFrame: action, camera: localIndex < 3 ? 'Medium close-up' : 'Object insert',
        framing: 'Single subject or object-only frame', movement: localIndex < 3 ? 'Measured tracking movement' : 'Slow tilt',
        composition: 'Preserve the empty platform and established eyelines', continuity: `Beat ${number} follows the prior discovery.`,
        purpose: `Advance the investigation at story beat ${number}.`, visibleCharacters,
        ...(target === undefined ? {} : {
          durationSeconds: target * weights[number - 1] / weightTotal,
          durationRationale: 'Balances action, dialogue and reaction pacing.',
        }),
      };
    });
    return {
      title: ['Arrival', 'The Evidence', 'The Decision'][sceneIndex],
      visualAction: `The friends investigate the station during story section ${sceneIndex + 1}.`,
      characters: names, dialogues, shots,
    };
  });
  return {
    state,
    script: {title: 'The Platform', premise: state.premise, world: 'An empty railway platform at midnight.',
      characters: characters.map(({name, appearance}) => ({name, appearance})), scenes},
  };
}

(async () => {
  const shotCountsByMode = new Map();
  for (const trained of [false, true]) {
    const counts = [];
    for (const target of targets) {
      const {state, script} = fixture(trained, target);
      replies = [script]; prompts = [];
      const generated = await ai.generateFilmScript({state, idea: state.roughIdea});
      assert.equal(prompts.length, 1, 'A complete valid mock response should not need a correction call.');
      if (target === undefined) {
        assert.doesNotMatch(prompts[0], /The selected film target is \d+ seconds/);
        assert.match(prompts[0], /Produce exactly 3 scenes/);
        assert.equal(generatedDurationProblem(generated.scenes, undefined), null);
      } else {
        assert.match(prompts[0], new RegExp(`The selected film target is ${target} seconds`));
        assert.match(prompts[0], /scene count and individual clip duration/);
        assert.match(prompts[0], new RegExp(`Produce exactly 3 scenes`));
        assert.equal(generatedDurationProblem(generated.scenes, target), null);
      }
      ai.applyFilmScript(state, generated);
      assert.equal(state.scenes.length, 3, 'Story-size remains the selected three scenes.');
      const shots = state.scenes.flatMap(scene => scene.plannedShots ?? []);
      counts.push(shots.length);
      if (target === undefined) {
        assert.equal(shots.length, 3);
        assert(shots.every(shot => shot.expectedSeconds === 5), 'Unset targets retain the existing default clip-duration behavior.');
        assert.equal(runtimePlanSummary(state).target, undefined);
        assert.equal(runtimePlanSummary(state).notice, '');
      } else {
        const total = shots.reduce((sum, shot) => sum + shot.expectedSeconds, 0);
        assert(Math.abs(total - target) < 0.001, `${trained ? 'trained' : 'ordinary'} ${target}s plan totaled ${total}s`);
        assert.equal(shots.length, shotCounts.get(target));
        assert.equal(new Set(shots.map(shot => shot.visualAction)).size, shots.length, 'Longer targets should add distinct action/coverage, not repeated portraits.');
        assert.equal(runtimePlanSummary(state).target, target);
        for (const scene of state.scenes) {
          assert.equal(plannedShotProblem(scene, scene.plannedShots, [], state.characters), null);
          assert.deepEqual(scene.plannedShots.flatMap(shot => shot.dialogueIds), scene.dialogues.map(line => line.id));
          assert(scene.dialogues.every(line => line.text.length > 0));
          if (trained) {
            assert(scene.plannedShots.every(shot => shot.characterIds.filter(id => state.characters.find(character => character.id === id)?.generation?.source === 'trained').length <= 1));
            assert(scene.plannedShots.every(shot => shot.characterIds.length <= 1));
          }
        }
      }
      if (trained) for (const character of state.characters) {
        assert.equal(character.generation.source, 'trained');
        assert.equal(character.generation.characterId, character.name.toLowerCase());
      }
    }
    shotCountsByMode.set(trained ? 'trained' : 'ordinary', counts);
    for (let index = 1; index < counts.length - 1; index++) assert(counts[index] > counts[index - 1], 'A longer selected target must create more distinct coverage in the mocked plan.');
  }
  assert.deepEqual(shotCountsByMode.get('ordinary'), shotCountsByMode.get('trained'));
  assert.match(generatedDurationProblem([{shots:Array.from({length:25},()=>({durationSeconds:7}))}],180), /no more than 24 shots/);
  assert.match(generatedDurationProblem([{shots:[{durationSeconds:190}]}],180), /exceeds the current 180s film export limit/);
  assert.match(runtimePlanSummary({storyPlan:{targetSeconds:180},scenes:[{plannedShots:[{expectedSeconds:190}]}]}).notice, /above the 180s film export limit/);

  {
    const rp = loadTs('lib/film/runtime-plan.ts');
    const g180 = rp.runtimeBudgetGuidance(180, null), g120 = rp.runtimeBudgetGuidance(120, 4);
    assert.match(g180, /target 180s, accepted range 177-180s/); assert.match(g180, /about 24 shots \(never more than 24\)/); assert.match(g180, /averaging 7\.5s/);
    assert.doesNotMatch(g180, /soft preference/); assert.match(rp.runtimeBudgetGuidance(180, null, true), /soft preference, not a rule.*about 5 seconds/);
    assert.match(g120, /about 17 shots.*across 4 scenes/); assert.match(g120, /more scenes, more story events and more dialogue/);
  }
  {
    const dur = loadTs('lib/film/duration.ts');
    const long = dur.ingredientsProviderDuration(8);
    assert.equal(long.frames, 121); assert.equal(long.exceedsProviderClip, true); assert.equal(long.requiresTrimReview, false); assert.equal(long.intendedSeconds, 8);
    assert.equal(dur.ingredientsProviderDuration(5).exceedsProviderClip, false);
    assert.equal(dur.ingredientsProviderDuration(3).requiresTrimReview, true, 'shorter shots keep trim review');
    assert.match(dur.ingredientsClipNote(8), /renders a 5s clip for a 8\.0s plan/); assert.equal(dur.ingredientsClipNote(5), '');
  }
  const recovery = fixture(true, 120);
  const shortPlan = fixture(true, 30).script;
  replies = [shortPlan, recovery.script]; prompts = [];
  const corrected = await ai.generateFilmScript({state:recovery.state,idea:recovery.state.roughIdea});
  assert.equal(prompts.length, 2, 'An off-target complete response gets the existing single correction attempt.');
  assert.match(prompts[1], /does not meet the 120s target/);
  assert.equal(generatedDurationProblem(corrected.scenes, 120), null);
  replies = [shortPlan, shortPlan, shortPlan, recovery.script]; prompts = [];
  const lateFix = await ai.generateFilmScript({state:recovery.state,idea:recovery.state.roughIdea});
  assert.equal(prompts.length, 4, 'Planning retries up to three number-specific corrections.');
  assert.match(prompts[3], /shots totalling .*but the target is 120s \(allowed 117-123s\)/);
  assert.equal(generatedDurationProblem(lateFix.scenes, 120), null);
  assert.equal(generatedDurationProblem([{shots:[{durationSeconds:60},{durationSeconds:56.5}]}],120) === null, false, '3.5s off is rejected');
  assert.equal(generatedDurationProblem([{shots:[{durationSeconds:60},{durationSeconds:57.5}]}],120), null, '2.5s off is accepted');
  replies = [shortPlan, shortPlan, shortPlan, shortPlan]; prompts = [];
  const shortDraft = await ai.generateFilmScript({state:recovery.state,idea:recovery.state.roughIdea});
  assert.equal(prompts.length, 4, 'Correction stays bounded');
  const notices = ai.applyFilmScript(recovery.state, shortDraft);
  assert(notices.some(message => /duration review/i.test(message)));
  assert(recovery.state.scenes.some(scene => scene.plannedShots?.length), 'Usable timed shots are preserved as a draft');

  const fortyFive = fixture(false, 30);
  fortyFive.state.storyPlan.targetSeconds = 45;
  const invalidContext = structuredClone(fortyFive.script);
  for (const scene of invalidContext.scenes) for (const shot of scene.shots) shot.durationSeconds = 7.5;
  delete invalidContext.scenes[0].shots[0].camera;
  replies = [invalidContext, invalidContext]; prompts = [];
  const originalWarn = console.warn; const warnings = [];
  console.warn = (...args) => warnings.push(args);
  try {
    const draft = await ai.generateFilmScript({state:fortyFive.state,idea:fortyFive.state.roughIdea});
    const draftNotices = ai.applyFilmScript(fortyFive.state, draft);
    assert(draftNotices.some(message => /review before production/i.test(message)));
    assert(fortyFive.state.scenes[0].plannedShots.length > 1, 'Other valid shots are retained');
    const {resolveShotVisualContext} = loadTs('lib/film/shot-visual-context.ts');
    const scene = fortyFive.state.scenes[0];
    assert(resolveShotVisualContext(fortyFive.state, scene, scene.plannedShots[0]).warnings.some(message => /Camera direction/.test(message)));
    assert(!resolveShotVisualContext(fortyFive.state, scene, scene.plannedShots[1]).warnings.some(message => /Camera direction/.test(message)));
  } finally { console.warn = originalWarn; }
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /Keep all fields required.*starting frames, cameras and visible cast/);
  const diagnostic = JSON.parse(warnings.find(item => item[0].includes('validation failed') && item[1].includes('corrected'))[1]);
  assert.equal(diagnostic.first.shotCount, 6);
  assert.equal(diagnostic.corrected.durationSeconds, 45);
  assert(diagnostic.corrected.issues.some(issue => issue.category === 'shot_visual_context'));

  const context = fixture(false, undefined);
  context.state.scenes = [{id:'existing',title:'Existing scene',visualAction:'A character waits.',characterIds:[],dialogues:[],takes:[]}];
  replies = [context.script]; prompts = [];
  await ai.generateFilmScript({state:context.state,idea:context.state.roughIdea});
  assert.match(prompts[0], /"providerRequestSeconds":5/, 'Per-shot provider fallback must not be labelled as film duration.');

  const {state} = fixture(true, 150);
  replies = [fixture(true, 150).script]; prompts = [];
  const generated = await ai.generateFilmScript({state, idea: state.roughIdea});
  ai.applyFilmScript(state, generated);
  const plan = production.productionPlanSchema.parse({
    version: 'production-plan-v1', workspaceId: 'test-workspace', baseRevision: state.revision,
    baseFingerprint: production.productionPlanFingerprint(state), targetSeconds: 150,
    scenes: state.scenes.map(scene => ({
      id: scene.id, characterIds: [...scene.characterIds],
      dialogues: scene.dialogues.map(({id, character, text}) => ({id, character, text})),
      shots: scene.plannedShots.map(shot => ({
        id: shot.id, sceneId: scene.id, visualAction: shot.visualAction, startingFrame: shot.startingFrame ?? shot.visualAction,
        camera: shot.camera, continuity: shot.continuity ?? 'Continuous platform geography.',
        purpose: shot.purpose ?? 'Advance the story.', characterIds: shot.characterIds,
        dialogueIds: shot.dialogueIds, expectedSeconds: shot.expectedSeconds,
        durationRationale: shot.durationRationale ?? 'Purposeful pacing.', wardrobe: {}, referenceIds: [],
      })),
    })),
  });
  const before = structuredClone(state);
  const next = production.prepareProductionPlan(state, plan);
  assert.equal(next.storyPlan.targetSeconds, 150);
  assert.equal(next.scenes.flatMap(scene => scene.plannedShots).length, 20);
  assert.deepEqual(state, before, 'Preview/apply preparation does not mutate the source workspace.');
  assert.throws(() => production.prepareProductionPlan(state, {...plan, baseFingerprint: '0'.repeat(64)}), /stale/i);

  console.log('PASS: 30/60/120/150/180s and unset targets; ordinary/trained cast, story-size separation, duration sums, meaningful coverage, dialogue/composition validation, default behavior and revision-safe proposal application. All model responses mocked.');
})().catch(error => {console.error(error);process.exitCode = 1;});
