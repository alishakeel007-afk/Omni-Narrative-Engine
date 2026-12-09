const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { loadTs } = require('../scripts/test-studio.cjs');
const routing = loadTs('lib/film/character-generation.ts');
class StudioError extends Error { constructor(message, status=400){super(message);this.status=status;} }
const bytes = Buffer.from('fixture-reference-only');
const entry = {...routing.trainedCharacters[0], referenceSha256:createHash('sha256').update(bytes).digest('hex')};
let user='owner', state={revision:0,characters:[],scenes:[]}, references=[], conflict=false, ambiguous=false, reads=0;
const shared = {
 '@/lib/env':{getEnvValue:names=>names.some(name=>name==='STUDIO_LTX_TRAINED_ALI_URL')?'https://fixture.example':names.includes('STUDIO_LTX_TOKEN')?'fixture-only':''},
 'next/server':{NextResponse:{json:(body,init)=>Response.json(body,init)}},
 '@/lib/studio/auth':{requireStudioUser:async()=>{if(!user)throw new StudioError('Sign in',401);return{id:user}}},
 '@/lib/studio/store':{StudioError,loadStudio:async(owner,id)=>{if(owner!=='owner'||id!=='project')throw new StudioError('Not found',404);return{project:{id,userId:owner},state:structuredClone(state)}},saveStudio:async(_loaded,next)=>{if(conflict)throw new StudioError('Stale',409);if(ambiguous)throw new Error('Acknowledgement lost');state={...next,revision:next.revision+1};return state;}},
 '@/lib/film/character-generation':{...routing,trainedCharacters:[entry],registeredCharacter:id=>routing.registeredCharacter(id,[entry])},
 '@/lib/prisma':{prisma:{filmReference:{create:async({data})=>{references.push(data);return data},deleteMany:async({where})=>{references=references.filter(item=>!where.id.in.includes(item.id));return{count:1}}}}},
 'node:fs/promises':{readFile:async()=>{reads++;return bytes}},
 '@/lib/studio/ltx':{assertLtxGenerationHealth:async route=>{assert.equal(route.endpointKey,'ali');assert.equal(route.workflow,'dev-character')}},
};
const api=loadTs('app/api/studio/[id]/trained-characters/route.ts',shared);
const global=loadTs('app/api/studio/trained-characters/route.ts',shared);
const portrait=loadTs('app/api/studio/trained-characters/[id]/portrait/route.ts',shared);
const context={params:Promise.resolve({id:'project'})};
const post=(overrides={})=>api.POST({json:async()=>({characterId:'ali',name:'Adam',narrativeRole:'Engineer',expectedRevision:state.revision,...overrides})},context);
(async()=>{
 user=null;assert.equal((await global.GET()).status,401);assert.equal((await post()).status,401);assert.equal((await portrait.GET({}, {params:Promise.resolve({id:'ali'})})).status,401);assert.equal(reads,0);
 user='other';assert.equal((await post()).status,404);assert.equal(references.length,0);
 user='owner';const catalog=await(await global.GET()).json();assert.equal(catalog.characters[0].availability,'ready');assert.equal(catalog.characters[0].endpointKey,undefined);assert.equal(catalog.characters[0].referenceSha256,undefined);
 const image=await portrait.GET({}, {params:Promise.resolve({id:'ali'})});assert.equal(image.status,200);assert.equal(image.headers.get('Cache-Control'),'private, max-age=3600, stale-while-revalidate=86400');assert.deepEqual(Buffer.from(await image.arrayBuffer()),bytes);
 assert.equal((await post({expectedRevision:100})).status,409);assert.equal(references.length,0);
 assert.equal((await post({lora_path:'/untrusted'})).status,400);
 assert.equal((await post({characterId:'invented'})).status,409);assert.equal(references.length,0);
 assert.equal((await post()).status,200);assert.equal(state.characters[0].name,'Adam');assert.equal(state.characters[0].narrativeRole,'Engineer');assert.equal(state.characters[0].locked,false);assert.equal(state.characters[0].generation.artifactVersion,entry.artifactVersion);assert.equal(references.length,1);assert.equal(state.characters[0].referenceId,references[0].id);assert.equal(JSON.parse(references[0].content).data,bytes.toString('base64'));
 assert.equal((await post({expectedRevision:0})).status,200);assert.equal(state.characters.length,1);assert.equal(references.length,1,'Replay never adds another copy');
 state={revision:0,characters:[],scenes:[]};references=[];conflict=true;assert.equal((await post()).status,409);assert.equal(references.length,0,'Known failed optimistic publication cleans reference');
 conflict=false;ambiguous=true;assert.equal((await post()).status,503);assert.equal(references.length,1,'Ambiguous publication retains reference');
 const real=loadTs('lib/studio/trained-character-reference.ts',{'@/lib/studio/store':{StudioError},'@/lib/prisma':{prisma:{}}});
 for(const item of routing.trainedCharacters)assert((await real.readTrainedPortrait(item.id)).length>1000,'Shipped reference hash verified');
 console.log('PASS: authenticated catalog/portraits, ownership, immutable association, curated references without paid calls, duplicate replay, revision conflict cleanup, ambiguous-write preservation and real asset hashes.');
})().catch(error=>{console.error(error);process.exitCode=1});
