const assert = require("node:assert/strict");
const { loadTs } = require("../scripts/test-studio.cjs");
class StudioError extends Error { constructor(message, status=400) { super(message); this.status=status; } }
(async () => {
  const state = {revision:0,characters:[],scenes:[{id:"s",title:"Room",description:"A room",takes:[],characterIds:[],dialogues:[]}]};
  let job = {id:"j",workspaceId:"w",userId:"owner",sceneId:"s",kind:"video",status:"running",phase:"submitting",providerTake:null,cancelRequested:false,snapshot:{state,requirements:"saved",history:[],plan:false,direct:true}};
  let providerCalls=0;
  const prisma = {$transaction:async run=>run(prisma),$queryRaw:async()=>[{token:"lease",leaseUntil:new Date(Date.now()+60000)}],
    filmSceneJob:{findFirst:async()=>job,update:async({data})=>(job={...job,...data}),updateMany:async({data})=>{job={...job,...data};return {count:1}}},
    filmSceneSlot:{findFirst:async()=>({token:"lease"}),updateMany:async()=>({count:1})}};
  const store={StudioError,loadStudio:async()=>({project:{id:"w",userId:"owner"},state})};
  const worker=loadTs("lib/studio/scene-worker.ts",{"@/lib/prisma":{prisma},"./store":store,"./ltx":{startLtxVideo:async()=>{providerCalls++;throw Error("must not submit")}}});
  await worker.runSceneJob({slotId:1,token:"lease",job});
  assert.equal(job.status,"needs_attention");
  assert.equal(providerCalls,0,"An unknown paid submission must not be reconstructed from an older snapshot");
  const queue=loadTs("lib/studio/scene-jobs.ts",{"@/lib/prisma":{prisma},"./store":store});
  await assert.rejects(()=>queue.changeSceneJob("owner","w","j","retry"),/unconfirmed submission/);
  job={...job,status:"failed",phase:"poll",providerTake:{id:"take",providerId:"accepted",provider:"modal-ltx",kind:"video"}};
  await queue.changeSceneJob("owner","w","j","retry");
  assert.equal(job.status,"queued");
  assert.equal(job.phase,"poll","A confirmed provider result resumes archival without another inference");
  assert.equal(providerCalls,0);
  console.log("PASS: ambiguous submissions stay held; explicit technical retry resumes only confirmed provider work.");
})().catch(error=>{console.error(error);process.exitCode=1;});
