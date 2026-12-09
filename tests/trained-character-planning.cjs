const assert = require('node:assert/strict');
const {loadTs} = require('../scripts/test-studio.cjs');
const routing = loadTs('lib/film/character-generation.ts');
const {normalizeStudioState} = loadTs('types/studio.ts');
const {plannedShotProblem, prepareMissingShotPlans} = loadTs('lib/film/planned-shots.ts');
class StudioError extends Error {}
let responses = [], prompts = [];
const ai = loadTs('lib/film/ai.ts', {
  '@/lib/studio/ai': {askModel: async prompt => {prompts.push(prompt); return structuredClone(responses.shift());}},
  '@/lib/studio/store': {StudioError},
});
const characters = routing.trainedCharacters.map(item => ({id:item.id,name:item.name,appearance:item.description,origin:'user',locked:false,
  generation:{source:'trained',characterId:item.id,artifactId:item.artifactId,artifactVersion:item.artifactVersion}}));
const state = normalizeStudioState({title:'Untitled story',premise:'Three engineers discuss a repair.',characters,scenes:[],storyPlan:{}});
const blankState = structuredClone(state);
const script = {title:'Repair',premise:'Three engineers agree on a repair.',world:'An engineering laboratory',
  characters:characters.map(({name,appearance})=>({name,appearance})),
  scenes:[{title:'Decision',direction:{location:'Engineering laboratory'},visualAction:'Three engineers discuss the repair in a laboratory.',characters:characters.map(c=>c.name),
    dialogues:[{character:'Ali',text:'Check the cable.'},{character:'Hashir',text:'The cable is secure.'}],
    shots:characters.map((c,i)=>({visualAction:`${c.name} studies the console alone in frame.`,startingFrame:`${c.name} alone beside the console.`,camera:'Medium shot',visibleCharacters:[c.name],lines:i<2?[i+1]:[],durationSeconds:5}))}]};
(async()=>{
  const invalid=structuredClone(script); invalid.scenes[0].shots[0].visibleCharacters=['Ali','Hashir'];
  responses=[invalid,script];
  const result=await ai.generateFilmScript({state,idea:state.premise,sceneCount:1});
  assert.equal(prompts.length,2); assert.match(prompts[0],/TRAINED CHARACTER CAPABILITY/);
  assert.match(prompts[1],/only visible character/);
  const notice=ai.applyFilmScript(state,result);
  assert.equal(state.scenes[0].plannedShots.length,3);
  for(const original of characters) assert.deepEqual(state.characters.find(c=>c.id===original.id).generation,original.generation);
  const scene=state.scenes[0], shots=scene.plannedShots;
  assert.equal(plannedShotProblem(scene,shots,[5],state.characters),null);
  const reaction=structuredClone(shots); reaction[0].dialogueIds=[]; reaction[1].dialogueIds=scene.dialogues.map(l=>l.id);
  assert.equal(plannedShotProblem(scene,reaction,[5],state.characters),null,'Off-screen Ali dialogue over Hashir solo is valid');
  const unsupported=structuredClone(shots);unsupported[0].characterIds=state.characters.slice(0,2).map(c=>c.id);
  assert.match(plannedShotProblem(scene,unsupported,[5],state.characters),/Multiple trained/);
  const legacy=structuredClone(state);delete legacy.scenes[0].plannedShots;delete legacy.scenes[0].beats;
  const before=structuredClone(legacy.scenes[0]);const planned=prepareMissingShotPlans(legacy,[5]);
  assert.equal(planned.prepared.length,0);assert.match(planned.skipped[0].reason,/Multiple trained/);
  assert.deepEqual(legacy.scenes[0],before,'Historical ambiguous scenes are not silently rewritten or split');
  const missing=structuredClone(script);delete missing.scenes[0].shots;
  prompts=[];responses=[missing,missing];
  await assert.rejects(()=>ai.generateFilmScript({state,idea:state.premise,sceneCount:1}),/usable response/);
  assert.equal(prompts.length,2,'Existing one-correction contract only');
  const offscreenScript = ai.filmScriptSchema.parse({
    ...script,
    title:'Dawn Call',
    scenes:[{
      title:'Aftermath and Dawn',
      visualAction:'Ali answers a call at dawn while Hashir and Nadeem wait.',
      characters:characters.map(character=>character.name),
      dialogues:[
        {character:'Ali',text:'We made it to morning.'},
        {character:'Anonymous Caller',text:'The number is disconnected.'},
      ],
      shots:[
        {visualAction:'Ali answers the phone as dawn reaches the platform.',lines:[1],visibleCharacters:['Ali'],durationSeconds:6},
        {visualAction:'Hashir watches Ali, waiting for the call to end.',lines:[],visibleCharacters:['Hashir'],durationSeconds:8},
        {visualAction:'Ali listens to the caller, his expression changing.',lines:[2],visibleCharacters:['Ali'],durationSeconds:8},
      ],
    }],
  });
  const offscreenState=structuredClone(blankState);
  const offscreenNotices=ai.applyFilmScript(offscreenState,offscreenScript);
  const aftermath=offscreenState.scenes[0];
  assert.equal(aftermath.plannedShots.length,3,'Saved generated beats plan without another model request');
  assert.equal(aftermath.characterIds.length,3,'An off-screen caller is not added as a visible cast character');
  assert.deepEqual(aftermath.plannedShots.flatMap(shot=>shot.dialogueIds),['scene-1-line-1','scene-1-line-2']);
  assert.ok(aftermath.plannedShots.every(shot=>shot.characterIds.length<=1));
  assert.ok(offscreenState.characters.every(character=>character.generation?.source==='trained'));
  assert.ok(!offscreenNotices.some(notice=>/Anonymous Caller.*could not be matched/.test(notice)));
  console.log('PASS: trained planning prompt, rejection/correction, three immutable bindings, solo/reaction/off-screen conversations, shared validation and historical preservation. All AI mocked.');
})().catch(error=>{console.error(error);process.exitCode=1});
