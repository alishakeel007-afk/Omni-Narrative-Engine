const assert = require('node:assert/strict');
const {
  loadTs
} = require('../scripts/test-studio.cjs');
class StudioError extends Error {
  constructor(m, s = 400) {
    super(m);
    this.status = s;
  }
}
;
const {
  normalizeStudioState
} = loadTs('types/studio.ts');
const shot = id => ({
  id,
  sceneId: 's',
  visualAction: 'Action',
  dialogueIds: [],
  characterIds: [],
  expectedSeconds: 5,
  camera: 'Wide',
  wardrobe: {},
  referenceIds: []
});
const take = id => ({
  id,
  sceneId: 's',
  shotId: id === 'a' ? 'p1' : 'p2',
  status: 'complete',
  assetId: id,
  assetUrl: 'https://storage.example/' + id,
  duration: 5,
  prompt: '',
  createdAt: 'now',
  fingerprint: 'f',
  wardrobe: {},
  identityRevisions: []
});
let saved = normalizeStudioState({
  revision: 0,
  title: 'Film',
  scenes: [{
    id: 's',
    title: 'Room',
    description: 'Room',
    characterIds: [],
    dialogues: [],
    takes: [],
    plannedShots: [shot('p1'), shot('p2')]
  }],
  characters: [],
  messages: [],
  timeline: [],
  clips: [],
  shotVideoTakes: [take('a'), take('b')],
  selectedShotVideos: {
    '["s","p1"]': 'a',
    '["s","p2"]': 'b'
  }
});
let user = {
    id: 'owner'
  },
  invalid = false;
const store = {
  StudioError,
  loadStudio: async u => {
    if (u !== 'owner') throw new StudioError('Not found', 404);
    return {
      project: {
        id: 'w',
        userId: u
      },
      state: structuredClone(saved)
    };
  },
  saveStudio: async (loaded, state) => {
    if (saved.revision !== loaded.state.revision) throw new StudioError('Conflict', 409);
    saved = {
      ...state,
      revision: saved.revision + 1
    };
    return saved;
  }
};
process.env.NEXT_PUBLIC_SUPABASE_URL='https://demo.supabase.co';
const route = loadTs('app/api/studio/[id]/route.ts', {
  '@/lib/studio/ltx': {mediaSource:url=>({url,headers:{}})},
  fetch:async()=>new Response('video',{headers:{'content-type':'video/mp4'}}),
  'next/server': {
    NextResponse: {
      json: (body, init) => ({
        status: init?.status || 200,
        json: async () => body
      })
    }
  },
  '@/lib/supabase/server': {
    createClient: async () => ({
      auth: {
        getClaims: async () => ({ data: { claims: user ? { sub: user.id } : null }, error: null }),
        getUser: async () => ({
          data: {
            user
          }
        })
      }
    })
  },
  '@/lib/studio/store': store,
  '@/lib/prisma': {},
  '@/lib/studio/ai': {},
  '@/lib/audio/music-service': {},
  '@/lib/studio/media': {},
  '@/lib/studio/continuity': {},
  '@/lib/film/ai': {},
  '@/lib/studio/shot-video-asset': {
    verifyShotVideoAsset: async () => {
      if (invalid) throw new StudioError('Unavailable', 404);
    }
  }
});
const post = body => route.POST({
  json: async () => body
}, {
  params: Promise.resolve({
    id: 'w'
  })
});
(async () => {
  const sharp = require('sharp');
  const image = await sharp({create:{width:80,height:100,channels:3,background:'blue'}}).png().toBuffer();
  const character={id:'c',name:'Ada',appearance:'Dark hair',locked:true,referenceId:'r',generation:{source:'ai'}};
  const planned={id:'p',sceneId:'s',promptRecipe:'film-bible-9',requirementsRevision:'v1:previous-derived-marker',startingFrame:'Ada sits at a table.',visualAction:'Ada lifts the cup.',camera:'Medium shot',characterIds:['c'],dialogueIds:['d'],wardrobe:{},referenceIds:[],expectedSeconds:5};
  const scene={id:'s',title:'Room',description:'Ada sits at a table',visualAction:'Ada lifts the cup',characterIds:['c'],dialogues:[{id:'d',character:'Ada',text:'Hello there.'}],direction:{location:'Room',timeOfDay:'night',lighting:'warm lamplight'},takes:[],plannedShots:[planned]};
  saved=normalizeStudioState({revision:0,title:'Film',characters:[character],scenes:[scene],messages:[],timeline:[],clips:[],edits:{}});
  const prep=loadTs('lib/studio/shot-request.ts',{'./store':{loadStudio:async()=>({state:saved}),referenceData:async()=>({data:image.toString('base64'),mimeType:'image/png'})},'./ingredients-provider':{assertIngredientsHealth:async()=>({configuration:undefined}),resolveIngredientsProfile:value=>value||'legacy-768x448',getIngredientsProfileDimensions:profile=>profile==='native-1280x704'?{width:1280,height:704}:{width:768,height:448}},'@/lib/env':{getEnvValue:()=> 'a'.repeat(64)}});
  const result=await prep.prepareIngredientsShotVideo({userId:'owner',workspaceId:'w',sceneId:'s',shotId:'p',expectedRevision:0,seed:1191642291});
  const take={id:'ingredient',sceneId:'s',shotId:'p',conditioningMode:'ingredients',provider:'modal-ingredients',status:'complete',assetId:'asset',assetUrl:'https://demo.supabase.co/storage/v1/object/public/generated-videos/studio/w/s/asset.mp4',fingerprint:result.fingerprint,generationRoute:result.request.generationRoute,ingredients:result.provenance.ingredients,identityRevisions:result.provenance.identityRevisions,wardrobe:result.provenance.wardrobe,expectedIdentities:result.request.identity,requestedFrames:121,intendedSeconds:5,duration:5,prompt:result.request.prompt,recipeVersion:'film-bible-9',createdAt:'now'};
  saved.shotVideoTakes=[take,{...take,id:'alternative',assetId:'asset2',assetUrl:'https://demo.supabase.co/storage/v1/object/public/generated-videos/studio/w/s/asset2.mp4'}];saved.selectedShotVideos={};
  const {shotVideoCurrent}=loadTs('lib/studio/shot-video-state.ts');assert(shotVideoCurrent(saved,take));assert.equal(take.ingredients.baseRevision,'49b093a39c19169a8a81721dcc541e07e945232f');assert.equal(take.ingredients.adapterSha256,'a'.repeat(64));assert.equal(take.ingredients.adapterRevision,'e7ab724d46630b9f8b974c7ed807826ab040f4e6');assert.match(take.ingredients.sheetFingerprint,/^[a-f0-9]{64}$/);assert.equal(take.ingredients.referenceId,'r');assert.equal(take.ingredients.seed,1191642291);assert.equal(take.requestedFrames,121);
  const changedSeed=structuredClone(take);changedSeed.ingredients.seed=1191642292;assert(!shotVideoCurrent(saved,changedSeed),'A take with a different recorded seed must not retain the old fingerprint.');
  const unrelated=structuredClone(saved);unrelated.title='Different title';unrelated.scenes[0].plannedShots[0].requirementsRevision='v1:new-derived-marker';unrelated.premise='Unrelated premise edit';unrelated.scenes[0].description='Different narrative note';unrelated.scenes[0].visualAction='Different narrative note';unrelated.messages=[{text:'Unrelated note'}];assert(shotVideoCurrent(unrelated,take));
  const unrelatedWardrobe=structuredClone(saved);unrelatedWardrobe.scenes.push({id:'other',title:'Other',description:'Other',visualAction:'Other',characterIds:[],dialogues:[],takes:[],direction:{wardrobe:{someone:'red'}}});assert(shotVideoCurrent(unrelatedWardrobe,take),'Unrelated other-scene wardrobe must not invalidate the take');
  const unrelatedCast=structuredClone(saved);unrelatedCast.scenes[0].direction.wardrobe={someone:'green'};assert(shotVideoCurrent(unrelatedCast,take),'Unrelated cast wardrobe must not invalidate the take');
  process.env.STUDIO_VIDEO_GENERATION_MODE='storyboard';assert(shotVideoCurrent(saved,take));delete process.env.STUDIO_VIDEO_GENERATION_MODE;
  const referenceChange=structuredClone(saved);referenceChange.characters[0].referenceId='new-reference';assert(!shotVideoCurrent(referenceChange,take));
  const shotChange=structuredClone(saved);shotChange.scenes[0].plannedShots[0].camera='Close';assert(!shotVideoCurrent(shotChange,take));
  {const res=await post({action:'shotVideoSelection',sceneId:'s',shotId:'p',takeId:'ingredient',expectedRevision:saved.revision});if(res.status!==200) console.error(await res.json());assert.equal(res.status,200);}
  assert.equal((await post({action:'shotTimeline',operation:'append',sceneId:'s',shotId:'p',expectedRevision:saved.revision})).status,200);
  assert.equal(saved.clips[0].sourceTakeId,'ingredient');
  saved.clips[0].sourceIn=.5;saved.clips[0].sourceOut=4;saved.clips[0].clipVolume=.8;saved.clips[0].texts=[{text:'Gate 42',start:0,end:1,x:.5,y:.8,size:32,color:'#ffffff'}];
  const {plannedCaptionCues,plannedCaptionOverlays}=loadTs('lib/film/planned-captions.ts');const captions=plannedCaptionCues(saved.scenes[0],saved.scenes[0].plannedShots[0],5);assert.equal(captions.cues[0].text,'Hello there.');assert.equal(plannedCaptionOverlays(captions.cues,saved.clips[0])[0].text,'Hello there.');
  const {renderClips}=loadTs('lib/film/edit.ts');const output=renderClips(saved,saved.clips);assert.equal(output[0].start,.5);assert.equal(output[0].end,4);assert.equal(output[0].volume,.8);assert.equal(output[0].texts[0].text,'Gate 42');
  assert.equal((await post({action:'shotVideoSelection',sceneId:'s',shotId:'p',takeId:'alternative',expectedRevision:saved.revision})).status,200);
  assert.equal((await post({action:'shotTimeline',operation:'relink',clipId:saved.clips[0].id,expectedRevision:saved.revision})).status,200);assert.equal(saved.clips[0].sourceTakeId,'alternative');assert.equal(saved.clips[0].sourceIn,.5);assert.equal(saved.clips[0].texts[0].text,'Gate 42');
  let exportRequest;
  const render=loadTs('app/api/studio/[id]/render/route.ts',{'next/server':{NextResponse:{json:(body,init)=>Response.json(body,init)}},'@/lib/supabase/server':{createClient:async()=>({auth:{getClaims:async()=>({data:{claims:{sub:'owner'}}}),getUser:async()=>({data:{user:{id:'owner'}}})}})},'@/lib/studio/store':store,'@/lib/studio/shot-video-asset':{verifyShotVideoAsset:async()=>{}},'@/lib/studio/ltx':{exportSourceUrl:async u=>u,ltxRequest:async(_path,body)=>{exportRequest=body;return Response.json({id:require('node:crypto').randomUUID()})}}});
  const response=await render.POST(new Request('http://localhost/render',{method:'POST',body:JSON.stringify({requestId:require('node:crypto').randomUUID()})}),{params:Promise.resolve({id:'w'})});assert.equal(response.status,202);assert.equal(exportRequest.clips[0].texts[0].text,'Gate 42');assert.equal(exportRequest.clips[0].volume,.8);
  console.log('PASS: Ingredients provenance, freshness, selection, timeline, trim, text overlay, relinking and export.');
})().catch(e=>{console.error(e);process.exitCode=1});
