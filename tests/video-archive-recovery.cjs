const assert = require('node:assert/strict');
const { loadTs } = require('../scripts/test-studio.cjs');
class StudioError extends Error { constructor(message,status=400){super(message);this.status=status;} }
let calls=[], uploads=0, shouldFail=true, uploadFails=false;
const ltx=loadTs('lib/studio/ltx.ts',{
  './store':{StudioError},
  '@/lib/env':{getEnvValue:n=>({STUDIO_LTX_URL:'https://worker.example',STUDIO_LTX_TOKEN:'test'})[n[0]]||''},
  '@/lib/supabase-storage':{assertGeneratedMediaStorage:async()=>({fileSizeLimit:50}),uploadToSupabaseStorage:async input=>{uploads++;assert.equal(input.body.length,40);if(uploadFails)throw new Error('storage unavailable');return {publicUrl:'https://storage.example/take.mp4'}}},
  './video-storage':{probeMp4Duration:async()=>5,fitMp4ToStorage:async(bytes,limit)=>{assert.equal(bytes.length,80);assert.equal(limit,50);if(shouldFail)throw new StudioError('Compression unavailable',503);return Buffer.alloc(40)}},
  fetch:async(url,options)=>{calls.push({url,method:options.method});if(url.endsWith('/file'))return new Response(Buffer.concat([Buffer.from('0000ftyp'),Buffer.alloc(72)]));return Response.json({status:'complete',has_audio:true,duration:5});},
});
(async()=>{const take={providerId:'existing-job',status:'queued'};await assert.rejects(()=>ltx.pollLtxVideo('w','s',take),/Compression unavailable/);assert.equal(uploads,0);shouldFail=false;uploadFails=true;await assert.rejects(()=>ltx.pollLtxVideo('w','s',take),/storage unavailable/);assert.equal(take.stored,undefined);uploadFails=false;await ltx.pollLtxVideo('w','s',take);assert.equal(take.stored,true);assert.equal(uploads,2);assert.equal(calls.filter(c=>c.method==='POST').length,0,'recovery must not submit generation');console.log('PASS: compression and upload failure retry the existing provider job without another generation request.');})().catch(error=>{console.error(error);process.exitCode=1});
