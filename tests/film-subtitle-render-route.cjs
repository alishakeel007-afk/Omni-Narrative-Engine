const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {loadTs} = require('../scripts/test-studio.cjs');
class StudioError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }
let state = {
  revision: 1, title: 'Film', timeline: [], edits: {}, characters: [],
  scenes: [{id:'s', title:'Lab', description:'Lab', takes:[], characterIds:[],
    dialogues:[{id:'d',character:'Alex',text:'We still have time.'}],
    plannedShots:[{id:'p',sceneId:'s',dialogueIds:['d'],characterIds:[],expectedSeconds:4}]}],
  clips:[{id:'c',sceneId:'s',shotId:'p',sourceTakeId:'v',sourceIn:.25,sourceOut:4,clipVolume:.6}],
  shotVideoTakes:[{id:'v',sceneId:'s',shotId:'p',status:'complete',assetId:'a',assetUrl:'https://demo.supabase.co/seven.mp4',duration:7}],
  selectedShotVideos:{'["s","p"]':'v'},
};
let submitted, calls = 0;
const route = loadTs('app/api/studio/[id]/render/route.ts', {
  'next/server':{NextResponse:{json:(body,init)=>Response.json(body,init)}},
  '@/lib/studio/auth':{requireStudioUser:async()=>({id:'owner'})},
  '@/lib/studio/store':{StudioError,
    loadStudio:async()=>({project:{id:'w',userId:'owner'},state:structuredClone(state)}),
    saveStudio:async(loaded,next)=>{assert.equal(loaded.state.revision,state.revision);state={...next,revision:next.revision+1};return state;}},
  '@/lib/studio/shot-video-state':{shotVideoCurrent:()=>true},
  '@/lib/studio/shot-video-asset':{verifyShotVideoAsset:async()=>{}},
  '@/lib/studio/ltx':{exportSourceUrl:async url=>url,ltxRequest:async(_path,body)=>{
    calls++; submitted=body; return Response.json({id:randomUUID()});
  }},
});
(async()=>{
  for(const mode of ['with','without']) {
    state.filmSubtitles=mode; state.renderJobs=[];
    const requestId=randomUUID();
    const render=()=>route.POST(new Request('http://localhost/render',{method:'POST',body:JSON.stringify({requestId})}),{params:Promise.resolve({id:'w'})});
    assert.equal((await render()).status,202);
    assert.equal(submitted.clips[0].texts.length,mode==='with'?1:0);
    assert.equal(submitted.clips[0].volume,.6);
    assert.deepEqual([submitted.clips[0].start,submitted.clips[0].end],[.25,4]);
    const count=calls;
    assert.equal((await render()).status,200);
    assert.equal(calls,count,'Duplicate request must reuse the durable export');
  }
  console.log('PASS: saved film subtitle mode reaches immutable export snapshot; native audio/ranges and idempotency preserved. Provider and storage are mocked.');
})().catch(error=>{console.error(error);process.exitCode=1;});
