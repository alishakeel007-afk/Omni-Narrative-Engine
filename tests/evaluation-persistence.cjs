const assert=require('node:assert/strict');
const {loadTs}=require('../scripts/test-studio.cjs');
class StudioError extends Error { constructor(message,status=400){super(message);this.status=status;} }
let state={revision:0,scenes:[{id:'s',plannedShots:[{id:'p'}]}],shotVideoTakes:[{id:'t',sceneId:'s',shotId:'p',status:'complete',assetId:'a',fingerprint:'f',identityRevisions:[],expectedIdentities:[],wardrobe:{}}]};
let writes=0, extracts=0, failReservation=false;
const store={StudioError,loadStudio:async()=>({project:{id:'w',userId:'u'},state:structuredClone(state)}),saveStudio:async(loaded,next)=>{writes++;if(failReservation||writes===2)throw Error('SECRET connection');if(loaded.state.revision!==state.revision)throw new StudioError('Conflict',409);state={...structuredClone(next),revision:state.revision+1};return state},referenceData:async()=>({})};
const api=loadTs('lib/studio/shot-evaluation.ts',{'./store':store,'./evaluation-frames':{extractEvaluationFrames:async()=>{extracts++;return []}},'./ai':{askModel:async()=>{throw Error('must not call provider')}},'./ltx':{imagePayload:async()=>''}});
(async()=>{
  await assert.rejects(()=>api.executeShotEvaluation('u','w','t',0),error=>error.status===503 && /may have completed.*could not be confirmed/.test(error.message));
  assert.equal(extracts,1);assert.equal(state.shotEvaluations[0].status,'processing');
  state.shotEvaluations[0].createdAt='2020-01-01T00:00:00Z';
  const result=await api.executeShotEvaluation('u','w','t',state.revision);
  assert.equal(result.evaluation.status,'processing');assert.equal(extracts,1);assert.equal(writes,2);
  state.shotEvaluations=[];failReservation=true;
  await assert.rejects(()=>api.executeShotEvaluation('u','w','t',state.revision),error=>error.status===503 && /No evaluator was started/.test(error.message));
  assert.equal(extracts,1);
  console.log('PASS: failed reservation and result persistence, long-running unknown outcome and no automatic repeat.');
})().catch(error=>{console.error(error);process.exitCode=1});
