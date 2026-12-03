const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { loadTs } = require('../scripts/test-studio.cjs');
class StudioError extends Error { constructor(message, status=400) { super(message); this.status=status; } }

(async()=>{
  let job, remote='queued', cancelFailure=false, publications=0, released=0, preparationStop=false, pollRace=false, leaseToken='lease';
  const calls=[];
  const input={requestId:randomUUID(),prompt:'Ali speaks.',identity:[],continuityKey:'same',seconds:5};
  const fresh=(extra={})=>({id:input.requestId,userId:'owner',workspaceId:'workspace',sceneId:'scene',threadId:'thread',kind:'video',
    status:'running',phase:'poll',cancelRequested:false,createdAt:new Date(),
    providerTake:{id:'take',providerId:randomUUID(),provider:'modal-ltx',kind:'video',status:'queued',prompt:input.prompt,identity:[]},
    snapshot:{state:{characters:[],messages:[],scenes:[{id:'scene',title:'Scene',takes:[]}]},requirements:'same',plan:false,ltxSubmission:input},...extra});
  const matches=where=>(!where.id||where.id===job.id)&&(!where.userId||where.userId===job.userId)&&
    (!where.workspaceId||where.workspaceId===job.workspaceId)&&
    (!where.status||(typeof where.status==='string'?where.status===job.status:where.status.in.includes(job.status)))&&
    (where.cancelRequested===undefined||where.cancelRequested===job.cancelRequested);
  const prisma={
    $transaction:async fn=>fn(prisma),$queryRaw:async()=>[{token:leaseToken,leaseUntil:new Date(Date.now()+300000)}],
    filmSceneJob:{findFirst:async({where})=>matches(where)?structuredClone(job):null,findUnique:async()=>structuredClone(job),
      findMany:async()=>[structuredClone(job)],
      findUniqueOrThrow:async()=>structuredClone(job),count:async()=>0,
      update:async({data})=>(job={...job,...structuredClone(data)}),
      updateMany:async({where,data})=>{if(!matches(where))return{count:0};job={...job,...structuredClone(data)};return{count:1};}},
    filmSceneSlot:{findFirst:async()=>({id:1,jobId:null}),update:async({data})=>{leaseToken=data.token;return{};},updateMany:async()=>{released++;return{count:1};}},
  };
  const env={STUDIO_VIDEO_BACKEND:'modal-ltx',STUDIO_LTX_URL:'https://worker.test',STUDIO_LTX_TOKEN:'test-only'};
  const mocks={
    '@/lib/prisma':{prisma},'./store':{StudioError,loadStudio:async(user,workspace)=>{
      if(user!=='owner'||workspace!=='workspace')throw new StudioError('Project not found',404);
      return {project:{id:workspace,userId:user},state:structuredClone(job.snapshot.state)};
    }},
    '@/lib/env':{getEnvValue:names=>names.map(name=>env[name]).find(Boolean)||''},
    '@/lib/supabase-storage':{uploadToSupabaseStorage:async()=>({publicUrl:'https://storage.test/take.mp4'})},
    './identity':{sceneRequirements:()=> 'same'},
    fetch:async(url,options={})=>{
      calls.push({url,method:options.method});
      if(url.endsWith('/cancel')){
        if(cancelFailure)return Response.json({detail:'Unavailable'},{status:503});
        return Response.json({id:job.providerTake?.providerId||'accepted-before-stop',status:remote==='complete'?'complete':'cancelled'});
      }
      if(url.endsWith('/file'))return new Response(Buffer.from('0000ftypisom'));
      if(url.includes('/jobs/')){
        if(pollRace)job.status='cancelled';
        return Response.json({id:job.providerTake.providerId,status:remote,has_audio:true,duration:5});
      }
      throw new Error('Stop must never submit another render: '+url);
    },
    setTimeout:callback=>setTimeout(callback,0),
  };
  const api=loadTs('lib/studio/scene-jobs.ts',mocks);
  const worker=loadTs('lib/studio/scene-worker.ts',{...mocks,
    './scene-jobs':{json:value=>JSON.parse(JSON.stringify(value)),publishSceneTake:async()=>{publications++;return true;}},
    './media':{startMedia:async(_state,_workspace,_scene,_kind,_direct,options)=>{
      assert.ok(preparationStop);job.cancelRequested=true;
      await options.onVideoImagePrepared({id:'opening',kind:'image',status:'complete'});
      throw new Error('Stopped preparation must not continue');
    }},
  });
  const run=()=>worker.runSceneJob({slotId:1,token:leaseToken,job:structuredClone(job)});
  job=fresh();
  await assert.rejects(()=>api.changeSceneJob('intruder','workspace',job.id,'cancel'),/Project not found/);
  assert.equal(calls.length,0);
  await api.changeSceneJob('owner','workspace',job.id,'cancel');
  assert.equal(job.status,'cancelled');assert.equal(job.phase,'done');assert.equal(job.providerTake.status,'cancelled');assert.ok(released);
  const afterStop=calls.length;
  await api.changeSceneJob('owner','workspace',job.id,'cancel');
  assert.equal(calls.length,afterStop,'Repeated Stop is idempotent');
  job=fresh();cancelFailure=true;
  await assert.rejects(()=>api.changeSceneJob('owner','workspace',job.id,'cancel'),/Stop could not be confirmed/);
  assert.equal(job.status,'running');assert.equal(job.cancelRequested,true);
  cancelFailure=false;
  await run();
  assert.equal(job.status,'cancelled','Worker retries a saved stop request');
  job=fresh({status:'queued',cancelRequested:true});
  const claim=await worker.acquireSceneJob();
  assert.equal(job.status,'running','Scheduler claims stop requests for provider cleanup instead of silently marking them cancelled');
  await worker.runSceneJob(claim);
  assert.equal(job.status,'cancelled');
  job=fresh({phase:'submitting',providerTake:null});
  await api.changeSceneJob('owner','workspace',job.id,'cancel');
  assert.equal(job.status,'cancelled');assert.ok(calls.at(-1).url.includes('/requests/'));
  job=fresh();remote='cancelled';
  await run();assert.equal(job.status,'cancelled');assert.equal(job.error,null);
  assert.equal(publications,0,'Dashboard cancellation is never published as a completed take');
  job=fresh();remote='complete';
  await api.changeSceneJob('owner','workspace',job.id,'cancel');
  assert.equal(job.status,'running','Completion before Stop keeps its output');
  await run();assert.equal(job.status,'complete');assert.equal(publications,1);assert.ok(job.providerTake.stored);
  job=fresh({phase:'submitting',providerTake:null});
  await api.changeSceneJob('owner','workspace',job.id,'cancel');
  assert.equal(job.providerTake.providerId,'accepted-before-stop');
  await run();assert.equal(job.status,'complete');assert.equal(publications,2,'A completed lost-response job is recovered without resubmission');
  job=fresh({phase:'prepare',providerTake:null});preparationStop=true;remote='queued';
  await run();assert.equal(job.status,'cancelled');assert.equal(job.phase,'done');
  assert.equal(publications,2,'Stop after opening-image preparation prevents video submission/publication');
  job=fresh();remote='complete';pollRace=true;
  await run();assert.equal(job.status,'cancelled');assert.equal(publications,2,'Late polling cannot resurrect a cancelled job');
  assert.equal(calls.filter(call=>call.method==='POST'&&call.url.endsWith('/jobs')).length,0);
  console.log('PASS: owned/idempotent Stop, provider-confirmed cancellation, retry after cancellation outage, request-ID stops, dashboard cancellation, completion races, safe preparation checkpoints, slot release and no replacement GPU submissions. All provider calls mocked.');
})().catch(error=>{console.error(error);process.exitCode=1;});
