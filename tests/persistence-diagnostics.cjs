const assert=require('node:assert/strict');
const {loadTs}=require('../scripts/test-studio.cjs');
const {EMPTY_STUDIO}=loadTs('types/studio.ts');
let mode='failure'; let query;
const prisma={filmWorkspace:{updateMany:async value=>{query=value;if(mode==='failure')throw Object.assign(new Error('query read timeout password=SECRET_VALUE'),{code:'ETIMEDOUT'});return {count:mode==='conflict'?0:1}}}};
const {saveStudio}=loadTs('lib/studio/store.ts',{'@/lib/prisma':{prisma}});
const logs=[];const warn=console.warn;console.warn=(...args)=>logs.push(args.join(' '));
(async()=>{try{
 const state={...structuredClone(EMPTY_STUDIO),revision:1,title:'Private story'};const loaded={project:{id:'w',userId:'u'},state};
 await assert.rejects(()=>saveStudio(loaded,state));
 const output=logs.join('\n');assert.match(output,/query_timeout/);assert.match(output,/payloadBytes/);assert.doesNotMatch(output,/SECRET_VALUE|Private story|password=/);
 mode='conflict';await assert.rejects(()=>saveStudio(loaded,state),error=>error.status===409);assert.deepEqual(query.where,{id:'w',userId:'u',revision:1});
 mode='success';assert.equal((await saveStudio(loaded,state)).revision,2);
 console.log('PASS: sanitized write failure diagnostics, payload size and optimistic concurrency conflict.');
}finally{console.warn=warn}})().catch(error=>{console.error(error);process.exitCode=1});
