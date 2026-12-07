const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadTs } = require("../scripts/test-studio.cjs");

const metrics = loadTs("lib/admin/metrics.ts", { "@/lib/prisma": { prisma: {} } });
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

