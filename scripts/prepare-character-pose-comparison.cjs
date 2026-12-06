// Offline preparation only. Deliberately contains no network or provider execution.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const sharp = require('sharp');
const dir = path.resolve('deliverables/character-pose-investigation');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

(async () => {
  const evidence = JSON.parse(fs.readFileSync(path.join(dir, 'saved-shot-evidence.json'), 'utf8'));
  const shot = evidence.shots.find(s => s.scene === 1 && s.shot === 1);
  assert.equal(shot.jobs.length, 1, 'Review baseline selection if history changes');
  const baseline = shot.jobs[0];
  assert.equal(baseline.status, 'complete');
  assert.equal(baseline.snapshotPromptMatchesCurrent, true);
  assert.equal(baseline.savedProviderPromptMatchesCapture, true);
  assert.equal(baseline.capture.references.length, 1);
  assert.ok(baseline.existingOutput, 'Existing baseline image required');
  const original = fs.readFileSync(path.join(dir, 'alex-approved-original.png'));
  const meta = await sharp(original).metadata();
  assert.equal(meta.width, 1024); assert.equal(meta.height, 576);
  // Visually inspected Alex head bounds in this particular approved image.
  // This fixed rectangle is NOT a general face detector or a production strategy.
  const rectangle = { left: 420, top: 4, width: 200, height: 220 };
  const crop = await sharp(original).extract(rectangle).png().toBuffer();
  const cropFile = 'alex-identity-crop.png';
  fs.writeFileSync(path.join(dir, cropFile), crop);
  const fields = baseline.capture.fields;
  assert.ok(fields.prompt.startsWith(shot.currentPrompt + '\nReference mapping, zero-based:'));
  const full = baseline.capture.references[0];
  assert.equal(sha256(fs.readFileSync(path.join(dir, full.file))), full.sha256);
  const requests = [
    { arm: 'A', ownerAuthorizationRequired: false, action: 'Reuse existing output; do not resubmit', existingOutput: baseline.existingOutput, fields: { ...fields }, references: [full] },
    { arm: 'B', ownerAuthorizationRequired: true, action: 'One new Cloudflare inference only after explicit owner approval', fields: { ...fields }, references: [{ field: 'input_image_0', file: cropFile, sha256: sha256(crop), width: 200, height: 220, mimeType: 'image/png' }] },
    { arm: 'C', ownerAuthorizationRequired: true, action: 'One new Cloudflare inference only after explicit owner approval', fields: { ...fields, prompt: shot.currentPrompt }, references: [] },
  ];
  assert.deepEqual(requests[0].fields, requests[1].fields);
  for (const arm of requests) {
    for (const key of ['width', 'height', 'seed']) assert.equal(arm.fields[key], fields[key]);
    assert.deepEqual(Object.keys(arm.fields).sort(), ['height', 'prompt', 'seed', 'width']);
    for (const ref of arm.references) assert.ok(ref.width < 512 && ref.height < 512);
  }
  const manifest = {
    version: 'alex-pose-comparison-1', status: 'prepared-not-executed', model: baseline.capture.model,
    endpoint: 'https://api.cloudflare.com/client/v4/accounts/{OWNER_ACCOUNT_ID}/ai/run/@cf/black-forest-labs/flux-2-klein-4b',
    method: 'POST', encoding: 'multipart/form-data; HTTP client must generate boundary',
    authorization: 'Not included. B and C each need explicit owner authorization before submission. A reuses historical media. A repeat is a third, separately authorized call.',
    source: { evidence: 'saved-shot-evidence.json', workspaceRevision: evidence.workspaceRevision, originalFile: 'alex-approved-original.png', originalFileSha256: sha256(original), cropRectangle: rectangle },
    heldConstant: ['Exact saved shot instruction body', '1024x576 output', `Explicit seed ${fields.seed}`, 'Model ID', 'Visible cast and identity description', 'Wardrobe description', 'No guidance override; provider default', 'No steps override; documented distilled model has fixed four steps'],
    deltas: { B: 'Only input_image_0 bytes: approved original head crop; PNG; no synthesis, retouching, or upscaling', C: 'Remove input_image_0 and only its now-inapplicable reference-mapping suffix; keep the complete shot instruction body' },
    limitations: ['Historical A has no persisted submitted-pixel hash or provider revision; replayed pixels use current stored original', 'Same seed does not guarantee deterministic outputs across image/text conditioning or provider updates', 'Crop also changes face scale and input aspect ratio; pilot cannot separate those effects', 'One sample per arm is exploratory; no automatic decisions'],
    requests,
  };
  fs.writeFileSync(path.join(dir, 'comparison-requests.json'), JSON.stringify(manifest, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'evaluation-template.json'), JSON.stringify({
    scale: 'Human review: pass / partial / fail / uncertain / not-applicable. Record evidence separately; no combined score or automatic rejection/regeneration.',
    criteria: { facialIdentity: 'Compare brows, eyes, jaw, nose, hairline with approved original; poor visibility = uncertain; C is diagnostic only', wardrobe: 'White lab coat, dark blue button-down shirt, grey trousers only where visible; hidden garments = not-applicable', seatedPose: 'Alex visibly seated at workstation, rather than standing in front of it; chair/torso/desk relation supports pose', propInteraction: 'Both hands on keyboard in a plausible typing position; workstation behind Alex alone fails', cameraComposition: 'Waist-up medium desk shot; monitors on left; Alex oriented to workstation', backgroundEnvironment: 'Computer workstation and blue monitor illumination; no extra people; do not reward an unrequested alarm moment' },
    ratings: { A: { facialIdentity: 'pass (visual likeness only; no model score)', wardrobe: 'pass for visible coat, blue shirt and partial grey trousers', seatedPose: 'fail', propInteraction: 'fail', cameraComposition: 'partial: monitors left and medium scale; standing front-facing portrait replaces desk interaction', backgroundEnvironment: 'partial: workstation/blue light present, actor placed in front rather than using it' }, B: 'pending: not generated', C: 'pending: not generated' },
  }, null, 2) + '\n');
  console.log('Prepared A reuse, B head crop and C text-only manifests. No inference executed.');
})().catch(error => { console.error(error.message); process.exitCode = 1; });
