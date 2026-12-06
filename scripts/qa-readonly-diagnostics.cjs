// Narrow production read only. No application actions, provider calls or mutations.
require('@next/env').loadEnvConfig(process.cwd(), false);
const fs = require('node:fs');
const { loadTs } = require('./test-studio.cjs');
const { prisma } = loadTs('lib/prisma.ts');
const { databaseErrorDetails } = loadTs('lib/studio/database-error.ts');
const safe = text => String(text || '').replace(/https?:\/\/\S+|Bearer\s+\S+|\beyJ[\w.-]+|[a-f0-9]{8}-[a-f0-9-]{27,}/gi, '[redacted]').slice(0, 1200);
(async () => {
  const results = [];
  for (const title of ['Autonomous Protocol', 'The Final Page']) {
    const rows = await prisma.filmWorkspace.findMany({ where: { title: { equals: title, mode: 'insensitive' } }, select: { id: true, userId: true, revision: true, state: true } });
    if (rows.length !== 1) { results.push({ title, matchingWorkspaces: rows.length, inspected: false }); continue; }
    const row = rows[0], state = row.state;
    const jobs = await prisma.filmSceneJob.findMany({ where: { workspaceId: row.id, userId: row.userId }, orderBy: { createdAt: 'asc' }, select: { status: true, phase: true, kind: true, error: true, snapshot: true, createdAt: true, updatedAt: true, providerTake: true } });
    results.push({ title, revision: row.revision, targetSeconds: state.storyPlan?.targetSeconds, plannedSeconds: (state.scenes || []).flatMap(s => s.plannedShots || []).reduce((n,s) => n+s.expectedSeconds,0), scenes: state.scenes?.length, shots: (state.scenes || []).flatMap(s => s.plannedShots || []).length, approvedStoryboards: state.storyboards?.filter(b=>b.approvedAt).length, flaggedShots: (state.scenes || []).flatMap(s => s.plannedShots || []).filter(s=>s.narrativeReview).length, refinementState: state.storyRefinement ? {status:state.storyRefinement.status,error:safe(state.storyRefinement.error)} : null, revisions: (state.storyRevisions || []).map(r=>({kind:r.kind || 'narrative',status:r.status,createdAt:r.createdAt,changedShots:r.shotChanges?.length || 0})), jobs: jobs.map(j => ({ kind:j.kind,status:j.status,phase:j.phase,error:safe(j.error),intendedSeconds:j.snapshot?.shotVideo?.request?.intendedSeconds,providerSeconds:j.snapshot?.shotVideo?.request?.seconds,hasProviderTake:!!j.providerTake,createdAt:j.createdAt,updatedAt:j.updatedAt })) });
  }
  fs.mkdirSync('deliverables/final-qa', {recursive:true});
  fs.writeFileSync('deliverables/final-qa/read-only-diagnostics.json',JSON.stringify({observedAt:new Date().toISOString(),evidence:'Title-scoped database reads; not authenticated browser acceptance; raw AI responses are not retained here',results},null,2)+'\n');
  console.log(JSON.stringify(results));
})().catch(e=>{console.error(JSON.stringify(databaseErrorDetails(e)));process.exitCode=1;}).finally(()=>prisma.$disconnect());
