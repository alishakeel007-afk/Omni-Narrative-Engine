const assert = require('node:assert/strict');
const { loadTs } = require('../scripts/test-studio.cjs');
const { createHash } = require('node:crypto');
const { storyboardRequirements, storyboardApprovalCurrent } = loadTs('lib/studio/storyboard-approval.ts');
const { shotVideoCurrent } = loadTs('lib/studio/shot-video-state.ts');
const { buildShotPrompt } = loadTs('lib/film/shot-prompt.ts');
const { storyboardStaleReasons } = loadTs('lib/film/freshness-explanation.ts');
const { sceneBatchEligibility } = loadTs('lib/film/batch-eligibility.ts');
const { clipFrames } = loadTs('lib/film/duration.ts');

const character = { id:'c',name:'Adam',appearance:'Dark hair',locked:true,referenceId:'r',references:[{id:'r',label:'Primary'}] };
const shot = { id:'p',sceneId:'s',visualAction:'Adam opens the watch',camera:'Close-up',characterIds:['c'],dialogueIds:[],expectedSeconds:5,wardrobe:{},referenceIds:[],promptRecipe:'film-bible-4' };
const scene = { id:'s',title:'Shop',description:'Inside the shop',visualAction:'Inside the shop',characterIds:['c'],dialogues:[],takes:[],plannedShots:[shot],direction:{location:'Antique shop',lighting:'Soft'} };
const state = { scenes:[scene],characters:[character],world:'Antique shop',premise:'A watch',selectedStoryboards:{'["s","p"]':'b'} };
const built = buildShotPrompt({state,scene,shot,provider:'cloudflare',kind:'image'});
const fingerprint = storyboardRequirements(state,scene,shot).fingerprint;
const board = {id:'b',sceneId:'s',shotId:'p',status:'complete',assetId:'a',assetUrl:'asset',fingerprint,approvedFingerprint:fingerprint,approvedAt:'now',prompt:built.prompt,referenceIds:built.selection.referenceIds,identityRevisions:built.provenance.identityRevisions,recipeVersion:'film-bible-4'};
state.storyboards=[board];
const currentBoard = () => storyboardApprovalCurrent({state,scene,shot,storyboard:board,approval:{storyboardId:'b',fingerprint:board.approvedFingerprint}});
const videoPrompt = buildShotPrompt({state,scene,shot,provider:'modal-ltx',kind:'video'});
const videoProvenance = {...videoPrompt.provenance,prompt:videoPrompt.prompt,storyboardId:'b',storyboardFingerprint:fingerprint,conditioningAssetIds:['a'],requestedFrames:clipFrames(5)};
const reorderedProvenance = built.provenance.identityRevisions.map(({characterId,key}) => ({key,characterId}));
assert.notEqual(JSON.stringify(reorderedProvenance),JSON.stringify(built.provenance.identityRevisions));
assert.equal(reorderedProvenance[0].characterId,built.provenance.identityRevisions[0].characterId);
assert.equal(reorderedProvenance[0].key,built.provenance.identityRevisions[0].key);
const take = {id:'v',sceneId:'s',shotId:'p',storyboardId:'b',fingerprint:createHash('sha256').update(JSON.stringify(videoProvenance)).digest('hex')};
assert(currentBoard()); assert(shotVideoCurrent(state,take));
const originalRevision = `v1:${createHash('sha256').update(videoPrompt.provenance.requirementsSnapshot).digest('hex')}`;
const savedMarkerTake = {...take, fingerprint:createHash('sha256').update(JSON.stringify({...videoProvenance,savedRequirementsRevision:originalRevision})).digest('hex')};

// No-op fields and derived save marker must not invalidate old media.
shot.startingFrame=''; shot.locationOverride=''; shot.wardrobeResetIds=[];
scene.direction.ambience=''; scene.direction.music=''; scene.direction.wardrobe={c:''}; scene.direction.expression={c:''};
shot.requirementsRevision=`v1:${createHash('sha256').update(videoPrompt.provenance.requirementsSnapshot).digest('hex')}`;
assert(currentBoard()); assert(shotVideoCurrent(state,take));
assert(shotVideoCurrent(state,savedMarkerTake));
const imageBeforeAudio = buildShotPrompt({state,scene,shot,provider:'cloudflare',kind:'image'}).prompt;
scene.direction.music='A slow melody'; assert.equal(buildShotPrompt({state,scene,shot,provider:'cloudflare',kind:'image'}).prompt,imageBeforeAudio,'music is not used by this image prompt'); assert(!currentBoard(), 'populated audio direction remains conservative without the original complete snapshot'); scene.direction.music='';
assert.match(sceneBatchEligibility(state,scene,[],{b:false},{},'storyboard')[0].reason,/already exists/);

shot.promptRecipe='film-bible-5'; assert(!currentBoard()); assert(!shotVideoCurrent(state,take)); assert(!shotVideoCurrent(state,savedMarkerTake)); assert.match(storyboardStaleReasons(state,scene,shot,board).join(' '),/recipe differs/);
shot.promptRecipe='film-bible-4'; scene.direction.location='Street'; assert(!currentBoard()); assert(!shotVideoCurrent(state,take)); assert.match(storyboardStaleReasons(state,scene,shot,board).join(' '),/prompt differs/);
scene.direction.location='Antique shop'; shot.camera='Wide'; assert(!currentBoard()); assert(!shotVideoCurrent(state,take));
shot.camera='Close-up'; character.referenceId='other'; character.references=[{id:'other',label:'Primary'}]; assert(!currentBoard()); assert(!shotVideoCurrent(state,take)); assert.match(storyboardStaleReasons(state,scene,shot,board).join(' '),/reference IDs/);
character.referenceId='r'; character.references=[{id:'r',label:'Primary'}]; assert(currentBoard()); assert(shotVideoCurrent(state,take));
assert.equal(board.approvedFingerprint, fingerprint, 'checks do not rewrite approval');
console.log('PASS: historical image/video, empty fields, derived revision, creative edits, reference edits and stale explanations.');
