// Read-only investigation. No inference, workspace writes, uploads, or job submission.
// Captures the real adapter's multipart body through an injected fetch that always stops.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const sharp = require('sharp');
const { loadTs } = require('./test-studio.cjs');
require('@next/env').loadEnvConfig(process.cwd(), false);
const out = path.resolve('deliverables/character-pose-investigation');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const { prisma } = loadTs('lib/prisma.ts');
const { normalizeStudioState } = loadTs('types/studio.ts');
const { buildShotPrompt } = loadTs('lib/film/shot-prompt.ts');
const { databaseErrorDetails } = loadTs('lib/studio/database-error.ts');
const stopped = new Error('Captured; inference forbidden');

async function main() {
  const projects = await prisma.filmWorkspace.findMany({ where: { title: { equals: 'Autonomous Protocol', mode: 'insensitive' } }, select: { id: true, userId: true, state: true, revision: true } });
  assert.equal(projects.length, 1, 'Expected one exact-title workspace; refuse ambiguous selection');
  const project = projects[0];
  const state = normalizeStudioState(project.state);
  const jobs = await prisma.filmSceneJob.findMany({ where: { workspaceId: project.id, userId: project.userId, kind: 'image' }, orderBy: { createdAt: 'asc' }, select: { sceneId: true, snapshot: true, providerTake: true, status: true, createdAt: true } });
  fs.mkdirSync(out, { recursive: true });
  const references = new Map();
  const evidence = { inspectedAt: new Date().toISOString(), workspaceRevision: project.revision, scope: 'Autonomous Protocol only; read-only; adapter capture is reconstructed, not a historical network trace', characters: state.characters.map(c => ({ name: c.name, appearance: c.appearance, wardrobeDefault: c.wardrobeDefault, locked: c.locked })), shots: [] };
  for (const [si, scene] of state.scenes.entries()) {
    for (const [qi, shot] of (scene.plannedShots || []).entries()) {
      const built = buildShotPrompt({ state, scene, shot, provider: 'cloudflare', kind: 'image' });
      const matching = jobs.filter(j => j.sceneId === scene.id && j.snapshot?.storyboard?.shotId === shot.id);
      const entry = { scene: si + 1, shot: qi + 1, title: scene.title, sceneAction: scene.visualAction, sceneDescription: scene.description, direction: scene.direction, visualAction: shot.visualAction, startingFrame: shot.startingFrame, camera: shot.camera, framing: shot.framing, composition: shot.composition, continuity: shot.continuity, recipe: shot.promptRecipe, cast: shot.characterIds.map(id => state.characters.find(c => c.id === id)?.name), wardrobe: Object.fromEntries(Object.entries(built.provenance.wardrobe).map(([id,v]) => [state.characters.find(c => c.id === id)?.name || 'unknown',v])), currentPrompt: built.prompt, jobs: [] };
      for (const [ji, job] of matching.entries()) {
        const target = job.snapshot.storyboard;
        const request = target.request;
        let capture;
        const { startCloudflareImage } = loadTs('lib/studio/cloudflare.ts', {
          '@/lib/env': { getEnvValue: names => names[0] === 'CLOUDFLARE_ACCOUNT_ID' ? 'a'.repeat(32) : 'capture-only-not-a-credential' },
          './store': { StudioError: class extends Error {}, referenceData: async (workspaceId, id) => {
            assert.equal(workspaceId, project.id);
            assert.ok(request.referenceIds.includes(id));
            if (!references.has(id)) {
              const row = await prisma.filmReference.findFirst({ where: { workspaceId: project.id, id }, select: { content: true, createdAt: true } });
              assert.ok(row, 'Saved reference unavailable');
              references.set(id, { ...JSON.parse(row.content), createdAt: row.createdAt });
            }
            return references.get(id);
          } },
          '@/lib/supabase-storage': { uploadToSupabaseStorage: async () => { throw new Error('Uploads forbidden'); } },
          fetch: async (_url, init) => {
            capture = { method: init.method, model: '@cf/black-forest-labs/flux-2-klein-4b', fields: {}, references: [] };
            for (const [key, value] of init.body.entries()) {
              if (typeof value === 'string') capture.fields[key] = value;
              else {
                const bytes = Buffer.from(await value.arrayBuffer());
                const meta = await sharp(bytes).metadata();
                const file = `scene-${si+1}-shot-${qi+1}-job-${ji+1}-${key}.png`;
                fs.writeFileSync(path.join(out, file), bytes);
                capture.references.push({ field: key, file, sha256: hash(bytes), width: meta.width, height: meta.height, mimeType: value.type });
              }
            }
            throw stopped;
          },
        });
        try { await startCloudflareImage(project.id, request); } catch { assert.ok(capture, 'Adapter failed before capture'); }
        assert.equal(capture.fields.prompt, job.providerTake?.prompt || capture.fields.prompt, 'Saved provider prompt differs from reconstructed adapter');
        entry.jobs.push({ createdAt: job.createdAt, status: job.status, snapshotPromptMatchesCurrent: request.prompt === built.prompt, savedProviderPromptAvailable: Boolean(job.providerTake?.prompt), savedProviderPromptMatchesCapture: job.providerTake?.prompt ? job.providerTake.prompt === capture.fields.prompt : null, referenceCount: request.referenceIds.length, referenceSelectionMatchesCurrent: JSON.stringify(request.referenceIds) === JSON.stringify(built.selection.referenceIds), variation: request.variation, capture });
        const storedUrl = job.providerTake?.url;
        if (storedUrl) {
          const base = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL);
          const url = new URL(storedUrl);
          assert.equal(url.protocol, 'https:');
          assert.equal(url.origin, base.origin, 'Only configured project Storage may be read');
          assert.ok(url.pathname.startsWith('/storage/v1/object/public/') && url.pathname.includes(`/studio/${project.id}/cloudflare/`), 'Only this workspace generated media may be read');
          const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30000) });
          assert.ok(response.ok, 'Existing media read failed');
          assert.ok(response.body);
          const reader = response.body.getReader(); const chunks = []; let length = 0;
          try { for (;;) { const part = await reader.read(); if (part.done) break; length += part.value.length; assert.ok(length <= 20_000_000, 'Media exceeds read limit'); chunks.push(part.value); } }
          finally { await reader.cancel().catch(() => {}); }
          const bytes = Buffer.concat(chunks);
          const meta = await sharp(bytes, { limitInputPixels: 40_000_000 }).metadata();
          assert.ok(['png', 'jpeg', 'webp'].includes(meta.format));
          const file = `scene-${si+1}-shot-${qi+1}-job-${ji+1}-existing.png`;
          fs.writeFileSync(path.join(out, file), await sharp(bytes).png().toBuffer());
          entry.jobs.at(-1).existingOutput = { file, sha256: hash(bytes), width: meta.width, height: meta.height };
        }
        if (si === 0 && qi === 0 && ji === matching.length - 1) {
          assert.equal(request.referenceIds.length, 1, 'Experiment requires a single Alex reference');
          const ref = references.get(request.referenceIds[0]);
          const bytes = Buffer.from(ref.data, 'base64');
          fs.writeFileSync(path.join(out, 'alex-approved-original.png'), await sharp(bytes).rotate().png().toBuffer());
          evidence.baseline = { scene: 1, shot: 1, job: ji + 1, sourceReferenceSha256: hash(bytes), referenceRecordCreatedAt: ref.createdAt, note: 'Current stored pixels; immutable historical submitted-pixel hash was not persisted.' };
        }
      }
      evidence.shots.push(entry);
    }
  }
  // No account IDs, owner IDs, URLs, credentials, reference IDs, or identity keys exported.
  fs.writeFileSync(path.join(out, 'saved-shot-evidence.json'), JSON.stringify(evidence, null, 2) + '\n');
  console.log(JSON.stringify({ scenes: state.scenes.length, shots: evidence.shots.length, capturedJobs: evidence.shots.reduce((n,s) => n+s.jobs.length,0), output: 'deliverables/character-pose-investigation' }));
}
main().catch(error => { console.error(JSON.stringify({ failure: 'Read-only investigation failed', ...databaseErrorDetails(error) })); process.exitCode = 1; }).finally(async () => { await prisma.$disconnect(); });
