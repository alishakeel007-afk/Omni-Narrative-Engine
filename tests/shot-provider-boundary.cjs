const assert=require('node:assert/strict');
const sharp=require('sharp');
const {loadTs}=require('../scripts/test-studio.cjs');
class StudioError extends Error { constructor(message,status=400){super(message);this.status=status;} }
(async()=>{
  const image=await sharp({create:{width:64,height:64,channels:3,background:'white'}}).png().toBuffer();
  const refs=[{id:'r1',label:'Primary'},{id:'r2',label:'Second'}];
  const character={id:'c',name:'Ada',appearance:'Dark hair',locked:true,referenceId:'r1',references:refs};
  const shot={id:'p',sceneId:'s',visualAction:'Ada enters',dialogueIds:['d'],characterIds:['c'],expectedSeconds:5,camera:'Wide',wardrobe:{},referenceIds:[]};
  const scene={id:'s',title:'Room',description:'Ada enters',characterIds:['c'],dialogues:[{id:'d',character:'Ada',text:'Hello there.'}],takes:[{id:'t',kind:'image',status:'complete',stored:true,url:'https://storage.example/image.png'}],plannedShots:[shot]};
  const state={title:'Film',premise:'Arrival',world:'Room',characters:[character],scenes:[scene]};
  const store={StudioError,loadStudio:async(user,id)=>{if(user!=='owner'||id!=='w')throw new StudioError('Not found',404);return {state}},referenceData:async(w,id)=>{assert.equal(w,'w');if(!refs.some(r=>r.id===id))throw new StudioError('Not found',404);return {data:image.toString('base64'),mimeType:'image/png'}}};
  const prepare=loadTs('lib/studio/shot-request.ts',{'./store':store,'./ltx':{imageBytes:async()=>image}});
  const flux=await prepare.prepareFluxShot({userId:'owner',workspaceId:'w',sceneId:'s',shotId:'p'});
  let sent=0;
  const cloud=loadTs('lib/studio/cloudflare.ts',{'./store':store,'@/lib/env':{getEnvValue:n=>({CLOUDFLARE_ACCOUNT_ID:'a'.repeat(32),CLOUDFLARE_API_TOKEN:'token'})[n[0]]||''},'@/lib/supabase-storage':{uploadToSupabaseStorage:async()=>({publicUrl:'https://storage.example/result.png'})},fetch:async(_url,init)=>{sent++;assert.ok(init.body.get('input_image_0'));assert.ok(init.body.get('input_image_1'));assert.match(init.body.get('prompt'),/image 0 = Ada/);return new Response(JSON.stringify({result:{image:image.toString('base64')}}),{headers:{'content-type':'application/json'}})}});
  await cloud.startCloudflareImage('w',flux.request); assert.equal(sent,1); assert.equal(flux.provenance.status,'planned');
  const prepared=await prepare.prepareLtxShot({userId:'owner',workspaceId:'w',sceneId:'s',shotId:'p',startingImageTakeId:'t'});
  let body;
  const ltx=loadTs('lib/studio/ltx.ts',{'./store':store,'@/lib/env':{getEnvValue:n=>n.map(k=>({STUDIO_LTX_URL:'https://worker.example',STUDIO_LTX_TOKEN:'token',NEXT_PUBLIC_SUPABASE_URL:'https://storage.example'})[k]).find(Boolean)||''},fetch:async(url,init)=>{if(url.endsWith('/health'))return Response.json(require('./fixtures/ltx-generation-health.cjs'));if(url==='https://storage.example/image.png')return new Response(image,{headers:{'content-type':'image/png'}});body=JSON.parse(init.body);return new Response(JSON.stringify({id:'job'}),{headers:{'content-type':'application/json'}})}});
  const take=await ltx.startLtxVideo(prepared.request); assert.match(body.prompt,/Hello there\./);assert.equal(body.num_frames,121);assert.ok(body.image_base64);assert.equal(take.nativeAudio,true);
  const imageFree=await ltx.startLtxVideo({...prepared.request,imageUrl:undefined});assert.equal(Object.hasOwn(body,'image_base64'),false);assert.equal(body.num_frames,121);assert.equal(imageFree.nativeAudio,true);
  await assert.rejects(()=>prepare.prepareLtxShot({userId:'other',workspaceId:'w',sceneId:'s',shotId:'p',startingImageTakeId:'t'}),/Not found/);
  console.log('PASS: mocked shot preparation through FLUX and LTX adapters.');
})().catch(error=>{console.error(error);process.exitCode=1});
