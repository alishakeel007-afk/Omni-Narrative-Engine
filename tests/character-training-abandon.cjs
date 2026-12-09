const assert = require("node:assert/strict");
const { loadTs } = require("../scripts/test-studio.cjs");

class StudioError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }
const helper = loadTs("lib/studio/character-training-abandon.ts");
const { isWorkerRecordMissing: missing, CHARACTER_TRAINING_LOST_RUN_GRACE_MS: grace } = helper;

const now = Date.now();
const old = new Date(now - grace - 1000);
const fresh = new Date(now - 60_000);
assert.equal(missing({ status: "queued", createdAt: old }, "not_found", now), true);
assert.equal(missing({ status: "running", createdAt: old }, "not_found", now), true);
assert.equal(missing({ status: "queued", createdAt: fresh }, "not_found", now), false, "inside the grace period");
assert.equal(missing({ status: "queued", createdAt: old }, "queued", now), false, "worker still knows the run");
assert.equal(missing({ status: "queued", createdAt: old }, "training", now), false);
assert.equal(missing({ status: "failed", createdAt: old }, "not_found", now), false, "already terminal");
assert.equal(missing({ status: "draft", createdAt: old }, "not_found", now), false);

function load(job, workerStatus, workerFails = false) {
  const updates = [];
  let current = { ...job };
  const route = loadTs("app/api/studio/character-training/[jobId]/abandon/route.ts", {
    "next/server": { NextResponse: { json: (body, init) => ({ status: init?.status || 200, body }) } },
    "@/lib/prisma": { prisma: { filmCharacterTrainingJob: { async updateMany(args) {
      updates.push(args);
      if (args.where.status.in.includes(current.status)) current = { ...current, ...args.data };
      return { count: 1 };
    } } } },
    "@/lib/studio/auth": { async requireStudioUser() { return { id: "user-1" }; } },
    "@/lib/studio/character-training": {
      async callCharacterTrainingWorker() { if (workerFails) throw new StudioError("worker unreachable", 503); return { status: workerStatus }; },
      async findOwnedCharacterTrainingJob() { return current; },
      logTrainingFailure() {},
      async trainingJobResponseWithEstimate(j) { return { id: j.id, status: j.status, error: j.error }; },
    },
    "@/lib/studio/errors": { StudioError },
  });
  return { route, updates, get job() { return current; } };
}
const ctx = { params: Promise.resolve({ jobId: "j1" }) };
const base = { id: "j1", runId: "ct-abc", status: "queued", createdAt: old };

(async () => {
  let t = load(base, "not_found");
  let res = await t.route.POST({}, ctx);
  assert.equal(res.status, 200);
  assert.equal(res.body.job.status, "failed");
  assert.match(res.body.job.error, /no record/);
  assert.equal(t.updates.length, 1);

  t = load(base, "queued");
  res = await t.route.POST({}, ctx);
  assert.equal(res.status, 409, "a run the worker still has is not abandoned");
  assert.equal(t.updates.length, 0);

  t = load({ ...base, createdAt: fresh }, "not_found");
  res = await t.route.POST({}, ctx);
  assert.equal(res.status, 409, "too new");
  assert.equal(t.updates.length, 0);

  t = load({ ...base, status: "completed" }, "not_found");
  res = await t.route.POST({}, ctx);
  assert.equal(res.status, 409);
  assert.equal(t.updates.length, 0);

  t = load(base, "not_found", true);
  res = await t.route.POST({}, ctx);
  assert.equal(res.status, 503, "an unreachable worker never abandons the job");
  assert.equal(t.updates.length, 0);
  console.log("character training abandon tests passed");
})().catch(error => { console.error(error); process.exit(1); });
