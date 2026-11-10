const assert = require("node:assert/strict");
const { loadTs } = require("../scripts/test-studio.cjs");
class StudioError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }

(async () => {
  const types = loadTs("types/studio.ts");
  const { filmProgress, SETUP_DECISIONS } = loadTs("lib/film/progress.ts");
  const { buildFilmPrompt } = loadTs("lib/film/prompt.ts");
  const { sceneSpeechFit } = loadTs("lib/film/dialogue.ts");
  const identity = loadTs("lib/studio/identity.ts");
  let state = types.normalizeStudioState({});
  assert.equal(filmProgress(state).percent, 0);
  state.premise = "Two partners bring their first shared story to life.";
  let percent = filmProgress(state).percent;
  assert.ok(percent > 0 && percent < 15, "An idea is one setup milestone");
  for (const id of SETUP_DECISIONS.filter(id => id !== "idea")) {
    state.completedDecisions = [...(state.completedDecisions ?? []), `setup:${id}`];
    const next = filmProgress(state).percent;
    assert.ok(next > percent, `${id} earns its own progress`); percent = next;
  }
  assert.equal(percent, 15);
  state.characters = [{id:"a",name:"Ali",appearance:"Short dark hair and glasses.",locked:false}, {id:"b",name:"Bilal",appearance:"Curly hair and a beard.",locked:false}];
  state.scenes = [{id:"s",title:"The idea",description:"Ali and Bilal sit together at a desk with one laptop.",characterIds:["a","b"],dialogues:[],takes:[],direction:{}}];
  percent = filmProgress(state).percent;
  assert.ok(percent > 15 && percent < 30, "Building a script does not complete the entire 30% script stage");
  state.completedDecisions.push("script:s:location");
  assert.ok(filmProgress(state).percent > percent, "Leaving an optional decision open also completes that decision");
  percent = filmProgress(state).percent;
  state.scenes[0].direction.wardrobe = {a:"red shirt",b:"blue jacket"};
  assert.ok(filmProgress(state).percent > percent, "Saved per-person wardrobe advances progress");
  percent = filmProgress(state).percent;
  for (const phase of ["prepare", "submitting", "poll", "review", "publish"]) {
    const next = filmProgress(state,[{id:"job",sceneId:"s",kind:"video",status:"running",phase}]).percent;
    assert.ok(next > percent, `${phase} advances progress using a real worker milestone`);percent=next;
  }
  assert.ok(percent<100,"An active render never counts as a finished export");
  const route = loadTs("app/api/studio/[id]/route.ts", {
    "@/lib/supabase/server":{createClient:async()=>({auth:{getClaims:async()=>({data:{claims:{sub:"owner"}},error:null})}})},
    "@/lib/prisma":{prisma:{}},
    "@/lib/studio/store":{StudioError,loadStudio:async()=>({project:{id:"workspace",userId:"owner"},state:structuredClone(state)}),saveStudio:async(_loaded,next)=>{state=structuredClone(next);return state}},
  });
  const post = body => route.POST(new Request("https://app.test/api/studio/workspace",{method:"POST",body:JSON.stringify(body)}),{params:Promise.resolve({id:"workspace"})});
  const dialogue = operation => post({action:"dialogue",sceneId:"s",operation});
  assert.equal((await dialogue({kind:"add",speakerIds:["a","b"],text:"Let us begin."})).status,200);
  let line = state.scenes[0].dialogues[0];
  assert.deepEqual(line.speakerIds,["a","b"]);assert.equal(line.character,"Ali & Bilal");
  assert.equal(sceneSpeechFit(state.scenes[0],"en",5).lines,1,"A group line is spoken once");
  assert.equal(sceneSpeechFit(state.scenes[0],"en",5).estimatedSeconds,3/2.6,"Unison does not double the time budget");
  const prompt = buildFilmPrompt({state,scene:state.scenes[0],language:"en",clipSeconds:5});
  assert.match(prompt,/Ali.*Bilal.*say the SAME line together, simultaneously in unison/);
  assert.match(prompt,/"Let us begin\."/);assert.match(prompt,/2 DISTINCT people/);
  assert.equal((await dialogue({kind:"update",dialogueId:line.id,speakerIds:["a","a"]})).status,400);
  assert.equal((await dialogue({kind:"update",dialogueId:line.id,speakerIds:["unknown"]})).status,400);
  assert.equal((await dialogue({kind:"update",dialogueId:line.id,speakerIds:[]})).status,400);
  assert.equal((await post({action:"scenePatch",sceneId:"s",patch:{characterIds:["a"]}})).status,400,"A group speaker cannot be silently dropped from the cast");
  const before = identity.sceneRequirements(state,state.scenes[0]);
  assert.equal((await dialogue({kind:"update",dialogueId:line.id,speakerIds:["a"]})).status,200);
  assert.notEqual(identity.sceneRequirements(state,state.scenes[0]),before,"Speaker changes invalidate generated speech");
  assert.equal((await dialogue({kind:"update",dialogueId:line.id,speakerIds:["a","b"]})).status,200);
  assert.equal((await post({action:"character",characterId:"b",name:"Hamza",appearance:state.characters[1].appearance,locked:false})).status,200);
  assert.equal(state.scenes[0].dialogues[0].character,"Ali & Hamza","Renaming preserves both speaker IDs and the visible group label");
  assert.equal((await post({action:"workflow",patch:{completedDecisions:["script:s:dialogue"]}})).status,200);
  assert.ok(state.completedDecisions.includes("script:s:location"),"Concurrent decision saves merge instead of erasing earlier progress");

  state.characters.forEach((person,index)=>{person.locked=true;person.referenceId=`photo-${index}-primary`;person.references=[{id:person.referenceId,label:"Primary"},{id:`photo-${index}-side`,label:"Side"}]});
  const images=[],videos=[];
  const media=loadTs("lib/studio/media.ts",{
    "@/lib/studio/scripted-speech": { prepareScriptedSpeech: async () => [] },
    "@/lib/studio/store":{StudioError},
    "@/lib/studio/image-backend":{imageBackend:()=>({cloudflare:true,selfHosted:false,referenceLimit:4})},
    "@/lib/studio/cloudflare":{startCloudflareImage:async(_id,request)=>{images.push(request);return {id:"image",kind:"image",status:"complete",url:"https://demo.supabase.co/frame.png",prompt:request.prompt,identity:request.identity}}},
    "@/lib/studio/ltx":{nativeVideoEnabled:()=>true,startLtxVideo:async input=>{videos.push(input);return {id:"video",kind:"video",status:"queued"}}},
  });
  const image = await media.startMedia(state,"workspace","s","image",false,{instructions:"Show both partners sitting at the laptop."});
  assert.deepEqual(images[0].referenceIds,["photo-0-primary","photo-1-primary"],"Multi-person composition uses one clear primary photo per person");
  assert.match(images[0].prompt,/2 DISTINCT people/);assert.match(images[0].prompt,/Ali wears red shirt/);assert.match(images[0].prompt,/Hamza wears blue jacket/);
  assert.equal(image.sceneCast.length,2);assert.equal(image.continuity.status,"pending");
  assert.equal(images[0].identity[0].sceneWardrobe,"red shirt");assert.equal(images[0].identity[1].sceneWardrobe,"blue jacket");
  await media.startMedia(state,"workspace","s","video",true);
  assert.equal(videos[0].imageUrl,undefined);assert.deepEqual(videos[0].identity,[]);
  assert.equal(videos[0].conditioningMode,"text");assert.equal(videos[0].sceneCast.length,2);
  assert.equal(images.length,1,"Text-only video does not secretly buy an image");
  await media.startMedia(state,"workspace","s","image",false,{requestId:"render-A"});
  await media.startMedia(state,"workspace","s","image",false,{requestId:"render-B"});
  assert.notEqual(images[1].variation,images[2].variation,"Deleting an old take cannot reset new requests to the same image seed");
  await media.startMedia(state,"workspace","s","image",false,{requestId:"render-A"});
  assert.equal(images[1].variation,images[3].variation,"Retries keep the same saved request seed");

  let observed=["a"],count=1,wardrobeMismatch=false;
  const review = loadTs("lib/studio/continuity.ts",{
    "@/lib/env":{getEnvValue:()=>"https://demo.supabase.co"},
    "@/lib/studio/ltx":{mediaSource:url=>({url,headers:{}})},
    "@/lib/studio/store":{StudioError,referenceData:async()=>({data:Buffer.from("reference").toString("base64"),mimeType:"image/png"})},
    fetch:async()=>new Response("image bytes",{headers:{"content-type":"image/png"}}),
    "@/lib/studio/ai":{askModel:async text=>{
      assert.match(text,/One visible person cannot satisfy two IDs/);assert.match(text,/clothing transferred between people is a mismatch/);
      return {checks:state.characters.map(person=>({characterId:person.id,verdict:wardrobeMismatch&&person.id==="b"?"mismatch":"match",notes:"Observed each person's outfit."})),
        sceneCheck:{verdict:"match",notes:"At the desk.",visibleCastIds:observed,visibleCastCount:count}};
    }},
  });
  const reviewed = await review.reviewTake("workspace",image,state.scenes[0]);
  assert.equal(reviewed.status,"failed","One person cannot pass a two-person scene even if the model says match");
  assert.match(reviewed.sceneCheck.notes,/Expected 2 distinct cast members/);
  observed=["a","b"];count=2;
  assert.equal((await review.reviewTake("workspace",image,state.scenes[0])).status,"passed");
  wardrobeMismatch=true;assert.equal((await review.reviewTake("workspace",image,state.scenes[0])).status,"failed","Clothing swaps fail review");
  wardrobeMismatch=false;observed=["a","a"];
  assert.equal((await review.reviewTake("workspace",image,state.scenes[0])).status,"failed","A duplicate person cannot satisfy both roles");
  console.log("PASS: incremental saved decisions, group speaker editing and rename/cast guards, unison timing and prompts, primary photo bindings, separate wardrobes, cast-count review, clothing swaps, and text-only video without image spend. No provider calls.");
})().catch(error=>{console.error(error);process.exitCode=1});
