const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {loadTs}=require('../scripts/test-studio.cjs');
const routing=loadTs('lib/film/character-generation.ts');
const fixture={id:'fixture-person',name:'Fixture person',description:'Registry fixture only',previewUrl:'/fixture.png',modelFamily:'ltx-2.5',artifactId:'fixed-artifact',artifactVersion:'fixed-version',refinement:'dev-character-distilled-lora-x2',availability:'ready',endpointKey:'fixture-person'};
const {normalizeStudioState}=loadTs('types/studio.ts');
class StudioError extends Error{constructor(message,status=400){super(message);this.status=status}}
let user={id:'owner'},saved=normalizeStudioState({characters:[],scenes:[],revision:0}),writes=0;
const mocks={
  'next/server':{NextResponse:{json:(body,init)=>Response.json(body,init)}},
  '@/lib/supabase/server':{createClient:async()=>({auth:{getUser:async()=>({data:{user}})}})},
  '@/lib/studio/store':{StudioError,loadStudio:async(owner,id)=>{if(owner!=='owner'||id!=='project')throw new StudioError('Project not found',404);return{project:{id},state:structuredClone(saved)}},saveStudio:async(loaded,state)=>{assert.equal(loaded.state.revision,saved.revision);writes++;return saved={...state,revision:saved.revision+1}}},
  '@/lib/prisma':{prisma:{filmSceneJob:{findFirst:async()=>null}}},
  '@/lib/film/character-generation':{...routing,trainedCharacters:[fixture],registeredCharacter:id=>routing.registeredCharacter(id,[fixture])},
};
const route=loadTs('app/api/studio/[id]/route.ts',mocks);
const library=loadTs('app/api/studio/[id]/trained-characters/route.ts',mocks);
const context={params:Promise.resolve({id:'project'})};
const character={id:randomUUID(),trainedCharacterId:fixture.id,name:fixture.name,appearance:fixture.description,narrativeRole:'Engineer',personality:'',motivation:'',background:'',relationships:'',wardrobeDefault:''};
const save=(characters,expectedRevision=saved.revision)=>route.POST({json:async()=>({action:'workflow',expectedRevision,patch:{setupCharacters:characters}})},context);
(async()=>{
 user=null;assert.equal((await library.GET({},context)).status,401);assert.equal((await save([character])).status,401);
 user={id:'other'};assert.equal((await library.GET({},context)).status,404);
 user={id:'owner'};const listing=await(await library.GET({},context)).json();assert.equal(listing.characters[0].endpointKey,undefined);assert.equal(listing.characters[0].artifactId,fixture.artifactId);
 assert.equal((await save([character],99)).status,409);
 assert.equal((await save([{...character,trainedCharacterId:'invented'}])).status,409);
 assert.equal((await save([{...character,lora_path:'/arbitrary/weights'}])).status,400);
 assert.equal(writes,0);
 assert.equal((await save([character])).status,200);
 assert.deepEqual(saved.characters[0].generation,{source:'trained',characterId:fixture.id,artifactId:fixture.artifactId,artifactVersion:fixture.artifactVersion});
 assert.equal(saved.characters[0].narrativeRole,'Engineer');assert.equal(saved.characters[0].trainedCharacterId,undefined);
 // Omitting association cannot downgrade a trained identity into an ordinary one.
 const {trainedCharacterId,...ordinaryLooking}=character;
 assert.equal((await save([ordinaryLooking])).status,200);assert.equal(saved.characters[0].generation.source,'trained');
 saved.characters[0].locked=true;
 saved.characters[0].generation=Object.fromEntries(Object.entries(saved.characters[0].generation).reverse());
 assert.equal((await save([{...character,appearance:'Replacement identity'}])).status,409);
 assert.equal(saved.characters[0].appearance,fixture.description);
 assert.equal((await save([character])).status,200);
 console.log('PASS: actual library and Setup API auth/ownership, revision checks, strict input, invalid registration rejection, server-resolved artifact association, role persistence and locked identity preservation. In-memory workspace only.');
})().catch(error=>{console.error(error);process.exitCode=1});
