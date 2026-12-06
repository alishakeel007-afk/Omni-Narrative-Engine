const assert = require('node:assert/strict');
const {loadTs} = require('../scripts/test-studio.cjs');
class StudioError extends Error { constructor(message,status=400){super(message);this.status=status;} }
(async()=>{
  let reads=0,threadReads=0,checks=0;
  const loaded={project:{id:'workspace',userId:'owner'},state:{}};
  const queue=loadTs('lib/studio/scene-jobs.ts',{
    './store':{StudioError,loadStudio:async(user,id)=>{assert.equal(user,'owner');assert.equal(id,'workspace');return loaded;}},
    './storyboard-spool':{hasRetainedStoryboard:async(w,id,request)=>{checks++;assert.equal(w,'workspace');assert.equal(id,'earlier');assert.equal(request.prompt,'retained');return true;}},
    '@/lib/prisma':{prisma:{$queryRaw:async(strings,...values)=>{
      reads++;assert.deepEqual(values,['workspace','owner']);
      const sql=strings.join('?');
      assert.match(sql,/"workspaceId" = \?/);assert.match(sql,/"userId" = \?/);
      assert.match(sql,/"createdAt" DESC/);assert.match(sql,/LIMIT 300/);
      assert.doesNotMatch(sql,/SELECT\s+\*|"snapshot"\s*,/,'Polling must project metadata, not entire film snapshots');
      return [{id:'later',createdAt:new Date(2000),savedProviderTake:true,hasProviderTake:false,retainedRequest:null},
        {id:'earlier',createdAt:new Date(1000),storyboardShotId:'shot',savedProviderTake:true,hasProviderTake:true,retainedRequest:{prompt:'retained'}}];
    },filmSceneThread:{findMany:async()=>{threadReads++;return [];}}}},
  });
  const result=await queue.listSceneJobs('owner','workspace',loaded,{includeThreads:false});
  assert.equal(threadReads,0);assert.equal(checks,1);assert.deepEqual(result.jobs.map(job=>job.id),['earlier','later']);
  assert.equal(result.jobs[0].hasRetainedOutput,true);assert.equal(result.jobs[1].hasInvalidProviderTake,true);
  for(const job of result.jobs) for(const field of ['snapshot','providerTake','retainedRequest','savedProviderTake']) assert.equal(field in job,false);
  await assert.rejects(()=>queue.listSceneJobs('other','workspace',loaded),error=>error.status===404);
  assert.equal(reads,1,'Authorization is checked before querying private job metadata');
  console.log('PASS: owner-scoped bounded queue metadata, recent/active ordering, private snapshot exclusion and retained-output recovery.');
})().catch(error=>{console.error(error);process.exitCode=1;});
