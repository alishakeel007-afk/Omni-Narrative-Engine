const assert = require('node:assert/strict');
const { loadTs } = require('../scripts/test-studio.cjs');
const routing = loadTs('lib/film/character-generation.ts');
const health = require('./fixtures/ltx-generation-health.cjs');
const registered = { id:'fixture-person', name:'Test person', description:'Synthetic registry fixture', previewUrl:'/fixture.png', modelFamily:'ltx-2.5', artifactId:'fixture-weights', artifactVersion:'sha256-fixture', refinement:'dev-character-distilled-lora-x2', availability:'ready', endpointKey:'fixture-person' };
const registry = [registered];
const ordinary = {id:'ordinary', generation:{source:'custom'}};
const trained = {id:'trained', generation:{source:'trained',characterId:registered.id,artifactId:registered.artifactId,artifactVersion:registered.artifactVersion}};
const cast = [ordinary, trained];
for (const character of [{id:'ai', generation:{source:'ai'}},{id:'custom',generation:{source:'custom'}},{id:'legacy',referenceId:'approved',locked:true}]) assert.equal(routing.resolveVideoGeneration([character],[character.id]).workflow,'distilled');
assert.equal(routing.resolveVideoGeneration(cast,[],registry).workflow,'distilled');
assert.equal(routing.resolveVideoGeneration(cast,['ordinary'],registry).workflow,'distilled','An off-screen trained speaker must not condition the image');
const route = routing.resolveVideoGeneration(cast,['trained'],registry);
assert.equal(route.workflow,'dev-character');
const reordered=value=>Array.isArray(value)?value.map(reordered):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).reverse().map(([key,item])=>[key,reordered(item)])):value;
assert(routing.sameVideoGeneration(route,reordered(route)));assert(routing.sameCharacterGeneration(trained.generation,reordered(trained.generation)));
assert.equal(route.characters[0].artifactId,registered.artifactId);
assert.throws(()=>routing.resolveVideoGeneration(cast,['ordinary','trained'],registry),/subject-specific/);
assert.throws(()=>routing.resolveVideoGeneration([trained,{...trained,id:'second'}],['trained','second'],registry),/Multiple trained/);
assert.throws(()=>routing.resolveVideoGeneration(cast,['unknown'],registry),/visible cast/);
assert.throws(()=>routing.resolveVideoGeneration(cast,['trained']),/unavailable/,'No fake production registration');
assert.throws(()=>routing.resolveVideoGeneration(cast,['trained'],[{...registered,availability:'unavailable'}]),/unavailable/);
assert.throws(()=>routing.resolveVideoGeneration([{...trained,generation:{...trained.generation,artifactId:'attacker-path'}}],['trained'],registry),/registration changed/);
assert.deepEqual(routing.trainedCharacters.map(item=>item.id),['ali','hashir','nadeem']);
for(const item of routing.trainedCharacters){assert.match(item.artifactVersion,/^[a-f0-9]{64}$/);assert.match(item.referenceSha256,/^[a-f0-9]{64}$/);assert.equal(item.refinement,'dev-character-distilled-lora-x2');}

class StudioError extends Error { constructor(message,status=400){super(message);this.status=status;} }
const env = {STUDIO_LTX_URL:'https://legacy.example',STUDIO_LTX_DISTILLED_URL:'https://standard.example',STUDIO_LTX_TRAINED_FIXTURE_PERSON_URL:'https://trained.example',STUDIO_LTX_TOKEN:'mock-token'};
const trainedHealth = {...health,generation_workflow:'dev-character',transformer:'dev',active_character_lora:true,refinement:registered.refinement,trained_character_id:registered.id,character_artifact_id:registered.artifactId,character_artifact_version:registered.artifactVersion};
let healthOverride, posts = [], reads = [];
const ltx = loadTs('lib/studio/ltx.ts', {
  './store':{StudioError},
  '@/lib/env':{getEnvValue:names=>names.map(name=>env[name]).find(Boolean)||''},
  '@/lib/film/character-generation':{...routing,resolveVideoGeneration:(characters,ids)=>routing.resolveVideoGeneration(characters,ids,registry)},
  fetch:async(url,options)=>{
    if(url.endsWith('/health'))return Response.json(healthOverride || (url.startsWith('https://trained.example') ? trainedHealth : health));
    if(options.method==='POST'){posts.push({url,body:JSON.parse(options.body)});return Response.json({id:'provider-'+posts.length});}
    reads.push(url);return Response.json({status:'error',error:'retained failure'});
  },
});
const input = {prompt:'Fixture only',identity:[],continuityKey:'fixture',seconds:5};
(async()=>{
  const a = await ltx.startLtxVideo(input);
  const b = await ltx.startLtxVideo({...input,identity:[{characterId:'trained',generation:trained.generation}],generationRoute:route});
  const c = await ltx.startLtxVideo(input);
  assert.deepEqual(posts.map(p=>p.url),['https://standard.example/jobs','https://trained.example/jobs','https://standard.example/jobs']);
  for(const p of posts){assert.equal(p.body.num_frames,121);assert.equal(p.body.width,1024);assert.equal(p.body.height,576);assert(!('lora_path' in p.body));assert(!('workflow' in p.body),'Existing verified body schema only');}
  assert.equal(b.generationRoute.characters[0].artifactId,registered.artifactId);
  assert.deepEqual(a.generationRoute,c.generationRoute);
  await ltx.pollLtxVideo('w','s',b);assert.equal(reads.pop(),'https://trained.example/jobs/provider-2');assert.equal(b.error,'retained failure');
  await ltx.pollLtxVideo('w','s',{providerId:'historic',kind:'video',status:'queued'});assert.equal(reads.pop(),'https://legacy.example/jobs/historic','Historical recovery retains its original default endpoint');
  await assert.rejects(()=>ltx.startLtxVideo({...input,generationRoute:route}),/requirements changed/);
  for(const badHealth of [{...health,generation_workflow:'dev-character',transformer:'dev'}, {...health,active_character_lora:true},{...health,max_video_frames:97}]){
    healthOverride=badHealth;await assert.rejects(()=>ltx.startLtxVideo(input),/No generation was submitted|no generation was submitted/);
  }
  healthOverride={...trainedHealth,character_artifact_id:'wrong'};
  await assert.rejects(()=>ltx.startLtxVideo({...input,identity:[{characterId:'trained',generation:trained.generation}]}),/does not match/);
  const digestRoute={...route,characters:[{...route.characters[0],artifactVersion:'a'.repeat(64)}]};
  healthOverride={...trainedHealth,character_artifact_version:'a'.repeat(64),character_artifact_sha256:'b'.repeat(64),character_artifact_verified:true,character_lora_cached:true};
  await assert.rejects(()=>ltx.assertLtxGenerationHealth(digestRoute,121),/checksum/);
  healthOverride.character_artifact_sha256='a'.repeat(64);await ltx.assertLtxGenerationHealth(digestRoute,121);
  healthOverride.active_character_lora=false;await assert.rejects(()=>ltx.assertLtxGenerationHealth(digestRoute,121),/checksum/);
  assert.equal(posts.length,3,'No POST or retry for rejected workflows');
  console.log('PASS: deterministic routing, explicit registry binding, off-screen cast, unsupported combinations, health gating, artifact mismatch, unchanged payload schema, endpoint isolation, historical polling and no retries. All providers mocked.');
})().catch(error=>{console.error(error);process.exitCode=1});
