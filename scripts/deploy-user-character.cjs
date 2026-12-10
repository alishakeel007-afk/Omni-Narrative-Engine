// Deploys the story-video inference app for ONE user-trained character and registers its URL in the
// database, so no .env edit or restart is needed. It never starts training or generation.
//
//   node scripts/deploy-user-character.cjs --list
//   node scripts/deploy-user-character.cjs --character <name|library-id> --dry-run
//   node scripts/deploy-user-character.cjs --character <name|library-id> --costs-approved
//
// Optional workspace names (defaults match the current Modal workspace):
//   --models-volume omni-ltx-models  --hf-secret omni-huggingface  --api-secret omni-ltx-api
//   --runs-volume omninarrative-ltx25-character-runs-v2
const path = require("node:path");
const { createHash } = require("node:crypto");
const { spawn, spawnSync } = require("node:child_process");
require("@next/env").loadEnvConfig(process.cwd());
const { loadTs } = require("./test-studio.cjs");

const root = process.cwd();
const python = path.join(root, ".venv-modal/Scripts/python.exe");
const args = process.argv.slice(2);
const flag = name => args.includes(`--${name}`);
const value = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] && !args[index + 1].startsWith("--") ? args[index + 1] : fallback;
};

const config = {
  modelsVolume: value("models-volume", "omni-ltx-models"),
  hfSecret: value("hf-secret", "omni-huggingface"),
  apiSecret: value("api-secret", "omni-ltx-api"),
  runsVolume: value("runs-volume", "omninarrative-ltx25-character-runs-v2"),
  trainingApp: value("training-app", "omninarrative-ltx25-character-training"),
};
for (const [key, item] of Object.entries(config)) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(item)) fail(`Invalid --${key}.`);
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

function modal(argv, options = {}) {
  return spawnSync(python, ["-X", "utf8", "-m", "modal", ...argv], { encoding: "utf8", windowsHide: true, env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" }, ...options });
}

async function main() {
  const { prisma } = loadTs("lib/prisma.ts");
  try {
    const records = await prisma.filmTrainedCharacter.findMany({ orderBy: { createdAt: "asc" } });
    if (flag("list") || !value("character")) {
      for (const record of records) {
        console.log(`u-${record.id}  ${record.name}  ${record.endpointUrl ? "deployed" : "not deployed"}  step ${record.checkpointStep ?? "?"}`);
      }
      if (!records.length) console.log("No trained characters are registered yet. Open Character Studio once after training completes.");
      return;
    }
    const wanted = value("character").trim().toLowerCase();
    const matches = records.filter(record => `u-${record.id}` === wanted || record.name.toLowerCase() === wanted);
    if (matches.length !== 1) fail(matches.length ? "That name matches several characters; use the library id from --list." : "No such trained character. Run with --list.");
    const record = matches[0];
    if (record.endpointUrl && !flag("redeploy")) fail(`${record.name} is already deployed. Pass --redeploy to deploy it again.`);

    const ownerHash = createHash("sha256").update(record.userId).digest("hex").slice(0, 32);
    const appName = `omni-character-u-${record.id.slice(0, 8)}`;
    const profile = modal(["profile", "current"]).stdout.trim();
    console.log(`Character: ${record.name} (u-${record.id})\nModal profile: ${profile}\nApp to deploy: ${appName}\nModels volume: ${config.modelsVolume}; runs volume: ${config.runsVolume}`);
    if (flag("dry-run")) {
      console.log("Dry run: nothing was deployed, fingerprinted or saved.");
      return;
    }
    if (!flag("costs-approved")) fail("Deploying creates billable Modal images and a GPU-capable app (it scales to zero and runs nothing until a shot is generated). Pass --costs-approved to continue.");
    const token = process.env.STUDIO_LTX_TOKEN;
    if (!token) fail("STUDIO_LTX_TOKEN must be configured privately.");

    console.log("Reading the adapter fingerprint from the training worker…");
    const info = spawnSync(python, ["-X", "utf8", "-c", [
      "import json,sys,modal",
      "f=modal.Function.from_name(sys.argv[1],'private_adapter_info')",
      "print(json.dumps(f.remote(sys.argv[2],sys.argv[3])))",
    ].join(";"), config.trainingApp, record.runId, ownerHash], { encoding: "utf8", windowsHide: true, env: { ...process.env, PYTHONUTF8: "1" } });
    if (info.status !== 0) fail("The adapter fingerprint could not be read. Deploy the latest training worker, then retry.");
    const adapter = JSON.parse(info.stdout.trim().split("\n").pop());
    if (!/^[a-f0-9]{64}$/.test(adapter.sha256) || adapter.run_id !== record.runId) fail("The training worker returned an invalid fingerprint.");

    const artifactId = `${record.triggerToken}-r32`;
    const env = {
      ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8", MODAL_IMAGE_BUILDER_VERSION: process.env.MODAL_IMAGE_BUILDER_VERSION || "2025.06",
      LTX_CHARACTER_APP_NAME: appName, LTX_CHARACTER_NAME: record.triggerToken, LTX_TRAINED_CHARACTER_ID: `u-${record.id}`,
      LTX_CHARACTER_ARTIFACT_ID: artifactId, LTX_CHARACTER_ARTIFACT_VERSION: adapter.sha256, LTX_CHARACTER_SHA256: adapter.sha256,
      LTX_CHARACTER_LORA_PATH: adapter.path, LTX_CHARACTER_RUNS_VOLUME: config.runsVolume,
      LTX_HF_SECRET: config.hfSecret, LTX_API_SECRET: config.apiSecret, LTX_MODELS_VOLUME: config.modelsVolume,
      LTX_ARTIFACTS_VOLUME: `${appName}-artifacts`, LTX_JOBS_DICT: `${appName}-jobs`, LTX_MAX_VIDEO_FRAMES: "481", LTX_GPU_TIMEOUT: "1800",
      LTX_CHARACTER_CLASS_DESCRIPTION: "photo of a person",
    };
    console.log(`Deploying ${appName} (no GPU invocation)…`);
    await new Promise((resolve, reject) => {
      const child = spawn(python, ["-X", "utf8", "-m", "modal", "deploy", "-m", "workers.video.character_app"], { cwd: root, env, windowsHide: true, stdio: ["ignore", "inherit", "inherit"] });
      child.on("error", reject);
      child.on("close", code => code ? reject(new Error(`Deployment failed (${code}).`)) : resolve());
    });

    const url = spawnSync(python, ["-X", "utf8", "-c", "import sys,modal;print(modal.Function.from_name(sys.argv[1],'api').get_web_url())", appName], { encoding: "utf8", windowsHide: true, env: { ...process.env, PYTHONUTF8: "1" } });
    const endpoint = url.stdout.trim().split("\n").pop();
    if (url.status !== 0 || !/^https:\/\/[a-z0-9.-]+\.modal\.run$/.test(endpoint)) fail("The deployed app's URL could not be read. Nothing was saved.");

    console.log("Checking the endpoint (the first call may take a minute)…");
    const health = await fetch(`${endpoint}/health`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(180000) }).then(async response => ({ ok: response.ok, body: await response.json().catch(() => null) })).catch(() => ({ ok: false, body: null }));
    if (!health.ok || health.body?.character_lora_cached !== true) fail("The endpoint did not report the character adapter as ready. Nothing was saved; inspect the Modal logs.");

    await prisma.filmTrainedCharacter.update({ where: { id: record.id }, data: { endpointUrl: endpoint, artifactId, artifactSha256: adapter.sha256, deployedAt: new Date() } });
    console.log(`Registered ${record.name}. The library now shows it as deployed; no restart is needed.`);
  } finally {
    await prisma.$disconnect().catch(() => undefined);
  }
}

main().catch(error => fail(error instanceof Error ? error.message : "Deployment failed."));
