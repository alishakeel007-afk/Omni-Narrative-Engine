// Owner-authorized, one-shot experiment runner. Never uses app jobs, DB or Storage.
// Each B/C arm is irrevocably reserved before fetch; reruns cannot spend again.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const sharp = require('sharp');
const dir = path.resolve('deliverables/character-pose-investigation');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const armName = process.argv[2];
assert.ok(['B', 'C'].includes(armName) && process.argv.length === 3, 'Choose exactly B or C');
let reserved = false;

async function main() {
  require('@next/env').loadEnvConfig(process.cwd(), false);
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_API_TOKEN;
  assert.ok(/^[a-f0-9]{32}$/i.test(account || '') && token, 'Cloudflare configuration unavailable');
  const manifestBytes = fs.readFileSync(path.join(dir, 'comparison-requests.json'));
  const manifest = JSON.parse(manifestBytes);
  const evidence = JSON.parse(fs.readFileSync(path.join(dir, 'saved-shot-evidence.json'), 'utf8'));
  const saved = evidence.shots.find(s => s.scene === 1 && s.shot === 1).jobs[0].capture;
  assert.equal(manifest.model, '@cf/black-forest-labs/flux-2-klein-4b');
  const baseline = manifest.requests.find(r => r.arm === 'A');
  const b = manifest.requests.find(r => r.arm === 'B');
  const c = manifest.requests.find(r => r.arm === 'C');
  assert.deepEqual(baseline.fields, saved.fields);
  assert.deepEqual(b.fields, baseline.fields);
  assert.equal(c.fields.prompt, evidence.shots.find(s => s.scene === 1 && s.shot === 1).currentPrompt);
  assert.equal(b.references.length, 1); assert.equal(b.references[0].file, 'alex-identity-crop.png');
  assert.deepEqual(c.references, []);
  const arm = manifest.requests.find(r => r.arm === armName);
  assert.deepEqual(Object.keys(arm.fields).sort(), ['height', 'prompt', 'seed', 'width']);
  assert.equal(arm.fields.seed, '2707475920'); assert.equal(arm.fields.width, '1024'); assert.equal(arm.fields.height, '576');
  const form = new FormData();
  for (const [key, value] of Object.entries(arm.fields)) form.set(key, value);
  for (const ref of arm.references) {
    assert.equal(ref.field, 'input_image_0');
    const bytes = fs.readFileSync(path.join(dir, ref.file));
    assert.equal(sha256(bytes), ref.sha256, 'Prepared crop changed');
    const meta = await sharp(bytes).metadata();
    assert.equal(meta.width, 200); assert.equal(meta.height, 220);
    form.set(ref.field, new Blob([bytes], { type: 'image/png' }), 'reference-0.png');
  }
  const ledgerPath = path.join(dir, `arm-${armName}-execution.json`);
  const ledger = { arm: armName, ownerAuthorization: 'Explicit owner instruction: exactly two additional requests, B and C, no retries', requestCount: 1, status: 'submission_reserved_outcome_unknown', startedAt: new Date().toISOString(), model: manifest.model, manifestSha256: sha256(manifestBytes), promptSha256: sha256(arm.fields.prompt), seed: 2707475920, width: 1024, height: 576, referenceSha256: arm.references.map(r => r.sha256) };
  const fd = fs.openSync(ledgerPath, 'wx');
  try { fs.writeFileSync(fd, JSON.stringify(ledger, null, 2) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  reserved = true;
  // This is the ONLY network call. No retry, redirect, upload or fallback exists.
  let response;
  try {
    response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${manifest.model}`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form, redirect: 'error', signal: AbortSignal.timeout(120000) });
    ledger.httpStatus = response.status;
    ledger.cfRay = response.headers.get('cf-ray');
    const chunks = []; let length = 0;
    const reader = response.body?.getReader(); assert.ok(reader, 'Empty provider response');
    try { for (;;) { const part = await reader.read(); if (part.done) break; length += part.value.length; assert.ok(length <= 30_000_000, 'Provider response exceeds local limit'); chunks.push(part.value); } }
    finally { await reader.cancel().catch(() => {}); }
    const body = Buffer.concat(chunks);
    if (!response.ok) {
      ledger.status = 'provider_rejected_no_retry';
      try { ledger.providerErrorCodes = JSON.parse(body).errors?.map(e => e.code).filter(code => typeof code === 'number'); } catch {}
      throw new Error('Provider rejected request; no retry permitted');
    }
    // Retain received bytes before decoding so local recovery needs no inference.
    const responseFile = `arm-${armName}-provider-response.bin`;
    fs.writeFileSync(path.join(dir, responseFile), body, { flag: 'wx' });
    ledger.responseFile = responseFile; ledger.responseSha256 = sha256(body);
    let bytes = body;
    if ((response.headers.get('content-type') || '').includes('json')) {
      const value = JSON.parse(body.toString('utf8'));
      const encoded = value.result?.image ?? value.image;
      assert.ok(value.success !== false && typeof encoded === 'string', 'No usable provider image');
      bytes = Buffer.from(encoded.replace(/^data:image\/\w+;base64,/, ''), 'base64');
    }
    const image = sharp(bytes, { limitInputPixels: 40_000_000 });
    const metadata = await image.metadata();
    assert.equal(metadata.width, 1024); assert.equal(metadata.height, 576);
    const png = await image.png().toBuffer();
    const output = `arm-${armName}.png`;
    fs.writeFileSync(path.join(dir, output), png, { flag: 'wx' });
    Object.assign(ledger, { status: 'complete', output, outputSha256: sha256(png) });
  } catch {
    if (ledger.status !== 'provider_rejected_no_retry') ledger.status = ledger.responseFile ? 'response_retained_needs_local_review_no_retry' : 'outcome_uncertain_no_retry';
    process.exitCode = 1;
  } finally {
    ledger.finishedAt = new Date().toISOString();
    fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2) + '\n');
    console.log(JSON.stringify(ledger));
  }
}
main().catch(error => { console.error(error.code === 'EEXIST' ? 'Arm already reserved: refusing another inference.' : reserved ? 'Arm reserved; inspect its ledger and retained response. Do not retry inference.' : 'Local preflight failed; no inference submitted.'); process.exitCode = 1; });
