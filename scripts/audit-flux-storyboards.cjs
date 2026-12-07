// Offline audit only: cached owner snapshot/reference copies; no network or DB.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const sharp = require('sharp');
const { loadTs } = require('./test-studio.cjs');
const root = path.resolve(__dirname, '..');
const input = path.join(root, 'deliverables/final-deadline-review');
const output = path.join(root, 'deliverables/flux-storyboard-adherence');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
class StudioError extends Error {}

async function main() {
  fs.mkdirSync(output, { recursive: true });
  const row = JSON.parse(fs.readFileSync(path.join(input, 'private-snapshot.json'), 'utf8'))[0];
  let active = row.state;
  const references = new Map(row.state.characters.map(person => [person.referenceId, {
    name: person.name, bytes: fs.readFileSync(path.join(input, 'media', `reference-${person.name}.png`)),
  }]));
  const store = {
    StudioError,
    loadStudio: async (user, workspace) => {
      assert.equal(user, row.userId); assert.equal(workspace, row.id); return { state: active };
    },
    referenceData: async (workspace, id) => {
      assert.equal(workspace, row.id);
      const ref = references.get(id); assert(ref, 'Unknown cached reference');
      return { data: ref.bytes.toString('base64'), mimeType: 'image/png' };
    },
  };
  const offline = { './store': store, fetch: () => { throw new Error('Network forbidden in offline audit'); } };
  const cloud = loadTs('lib/studio/cloudflare.ts', offline);
  const prepare = loadTs('lib/studio/shot-request.ts', offline).prepareFluxShot;
  const build = loadTs('lib/film/shot-prompt.ts').buildShotPrompt;
  const approval = loadTs('lib/studio/storyboard-approval.ts').storyboardApprovalCurrent;
  async function describe(request, prefix, historicalPrompt) {
    const prepared = await cloud.prepareCloudflareImageRequest(row.id, request);
    const images = [];
    for (const [index, id] of prepared.referenceIds.entries()) {
      const bytes = Buffer.from(await prepared.form.get(`input_image_${index}`).arrayBuffer());
      const filename = `${references.get(id).name}-provider-reference.png`;
      fs.writeFileSync(path.join(output, filename), bytes);
      const original = await sharp(references.get(id).bytes).metadata();
      images.push({ id, person: references.get(id).name, file: filename, sha256: digest(bytes), originalSha256: digest(references.get(id).bytes), originalWidth: original.width, originalHeight: original.height, ...prepared.referenceMetadata[index] });
    }
    const prompt = historicalPrompt ?? prepared.prompt;
    fs.writeFileSync(path.join(output, `${prefix}.prompt.txt`), prompt);
    return { serialization: historicalPrompt === undefined ? 'current-integrated-adapter' : 'historical-fed1418-adapter-reconstruction', promptFile: `${prefix}.prompt.txt`, promptCharacters: prompt.length, promptSha256: digest(prompt), prompt, model: cloud.CLOUDFLARE_IMAGE_MODEL, width: 1024, height: 576, seed: prepared.seed, fields: [...prepared.form.keys()], references: images, variation: request.variation };
  }
  const audit = [];
  const records = new Map();
  for (const [sceneIndex, scene] of row.state.scenes.entries()) {
    for (const [shotIndex, shot] of scene.plannedShots.entries()) {
      const label = `${sceneIndex + 1}.${shotIndex + 1}`;
      const job = row.jobs.find(item => item.snapshot?.storyboard?.shotId === shot.id);
      assert(job, `Missing saved job ${label}`);
      const saved = job.snapshot.storyboard;
      const board = row.state.storyboards.find(item => item.id === saved.versionId);
      assert(board, `Missing published version ${label}`);
      const frozenScene = job.snapshot.state.scenes.find(item => item.id === scene.id);
      const frozenShot = frozenScene.plannedShots.find(item => item.id === shot.id);
      assert.equal(build({ state: job.snapshot.state, scene: frozenScene, shot: frozenShot, provider: 'cloudflare', kind: 'image' }).prompt, saved.request.prompt);
      // Historical suffix is reconstructed explicitly, never mistaken for the
      // integrated adapter's updated binding prose or a fresh HTTP capture.
      const mapping = [...new Set(saved.request.referenceIds)].map((id, index) => `image ${index} = ${saved.request.identity?.find(person => person.referenceIds.includes(id))?.name ?? 'scene composition reference'}`);
      const historicalPrompt = saved.request.prompt + (mapping.length ? `\nReference mapping, zero-based: ${mapping.join('; ')}. Preserve each person's identity; do not blend people. Multiple views with the same name are one person.` : '');
      const before = await describe(saved.request, `shot-${label}-historical`, historicalPrompt);
      assert.equal(before.prompt, board.prompt, 'Published prompt must equal reconstructed multipart prompt');
      assert(before.prompt.startsWith(saved.request.prompt), 'Full saved body preserved');
      active = structuredClone(job.snapshot.state);
      const edited = active.scenes.find(item => item.id === scene.id).plannedShots.find(item => item.id === shot.id);
      edited.promptRecipe = 'film-bible-8';
      const prepared = await prepare({ userId: row.userId, workspaceId: row.id, sceneId: scene.id, shotId: shot.id });
      const after = await describe(prepared.request, `shot-${label}-corrected`);
      assert.equal(before.seed, after.seed);
      assert.deepEqual(before.references, after.references);
      const approvalCurrent = approval({ state: row.state, scene, shot, storyboard: board, approval: { storyboardId: board.id, fingerprint: board.approvedFingerprint } });
      assert(approvalCurrent, 'Historical approval must remain current');
      audit.push({ shot: label, jobId: job.id, jobStatus: job.status, savedRecipe: frozenShot.promptRecipe, savedBodyCharacters: saved.request.prompt.length, savedBodySha256: digest(saved.request.prompt), historicalPublishedPromptMatches: true, historicalBodyNotTruncated: true, historicalApprovalStillCurrent: approvalCurrent, historical: before, proposed: after });
      records.set(label, { scene, shot, job, before, after });
    }
  }
  const specs = [
    { id: 'seated-lab', shot: '1.1', change: { startingFrame: 'Leo seated and hunched at his computer desk in the university laboratory, hands hovering immediately above the keyboard before he begins typing.' }, criteria: ['Seated/hunched posture', 'Keyboard immediately below hands', 'Face and hands in medium close-up', 'University computer lab visible', 'Leo face/hair and gray hoodie'], reuseHistoricalA: false, reason: 'Seated is made explicit in BOTH local arms; original opening did not explicitly say seated.' },
    { id: 'same-lab-reaction', shot: '2.1', criteria: ['Same university laboratory', 'Leo opening reaction beside red-lit monitor', 'Tight planned headshot', 'Gray hoodie and recognizable Leo', 'No unrequested people'], reuseHistoricalA: true },
    { id: 'two-person-interaction', shot: '1.2', criteria: ['Maya seated upright', 'Over Leo shoulder toward Maya', 'Both cast identities represented', 'Flannel over white tank', 'Lab desk and correct eyeline'], reuseHistoricalA: true },
    { id: 'different-location', shot: '4.2', change: { locationOverride: 'University office with a computer workstation' }, criteria: ['University office rather than laboratory or alley', 'Leo watches monitor in the planned opening pose', 'Shoulder-level camera', 'Leo face/hair and gray hoodie', 'No unrelated people'], reuseHistoricalA: false, reason: 'Office override is an unsaved local fixture in BOTH arms.' },
    { id: 'object-only', shot: '5.1', criteria: ['Monitor fills intended frame', 'No characters', 'No reference image fields', 'Environment compatible with lab', 'Stable usable monitor geometry; screen content unspecified by this saved opening'], reuseHistoricalA: true },
  ];
  const experiments = [];
  for (const spec of specs) {
    const record = records.get(spec.shot); const arms = {};
    for (const [arm, recipe] of [['A', 'film-bible-6'], ['B', 'film-bible-8']]) {
      active = structuredClone(record.job.snapshot.state);
      const shot = active.scenes.find(item => item.id === record.scene.id).plannedShots.find(item => item.id === record.shot.id);
      Object.assign(shot, spec.change || {}, { promptRecipe: recipe });
      const prepared = await prepare({ userId: row.userId, workspaceId: row.id, sceneId: record.scene.id, shotId: record.shot.id });
      arms[arm] = await describe(prepared.request, `experiment-${spec.id}-${arm}`);
    }
    assert.equal(arms.A.seed, arms.B.seed); assert.deepEqual(arms.A.references, arms.B.references);
    const historicalPromptUnchanged = arms.A.prompt === record.before.prompt;
    if (spec.reuseHistoricalA && !historicalPromptUnchanged) spec.reason = 'Historical A is qualitative only: the integrated adapter has corrected binding prose. Generate fresh A for a strict pair.';
    experiments.push({ ...spec, historicalPromptUnchanged, executed: false, ownerAuthorizationRequired: true, arms });
  }
  fs.writeFileSync(path.join(output, 'request-audit.json'), JSON.stringify({ mode: 'offline-reconstruction-not-live-http-capture', snapshotRevision: row.revision, historicalReferenceBytesRetained: false, note: 'Reference bytes are reconstructed from cached approved reference copies. Historical requests did not retain raw HTTP bytes; exact historical byte identity cannot be proved.', audit }, null, 2));
  fs.writeFileSync(path.join(output, 'controlled-comparisons.json'), JSON.stringify({ executed: false, authorizedPaidRequests: 0, strictFreshPairedRequests: 10, note: 'All historical A images are qualitative only after integrated binding changes. Exact fresh paired generation needs ten requests. No invocation script or credentials included.', experiments }, null, 2));
  console.log(`PASS: ${audit.length} saved jobs reconstructed; published prompts match; historical approvals current; ${experiments.length} controlled pairs prepared. No network, DB writes or inference.`);
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
