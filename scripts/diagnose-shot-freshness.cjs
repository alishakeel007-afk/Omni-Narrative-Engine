// Read-only, owner-scoped diagnosis of one existing shot. Never writes or submits jobs.
const { loadEnvConfig } = require('@next/env');
const { loadTs } = require('./test-studio.cjs');
const args = process.argv.slice(2);
if ((args.length !== 4 && !(args.length === 5 && args[4] === '--compare-direction')) || !/^\d+$/.test(args[2]) || !/^\d+$/.test(args[3])) {
  console.error('Usage: node scripts/diagnose-shot-freshness.cjs <workspace-id> <owner-id> <scene-number> <shot-number> [--compare-direction]');
  process.exit(1);
}
loadEnvConfig(process.cwd(), false);
const { normalizeStudioState } = loadTs('types/studio.ts');
const { buildShotPrompt } = loadTs('lib/film/shot-prompt.ts');
const { storyboardApprovalCurrent } = loadTs('lib/studio/storyboard-approval.ts');
const { shotVideoCurrent } = loadTs('lib/studio/shot-video-state.ts');
let prisma;

// Emit field names only, never authored content, identity keys, IDs or URLs.
const safeKeys = new Set(['version','shot','scene','story','characters','id','sceneId','visualAction','description','direction','dialogue','premise','world','visualStyle','appearance','referenceId','references','locked','promptRecipe','startingFrame','locationOverride','dialogueIds','characterIds','expectedSeconds','camera','wardrobe','wardrobeResetIds','referenceIds','purpose','shotType','framing','movement','composition','continuity','location','timeOfDay','lighting','props','background','delivery','expression','music','ambience','soundEffects','character','text']);
function changedPaths(before, after, path = '') {
  if (JSON.stringify(before) === JSON.stringify(after)) return [];
  if (Array.isArray(before) && Array.isArray(after)) {
    if (before.length !== after.length) return [`${path} (count/order)`];
    return [...new Set(before.flatMap((value, i) => changedPaths(value, after[i], `${path}[]`)))];
  }
  if (before && after && typeof before === 'object' && typeof after === 'object') {
    return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap(key => changedPaths(before[key], after[key], `${path}${path ? '.' : ''}${safeKeys.has(key) ? key : '*'}`));
  }
  return [path || 'requirements'];
}
function valueState(value) {
  if (value === undefined || value === null) return 'absent';
  if (typeof value === 'string') return value.trim() ? 'populated' : 'empty';
  if (typeof value === 'object' && !Object.keys(value).length) return 'empty';
  return 'populated';
}
function directionChanges(before, after) {
  const keys = ['location','timeOfDay','lighting','props','background','camera','delivery','expression','music','ambience','soundEffects','wardrobe'];
  return keys.flatMap(key => {
    const a = before?.[key], b = after?.[key];
    if (JSON.stringify(a) === JSON.stringify(b)) return [];
    const normalizedEqual = typeof a === 'string' && typeof b === 'string' ? a.trim().replace(/\s+/g,' ') === b.trim().replace(/\s+/g,' ') : valueState(a) !== 'populated' && valueState(b) !== 'populated';
    return [{ field:key, before:valueState(a), after:valueState(b), normalizedEqual }];
  });
}
function identityChanges(before, after) {
  if (!Array.isArray(before) || !Array.isArray(after)) return ['identity provenance unavailable'];
  const changed = new Set();
  if (before.length !== after.length || before.some((item,i) => item.characterId !== after[i]?.characterId)) changed.add('visible character membership or order');
  for (const item of before) {
    const current = after.find(candidate => candidate.characterId === item.characterId);
    if (!current) continue;
    try {
      const a=JSON.parse(item.key), b=JSON.parse(current.key);
      for (const field of ['name','appearance','locked','referenceIds']) if (JSON.stringify(a[field]) !== JSON.stringify(b[field])) changed.add(field);
      const extraKeys = new Set([...Object.keys(a), ...Object.keys(b)].filter(key => !['name','appearance','locked','referenceIds'].includes(key)));
      for (const field of extraKeys) if (JSON.stringify(a[field]) !== JSON.stringify(b[field])) changed.add('other identity key fields');
      if (item.key !== current.key && Object.keys(a).length === Object.keys(b).length && [...new Set([...Object.keys(a),...Object.keys(b)])].every(field => JSON.stringify(a[field]) === JSON.stringify(b[field]))) changed.add('identity key serialization only');
      const itemKeys = new Set([...Object.keys(item), ...Object.keys(current)].filter(key => key !== 'key' && key !== 'characterId'));
      for (const field of itemKeys) if (JSON.stringify(item[field]) !== JSON.stringify(current[field])) changed.add('other provenance fields');
    } catch { changed.add('identity key format unavailable'); }
  }
  if (!changed.size && JSON.stringify(before) !== JSON.stringify(after)) changed.add('provenance serialization only');
  return [...changed];
}
function identitySerialization(before, after) {
  if (!Array.isArray(before) || !Array.isArray(after)) return null;
  return {
    sameLength: before.length === after.length,
    sameCharacterOrder: before.length === after.length && before.every((item, index) => item.characterId === after[index]?.characterId),
    sameKeyStrings: before.length === after.length && before.every((item, index) => item.key === after[index]?.key),
    // Whitelist property names: never print IDs, identity keys or arbitrary fields.
    objectFieldOrders: before.map((item, index) => ({ saved: Object.keys(item).map(key => ['characterId','key'].includes(key) ? key : '*'), current: after[index] ? Object.keys(after[index]).map(key => ['characterId','key'].includes(key) ? key : '*') : [] })),
  };
}
function identitySemanticallyEqual(before, after) {
  if (!Array.isArray(before) || !Array.isArray(after)) return null;
  const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
  try {
    const normalize = items => items.map(item => ({ ...item, key: JSON.parse(item.key) }));
    return JSON.stringify(canonical(normalize(before))) === JSON.stringify(canonical(normalize(after)));
  } catch { return null; }
}

async function main() {
  prisma = loadTs('lib/prisma.ts').prisma;
  const [workspaceId, ownerId, sceneNo, shotNo] = args;
  const workspace = await prisma.filmWorkspace.findFirst({ where:{id:workspaceId,userId:ownerId}, select:{state:true} });
  if (!workspace) throw new Error('Workspace not found for this owner.');
  const state = normalizeStudioState(workspace.state);
  const scene = state.scenes[Number(sceneNo)-1], shot = scene?.plannedShots?.[Number(shotNo)-1];
  if (!scene || !shot) throw new Error('Scene or shot number not found.');
  const key = JSON.stringify([scene.id, shot.id]);
  const board = state.storyboards?.find(item => item.id === state.selectedStoryboards?.[key]);
  if (!board) throw new Error('No selected storyboard for this shot.');
  const job = await prisma.filmSceneJob.findFirst({where:{workspaceId,userId:ownerId,requestId:board.id},select:{snapshot:true}});
  const saved = job?.snapshot?.storyboard?.provenance;
  const current = buildShotPrompt({state,scene,shot,provider:'cloudflare',kind:'image'});
  let changed = ['Original job snapshot unavailable'];
  let direction = null;
  if (typeof saved?.requirementsSnapshot === 'string') {
    try { const previous=JSON.parse(saved.requirementsSnapshot), next=JSON.parse(current.provenance.requirementsSnapshot); changed = [...new Set(changedPaths(previous, next))]; direction = directionChanges(previous.scene?.direction, next.scene?.direction); }
    catch { changed = ['Original requirements snapshot could not be compared']; }
  }
  const take = state.shotVideoTakes?.find(item => item.id === state.selectedShotVideos?.[key]);
  const videoJob = take && await prisma.filmSceneJob.findFirst({where:{workspaceId,userId:ownerId,requestId:take.id},select:{snapshot:true}});
  const videoSaved = videoJob?.snapshot?.shotVideo?.provenance;
  const videoNow = take && buildShotPrompt({state,scene,shot,provider:'modal-ltx',kind:'video'});
  const originalScene = job?.snapshot?.state?.scenes?.find(item => item.id === scene.id);
  console.log(JSON.stringify({scene:Number(sceneNo),shot:Number(shotNo),boardCurrent:storyboardApprovalCurrent({state,scene,shot,storyboard:board,approval:board.approvedFingerprint ? {storyboardId:board.id,fingerprint:board.approvedFingerprint} : undefined}),snapshotAvailable:Boolean(saved),changedRequirementFields:changed,directionChanges:direction,recipeMatches:saved ? saved.recipeVersion === current.provenance.recipeVersion : null,promptMatches:saved ? saved.prompt === current.prompt : null,identityMatches:saved ? JSON.stringify(saved.identityRevisions) === JSON.stringify(current.provenance.identityRevisions) : null,identitySemanticallyEqual:saved ? identitySemanticallyEqual(saved.identityRevisions,current.provenance.identityRevisions) : null,identityChangedComponents:saved ? identityChanges(saved.identityRevisions,current.provenance.identityRevisions) : null,identitySerialization:saved ? identitySerialization(saved.identityRevisions,current.provenance.identityRevisions) : null,referenceSelectionMatches:saved ? JSON.stringify(saved.referenceIds) === JSON.stringify(current.selection.referenceIds) : null,videoSelected:Boolean(take),videoCurrent:take ? shotVideoCurrent(state,take) : null,videoSnapshotAvailable:Boolean(videoSaved),videoRequirementsMatch:videoSaved && videoNow ? videoSaved.requirementsSnapshot === videoNow.provenance.requirementsSnapshot : null,videoSavedRevisionMatches:videoSaved && videoNow ? videoSaved.savedRequirementsRevision === videoNow.provenance.savedRequirementsRevision : null,...(args[4] === '--compare-direction' ? { privateDirectionComparison: originalScene ? { original: originalScene.direction ?? null, current: scene.direction ?? null } : 'Original scene snapshot unavailable' } : {})},null,2));
}
main().catch(() => { console.error('Diagnosis failed. Check owner/workspace IDs, database access and scene/shot numbers; sensitive error details are withheld.'); process.exitCode = 1; }).finally(() => prisma?.$disconnect());
