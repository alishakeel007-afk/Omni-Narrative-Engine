// Offline replay of the adapter's controllable fields. Never contacts a provider.
const assert=require('node:assert/strict');
const sharp=require('sharp');
const{loadTs}=require('../scripts/test-studio.cjs');
class StudioError extends Error{}
const previousCap=process.env.STUDIO_CLIP_MAX_SECONDS;
process.env.STUDIO_CLIP_MAX_SECONDS='20';
(async()=>{
  const png=await sharp({create:{width:1024,height:576,channels:3,background:'blue'}}).png().toBuffer();
  let outgoing,posts=0,gets=0;
  const api=loadTs('lib/studio/ltx.ts',{
    './store':{StudioError},
    '@/lib/env':{getEnvValue:n=>n.map(k=>({STUDIO_LTX_URL:'https://worker.example',STUDIO_LTX_TOKEN:'test-only',NEXT_PUBLIC_SUPABASE_URL:'https://fixture.supabase.co'})[k]).find(Boolean)||''},
    fetch:async(url,options)=>{
      if(String(url).endsWith('/health'))return Response.json(require('./fixtures/ltx-generation-health.cjs'));
      if(String(url).startsWith('https://fixture.supabase.co/'))return new Response(png,{headers:{'content-type':'image/png'}});
      if(options.method==='POST'){posts++;outgoing=JSON.parse(options.body);return new Response(JSON.stringify({id:'saved-provider-id'}),{status:202,headers:{'content-type':'application/json'}});}
      gets++;return new Response(JSON.stringify({status:'error',error:'The worker could not finish this job. Check the Modal logs before retrying.'}),{headers:{'content-type':'application/json'}});
    },
  });
  for(const[seconds,frames]of[[5,121],[9,217]]){
    const take=await api.startLtxVideo({requestId:'offline-fixture-'+seconds,prompt:'Synthetic fixture only',identity:[],seconds,requestedFrames:frames,fps:24,imageUrl:'https://fixture.supabase.co/storage/v1/object/public/generated-images/reference.png'});
    assert.equal(outgoing.num_frames,frames);assert.equal(outgoing.width,1024);assert.equal(outgoing.height,576);assert.equal(outgoing.image_base64,png.toString('base64'));assert.equal(outgoing.fps,undefined,'Engine owns fixed 24fps; no invented HTTP parameter');assert.equal(take.requestedFrames,frames);assert.equal(take.requestedSeconds,seconds);
    await api.pollLtxVideo('w','s',take);assert.equal(take.status,'error');assert.match(take.error,/Check the Modal logs/);
  }
  assert.equal(posts,2,'Only two mocked submissions, no automatic retry');assert.equal(gets,2);
  console.log('PASS: offline adapter 5s/121 and 9s/217 frame payloads, 1024x576, actual image bytes, fixed FPS boundary, preserved terminal provider error and no retry. No network or inference.');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{if(previousCap===undefined)delete process.env.STUDIO_CLIP_MAX_SECONDS;else process.env.STUDIO_CLIP_MAX_SECONDS=previousCap;});
