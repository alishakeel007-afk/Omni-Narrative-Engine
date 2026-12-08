const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadTs } = require("../scripts/test-studio.cjs");

const metrics = loadTs("lib/admin/metrics.ts", { "@/lib/prisma": { prisma: {} }, "@/lib/studio/ltx": {ltxRequest:async()=>{throw new Error("No provider calls in metrics unit test");}} });
const auth = loadTs("lib/admin/auth.ts", {
  "@/lib/supabase/server": { createClient: async () => ({ auth: {} }) },
});

const state = {
  version: 2, revision: 4, title: "Metric Film", premise: "", world: "", characters: [], messages: [], timeline: [], edits: {},
  scenes: [{ id: "scene", title: "Scene", description: "", characterIds: [], dialogues: [], takes: [], plannedShots: [{ id: "shot" }] }],
  storyboards: [{ id: "board" }],
  shotVideoTakes: [{ id: "take" }, { id: "take-unchecked" }],
  selectedShotVideos: { key: "take" }, exports: [{ id: "export" }],
  shotEvaluations: [{
    id: "evaluation", takeId: "take", sceneId: "scene", shotId: "shot", cacheKey: "cache", status: "complete",
    createdAt: "2026-12-07T00:00:00.000Z", completedAt: "2026-12-07T00:00:03.000Z", durationMs: 3000,
    videoAssetId: "asset", requirementsFingerprint: "fp", policyVersion: "policy-v1", modelVersion: "model-v1", preprocessingVersion: "prep-v1",
    expectedIdentities: [], wardrobe: {}, provenanceComplete: true, evidence: [],
    results: [{ characterId: "character", face: { status: "match", reason: "compatible", score: .82 }, clothing: { status: "unavailable", reason: "not configured" } }],
  }],
};
const workspaces = [{ id: "workspace", userId: "owner", title: "Metric Film", revision: 4, state, updatedAt: new Date("2026-12-07T00:10:00.000Z") }];
const jobs = [
  { id: "complete", workspaceId: "workspace", kind: "video", status: "complete", phase: "done", snapshot: { shotVideo: { shotId: "shot" } }, providerTake: { provider: "modal-ltx", usage: { costUsd: .25, inputTokens: 100, outputTokens: 20 } }, result: null, error: null, attempts: 1, createdAt: new Date("2026-12-07T00:00:00.000Z"), updatedAt: new Date("2026-12-07T00:02:00.000Z") },
  { id: "uncertain", workspaceId: "workspace", kind: "image", status: "needs_attention", phase: "submitting", snapshot: { storyboard: { shotId: "shot" } }, providerTake: null, result: null, error: "Outcome unknown", attempts: 1, createdAt: new Date("2026-12-07T00:03:00.000Z"), updatedAt: new Date("2026-12-07T00:04:00.000Z") },
  { id: "active", workspaceId: "workspace", kind: "video", status: "running", phase: "poll", snapshot: {}, providerTake: null, result: null, error: null, attempts: 1, createdAt: new Date("2026-12-07T00:05:00.000Z"), updatedAt: new Date("2026-12-07T00:06:00.000Z") },
];

const report = metrics.buildAdminOverview(jobs, workspaces, 3, new Date("2026-12-07T00:20:00.000Z"));
assert.equal(report.generation.active, 1);
assert.equal(report.generation.terminal, 2);
assert.equal(report.generation.successful, 1);
assert.equal(report.generation.failed, 1);
assert.equal(report.generation.successRate, .5);
assert.equal(report.generation.latency.p50Ms, 60_000);
assert.equal(report.media.plannedShots, 1);
assert.equal(report.evaluation.face.counts.match, 1);
assert.equal(report.evaluation.wardrobe.counts.unavailable, 1, "Unavailable wardrobe evidence must not become a mismatch.");
assert.equal(report.evaluation.faceSimilarity.average, .82);
assert.equal(report.evaluation.coverage, .5);
assert.equal(report.usage.recordedCostUsd, .25);
assert.equal(report.usage.totalTokens, 120);
assert.equal(report.usage.unreportedCostJobs, 3, "The evaluation operation is visible and honestly reports no stored cost.");
assert.equal(report.requests.some(item => item.target === "shot-evaluation" && item.provider === "model-v1"), true);
assert.equal(report.usage.balance, null);
const estimated = metrics.buildAdminOverview([
  {...jobs[0], id:"estimated", providerTake: {provider:"modal-ltx",usage:{executionSeconds:120,resources:{gpu:"A100-80GB",cpuCores:4,memoryMb:98304}}}},
  {...jobs[1], id:"failed-estimated", providerTake: {provider:"modal-ltx",usage:{executionSeconds:60}}},
  jobs[0],
], []);
assert.equal(estimated.usage.jobsWithEstimatedCost, 2);
assert.equal(estimated.usage.recordedCostUsd, .25, "Recorded charges take precedence.");
const row = estimated.requests.find(row => row.id === "estimated");
assert.ok(Math.abs(row.costEstimate.costUsd - 120 * (.000747 + 4 * .0000131 + 96 * .00000222)) < 1e-12);
assert.equal(row.costEstimate.resourceSource, "provider");
const {estimateModalCost} = loadTs("lib/admin/modal-cost.ts");
assert.equal(estimateModalCost({provider:"modal-ltx",duration:5}), null);
assert.equal(estimateModalCost({provider:"modal-ltx",usage:{executionSeconds:-1}}), null);
assert.equal(estimateModalCost({provider:"other",usage:{executionSeconds:120}}), null);
assert.equal(estimateModalCost({provider:"modal-ltx",usage:{executionSeconds:120,resources:{gpu:"unknown",cpuCores:4,memoryMb:98304}}}), null);
assert.equal(estimateModalCost({provider:"modal-ltx",usage:{executionSeconds:0}}).costUsd, 0);
assert.equal(estimateModalCost({provider:"modal-ltx",usage:{executionSeconds:60}, generationRoute:{workflow:"dev-character"}}).cpuCores, 4);
const lifecycle = {version:"modal-lifecycle-v1",containerId:"container-1",startupSeconds:12,idleSeconds:30,idleBasis:"configured-window",settled:false};
const withOverhead = estimateModalCost({provider:"modal-ltx",usage:{executionSeconds:60,lifecycle}}, ".02");
assert.equal(withOverhead.allocatedSeconds, 102);
assert.equal(withOverhead.otherUsd, .02);
assert.ok(Math.abs(withOverhead.costUsd - (102 * withOverhead.usdPerSecond + .02)) < 1e-12);
assert.equal(withOverhead.lifecycleSettled, false);
assert.equal(withOverhead.idleBasis, "configured-window");
const withoutOverhead = estimateModalCost({provider:"modal-ltx",usage:{executionSeconds:60}}, "");
assert.equal(withoutOverhead.startupSeconds, null, "Historical missing startup is unknown, not zero.");
assert.equal(withoutOverhead.otherUsd, null);
assert.equal(estimateModalCost({provider:"modal-ltx",usage:{executionSeconds:60}}, "-1").otherCostSource,"invalid-configuration");
assert.equal(estimateModalCost({provider:"modal-ltx",usage:{executionSeconds:60}}, "0").otherUsd,0);
assert.match(report.usage.balanceReason, /do not expose a balance/i);

assert.equal(auth.adminClaimAllowed({ sub: "user-a" }, { STUDIO_ADMIN_USER_IDS: "user-a,user-b" }), true);
assert.equal(auth.adminClaimAllowed({ email: "Admin@Example.com" }, { STUDIO_ADMIN_EMAILS: "admin@example.com" }), true);
assert.equal(auth.adminClaimAllowed({ sub: "other", app_metadata: { role: "admin" } }, {}), true);
assert.equal(auth.adminClaimAllowed({ sub: "other", user_metadata: { role: "admin" } }, {}), false, "Self-editable user metadata cannot grant admin access.");

const screen = fs.readFileSync(path.join(__dirname, "..", "screens", "AdminDashboardScreen.tsx"), "utf8");
assert.match(screen, /not accuracy/i);
assert.match(screen, /Unavailable or insufficient evidence is not a mismatch/i);
assert.match(screen, /Provider balance/);
console.log("PASS: admin authorization, generation, evaluation, latency, cost and evidence metrics.");

(async () => {
  const calls = [];
  const {recoverModalTimings} = loadTs("lib/admin/modal-timings.ts", {
    "@/lib/studio/ltx": { ltxRequest: async (url, body, route, method, signal) => {
      calls.push({url,body,method,signal});
      if (url.includes("eeeeeeee")) throw new Error("Provider unavailable");
      return Response.json({status:"complete", seconds:80, duration:5});
    } },
  });
  const make = (id) => ({...jobs[0],id,providerTake:{provider:"modal-ltx",providerId:id}});
  const recoveredJobs = [make("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"),make("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee")];
  const counts = await recoverModalTimings(recoveredJobs);
  assert.deepEqual(counts,{attempted:2,recovered:1,unavailable:1,remaining:0});
  assert.equal(recoveredJobs[0].providerTake.usage.executionSeconds,80);
  assert.equal(recoveredJobs[1].providerTake.usage,undefined);
  assert.ok(calls.every(call=>call.body===undefined&&call.method===undefined&&call.signal instanceof AbortSignal),"Only bounded GETs, never submit generation.");
  assert.equal(await recoverModalTimings([make("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")]).then(x=>x.recovered),1);
  assert.equal(calls.length,2,"Successful historical timing is cached.");
  const limit = await recoverModalTimings(Array.from({length:25},(_,i)=>make(`bbbbbbbb-bbbb-4bbb-8bbb-${String(i).padStart(12,"0")}`)));
  assert.equal(limit.attempted,20);assert.equal(limit.remaining,5);
  const {modalExecutionUsage} = loadTs("lib/studio/modal-usage.ts");
  assert.equal(modalExecutionUsage({status:"rendering",seconds:80}),null);
  assert.equal(modalExecutionUsage({status:"complete",duration:5}),null);
  assert.equal(modalExecutionUsage({status:"error",seconds:12}).executionSeconds,12);
  const parsed = modalExecutionUsage({status:"complete",seconds:60,compute_lifecycle:{version:"modal-lifecycle-v1",container_id:"container-1",startup_seconds:12,idle_seconds:30,idle_basis:"configured-window",settled:false}});
  assert.deepEqual(parsed.lifecycle,lifecycle);
  assert.equal(modalExecutionUsage({status:"complete",seconds:60,compute_lifecycle:{version:"modal-lifecycle-v1",startup_seconds:-1}}).lifecycle,undefined);
  const settledJob = {...make("cccccccc-cccc-4ccc-8ccc-cccccccccccc"),providerTake:{provider:"modal-ltx",providerId:"cccccccc-cccc-4ccc-8ccc-cccccccccccc",usage:{executionSeconds:60,lifecycle:{...lifecycle,idleBasis:"observed",settled:true}}}};
  assert.equal((await recoverModalTimings([settledJob])).attempted,0,"Settled lifecycle records do not need remote polling.");
  console.log("PASS: read-only historical timing recovery, caching, failures, cap, and duration separation.");
})().catch(error=>{console.error(error);process.exitCode=1;});

