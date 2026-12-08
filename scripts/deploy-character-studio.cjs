// Deploys only registered, existing LoRAs. Never invokes generation or training.
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
require('@next/env').loadEnvConfig(process.cwd());
const root = process.cwd();
const output = path.join(root, '.run-screenshots/character-studio');
const python = path.join(root, '.venv-modal/Scripts/python.exe');
const records = JSON.parse(fs.readFileSync(path.join(output, 'artifacts.json'), 'utf8'));
if (!process.argv.includes('--costs-approved')) throw new Error('Deployment creates billable Modal images/resources; pass --costs-approved only after approval.');
if (!process.env.STUDIO_LTX_TOKEN) throw new Error('STUDIO_LTX_TOKEN must be configured privately.');
const profile=spawnSync(python,['-m','modal','profile','current'],{encoding:'utf8',windowsHide:true});
if(profile.status!==0||profile.stdout.trim()!=='emeebaltii007')throw new Error('Select the verified emeebaltii007 Modal profile before deploying these registered artifacts.');
const secret = spawnSync(python, ['-c', "import modal,os; modal.Secret.objects.create('omni-character-studio-api', {'STUDIO_LTX_TOKEN': os.environ['STUDIO_LTX_TOKEN']}, allow_existing=True); print('Character API secret present (value hidden).')"], { env: process.env, encoding: 'utf8', windowsHide: true });
if (secret.status !== 0) throw new Error('Could not configure the dedicated character API secret.');
console.log(secret.stdout.trim());
Promise.all(records.map(record => new Promise((resolve, reject) => {
  if (!['ali', 'hashir', 'nadeem'].includes(record.id) || !/^[a-f0-9]{64}$/.test(record.sha256) || record.artifactVersion !== record.sha256 || record.path !== `/character-runs/registered/${record.id}/${record.sha256}/weights.safetensors`) throw new Error('Invalid immutable registration receipt.');
  const app = `omni-character-${record.id}`;
  const env = { ...process.env, PYTHONIOENCODING: 'utf-8', LTX_CHARACTER_APP_NAME: app,
    LTX_CHARACTER_NAME: record.id, LTX_TRAINED_CHARACTER_ID: record.id,
    LTX_CHARACTER_ARTIFACT_ID: record.artifactId, LTX_CHARACTER_ARTIFACT_VERSION: record.artifactVersion,
    LTX_CHARACTER_SHA256: record.sha256, LTX_CHARACTER_LORA_PATH: record.path,
    LTX_HF_SECRET: 'my-huggingface-secret', LTX_API_SECRET: 'omni-character-studio-api',
    LTX_MODELS_VOLUME: 'omninarrative-ltx25-models', LTX_ARTIFACTS_VOLUME: `${app}-artifacts`,
    LTX_JOBS_DICT: `${app}-jobs`, LTX_MAX_VIDEO_FRAMES: '481', LTX_GPU_TIMEOUT: '1800' };
  const log = fs.createWriteStream(path.join(output, `deploy-${record.id}.log`));
  const child = spawn(python, ['-m', 'modal', 'deploy', '-m', 'workers.video.character_app'], { cwd: root, env, windowsHide: true });
  child.stdout.pipe(log); child.stderr.pipe(log);
  console.log(`Deploying ${app}; no GPU invocation. Log: .run-screenshots/character-studio/deploy-${record.id}.log`);
  child.on('error', reject);
  child.on('close', code => { log.end(); if (code) reject(new Error(`${app} deployment failed (${code}); inspect its deployment log.`)); else {console.log(`Deployed ${app}`); resolve();} });
}))).catch(error => { console.error(error.message); process.exitCode = 1; });
