const assert = require("node:assert/strict");
const sharp = require("sharp");
const { loadTs } = require("../scripts/test-studio.cjs");

class StudioError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

function image(over) {
  return {
    id: over.id, ordinal: over.ordinal, jobId: "job", sourceImageId: null, requestId: null,
    objectPath: `p/${over.ordinal}.jpg`, kind: "uploaded", variant: null, imageStatus: "complete", imageError: null,
    angle: "front", caption: "A person standing in daylight", captionStatus: "ready", captionError: null,
    preprocessStatus: "not_requested", preprocessError: null, reviewStatus: "accepted",
    width: 1024, height: 1024, sha256: String(over.ordinal).padStart(64, "0"), ...over,
  };
}

function makeJob(images, over = {}) {
  return {
    id: "job", userId: "u1", workspaceId: "w1", characterId: "c1", status: "draft",
    prepStatus: "running", prepPhase: "cropping", prepProgress: 0, prepError: null, prepMaxViews: 0, prepLeaseUntil: null,
    totalSteps: 1000, triggerToken: "omni-test12345", images, ...over,
  };
}

async function jpeg768() {
  return (await sharp({ create: { width: 768, height: 768, channels: 3, background: "#456" } }).jpeg().toBuffer()).toString("base64");
}

function loadSteps(state, calls, worker) {
  const prisma = {
    filmCharacterTrainingImage: {
      async updateMany({ where, data }) {
        const row = state.images.find(item => item.id === where.id && (!where.preprocessStatus ||
          (where.preprocessStatus.in ? where.preprocessStatus.in.includes(item.preprocessStatus) : item.preprocessStatus === where.preprocessStatus)));
        if (!row) return { count: 0 };
        Object.assign(row, data); return { count: 1 };
      },
      async update({ where, data }) { const row = state.images.find(item => item.id === where.id); Object.assign(row, data); return row; },
      async create({ data }) { const row = image({ id: `new-${state.images.length}`, ...data }); state.images.push(row); return row; },
      async findUnique() { return null; },
    },
    async $transaction(fn) { return fn(prisma); },
  };
  return loadTs("lib/studio/character-training-steps.ts", {
    "@/lib/admin/account-policy": { async reserveAccountUsage() { calls.usage += 1; } },
    "@/lib/prisma": { prisma },
    "@/lib/studio/ai": { async describeCharacterTrainingImage() { return { caption: "Generated caption text", angle: "uncertain" }; } },
    "@/lib/studio/character-training": {
      CHARACTER_TRAINING_BUCKET: "bucket", CHARACTER_TRAINING_MAX_IMAGES: 100,
      callCharacterTrainingWorker: worker,
    },
    "@/lib/studio/cloudflare": { async generatePrivateCharacterView() { calls.generated += 1; return sharp({ create: { width: 64, height: 64, channels: 3, background: "#789" } }).png().toBuffer(); } },
    "@/lib/studio/errors": { StudioError },
    "@/lib/supabase-storage": {
      async assertPrivateStorageBucket() {},
      async deletePrivateStorageObjects(_b, paths) { calls.deleted.push(...paths); },
      async readPrivateStorageObject() { return Buffer.from("original-bytes-for-test-image"); },
      async uploadPrivateStorageObject({ path }) { calls.uploaded.push(path); },
    },
  });
}

async function main() {
  const crop = await jpeg768();
  // 1. Zoom crops: three variants stored, auto-accepted only within the 100-image limit.
  {
    const state = { images: [image({ id: "a", ordinal: 1 })] };
    const calls = { usage: 0, generated: 0, deleted: [], uploaded: [] };
    const steps = loadSteps(state, calls, async () => ({
      status: "ready_for_review",
      crops: ["face-close", "head-shoulders", "upper-body"].map(variant => ({ variant, image_base64: crop, caption: `${variant} caption text`, width: 768, height: 768 })),
    }));
    const result = await steps.createCropVariants({ userId: "u1", job: makeJob(state.images), source: state.images[0], autoAccept: true });
    assert.equal(result.status, "ready");
    assert.deepEqual(result.images.map(item => item.variant), ["face-close", "head-shoulders", "upper-body"]);
    assert.deepEqual(result.images.map(item => item.ordinal), [2, 3, 4]);
    assert.ok(result.images.every(item => item.reviewStatus === "accepted"));
    assert.equal(state.images[0].preprocessStatus, "ready");
    assert.equal(calls.uploaded.length, 3);
    // Manual mode keeps crops pending for review.
    const manual = { images: [image({ id: "b", ordinal: 1 })] };
    const manualSteps = loadSteps(manual, { usage: 0, generated: 0, deleted: [], uploaded: [] }, async () => ({
      status: "ready_for_review", crops: [{ variant: "face-close", image_base64: crop, caption: "face-close caption text", width: 768, height: 768 }],
    }));
    const pending = await manualSteps.createCropVariants({ userId: "u1", job: makeJob(manual.images), source: manual.images[0], autoAccept: false });
    assert.equal(pending.images[0].reviewStatus, "pending");
  }
  // 2. No face: recorded on the original, nothing stored, never an automatic rejection.
  {
    const state = { images: [image({ id: "a", ordinal: 1 })] };
    const calls = { usage: 0, generated: 0, deleted: [], uploaded: [] };
    const steps = loadSteps(state, calls, async () => ({ status: "no_face", reason: "No face was detected; the original image is unchanged." }));
    const result = await steps.createCropVariants({ userId: "u1", job: makeJob(state.images), source: state.images[0], autoAccept: true });
    assert.equal(result.status, "no_face");
    assert.equal(state.images[0].preprocessStatus, "no_face");
    assert.equal(state.images[0].reviewStatus, "accepted");
    assert.equal(calls.uploaded.length, 0);
  }
  // 3. Worker failure marks the image failed for retry and cleans nothing it did not store.
  {
    const state = { images: [image({ id: "a", ordinal: 1 })] };
    const steps = loadSteps(state, { usage: 0, generated: 0, deleted: [], uploaded: [] }, async () => { throw new StudioError("worker down", 503); });
    await assert.rejects(() => steps.createCropVariants({ userId: "u1", job: makeJob(state.images), source: state.images[0], autoAccept: true }), /worker down/);
    assert.equal(state.images[0].preprocessStatus, "failed");
  }
  // 4. Angle gaps and candidate generation (never auto-accepted).
  {
    const state = { images: [image({ id: "a", ordinal: 1, angle: "front" })] };
    const calls = { usage: 0, generated: 0, deleted: [], uploaded: [] };
    const steps = loadSteps(state, calls, async () => ({}));
    assert.deepEqual(steps.missingTrainingAngles(state.images), ["three-quarter", "profile", "back"]);
    const created = await steps.createAngleCandidate({ userId: "u1", job: makeJob(state.images), angle: "profile", requestId: "r1" });
    assert.equal(created.image.reviewStatus, "pending");
    assert.equal(created.image.kind, "synthetic");
    assert.equal(calls.generated, 1);
    assert.deepEqual(steps.missingTrainingAngles(state.images), ["three-quarter", "back"]);
  }

  // 5. Orchestrator: lease, view cap, resumption and stop-on-quota.
  function loadPrep(jobRef, behaviour) {
    const realSteps = loadSteps({ images: [] }, { usage: 0, generated: 0, deleted: [], uploaded: [] }, async () => ({}));
    const log = [];
    const prisma = {
      filmCharacterTrainingJob: {
        async updateMany({ where, data }) {
          const job = jobRef.current;
          if (where.prepStatus && typeof where.prepStatus === "string" && job.prepStatus !== where.prepStatus) return { count: 0 };
          if (where.OR && !where.OR.some(cond => cond.prepLeaseUntil === null ? job.prepLeaseUntil === null
            : cond.prepLeaseUntil && cond.prepLeaseUntil.lt ? job.prepLeaseUntil && job.prepLeaseUntil < cond.prepLeaseUntil.lt
            : cond.prepStatus ? job.prepStatus !== "running" : false)) return { count: 0 };
          if (where.status && job.status !== where.status) return { count: 0 };
          Object.assign(job, data); log.push(data); return { count: 1 };
        },
      },
    };
    const mod = loadTs("lib/studio/character-training-prep.ts", {
      "@/lib/prisma": { prisma },
      "@/lib/studio/character-training": {
        assertCharacterTrainingWorkerConfigured() {},
        async findOwnedCharacterTrainingJob() { return { ...jobRef.current, images: jobRef.current.images }; },
      },
      "@/lib/studio/character-training-steps": {
        ...realSteps,
        async createCropVariants({ source }) { behaviour.crop(source, jobRef.current); return { status: "ready", images: [] }; },
        async createAngleCandidate({ angle }) { behaviour.angle(angle, jobRef.current); return {}; },
      },
      "@/lib/studio/errors": { StudioError },
    });
    return { mod, log };
  }
  {
    const jobRef = { current: makeJob([image({ id: "a", ordinal: 1 }), image({ id: "b", ordinal: 2, angle: "profile" })], { prepMaxViews: 0, prepStatus: "idle" }) };
    const behaviour = {
      crop(source, job) { job.images.find(item => item.id === source.id).preprocessStatus = "ready"; },
      angle(angle, job) { job.images.push(image({ id: `s-${angle}`, ordinal: job.images.length + 1, kind: "synthetic", angle, reviewStatus: "pending" })); },
    };
    const { mod } = loadPrep(jobRef, behaviour);
    const key = { userId: "u1", workspaceId: "w1", characterId: "c1", jobId: "job" };
    // Consent-less (view cap 0) run: crops only, no paid generation.
    await mod.startCharacterTrainingPrep(key, { generateViews: false, maxViews: 3 });
    assert.equal(jobRef.current.prepMaxViews, 0);
    await mod.advanceCharacterTrainingPrep(key);
    assert.equal(jobRef.current.prepStatus, "complete");
    assert.equal(jobRef.current.prepProgress, 100);
    assert.equal(jobRef.current.images.filter(item => item.kind === "synthetic").length, 0);
    assert.equal(jobRef.current.prepLeaseUntil, null);
    // Restart with views: capped at 2 even though three angles are missing.
    jobRef.current.images.forEach(item => { item.preprocessStatus = "not_requested"; });
    await mod.startCharacterTrainingPrep(key, { generateViews: true, maxViews: 2 });
    await mod.advanceCharacterTrainingPrep(key);
    assert.equal(jobRef.current.images.filter(item => item.kind === "synthetic").length, 2);
    assert.equal(jobRef.current.prepStatus, "complete");
    // A repeated advance on a finished run does no further work.
    const count = jobRef.current.images.length;
    await mod.advanceCharacterTrainingPrep(key);
    assert.equal(jobRef.current.images.length, count);
    // A started run that is leased elsewhere cannot be started again.
    jobRef.current.prepStatus = "running"; jobRef.current.prepLeaseUntil = new Date(Date.now() + 60000);
    await assert.rejects(() => mod.startCharacterTrainingPrep(key, { generateViews: false, maxViews: 0 }), /already running/);
    // An expired lease from a closed browser is resumed.
    jobRef.current.prepLeaseUntil = new Date(Date.now() - 1000);
    jobRef.current.images.forEach(item => { if (item.kind === "uploaded") item.preprocessStatus = "not_requested"; });
    await mod.advanceCharacterTrainingPrep(key);
    assert.equal(jobRef.current.prepStatus, "complete");
  }
  {
    // Quota exhaustion stops the run with a visible error; other step failures are surfaced, not hidden.
    const jobRef = { current: makeJob([image({ id: "a", ordinal: 1 })], { prepMaxViews: 0 }) };
    const { mod } = loadPrep(jobRef, { crop() { throw new StudioError("Your image allowance is exhausted.", 429); }, angle() {} });
    await mod.advanceCharacterTrainingPrep({ userId: "u1", workspaceId: "w1", characterId: "c1", jobId: "job" });
    assert.equal(jobRef.current.prepStatus, "failed");
    assert.match(jobRef.current.prepError, /allowance/);
    const other = { current: makeJob([image({ id: "a", ordinal: 1 })], { prepMaxViews: 0 }) };
    const second = loadPrep(other, { crop(source, job) { job.images[0].preprocessStatus = "failed"; throw new StudioError("worker offline", 503); }, angle() {} });
    await second.mod.advanceCharacterTrainingPrep({ userId: "u1", workspaceId: "w1", characterId: "c1", jobId: "job" });
    assert.equal(other.current.prepStatus, "complete");
    assert.match(other.current.prepError, /1 step could not be completed/);
  }
  console.log("character training prep tests passed");
}

main().catch(error => { console.error(error); process.exitCode = 1; });
