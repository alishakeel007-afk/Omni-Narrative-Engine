const assert = require("node:assert/strict");
const { loadTs } = require("../scripts/test-studio.cjs");

class StudioError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }
const REC = "11111111-2222-3333-4444-555555555555";

function make({ jobs = [], records = [], images = [], failFirstCreate = false } = {}) {
  const created = [];
  let createCalls = 0;
  const store = [...records];
  const mod = loadTs("lib/studio/user-trained-characters.ts", {
    "@/lib/prisma": { prisma: {
      filmCharacterTrainingJob: { async findMany({ where }) { return jobs.filter(j => j.userId === where.userId); } },
      filmTrainedCharacter: {
        async findMany({ where }) { return store.filter(r => r.userId === where.userId && (!where.trainingJobId || where.trainingJobId.in.includes(r.trainingJobId))); },
        async findFirst({ where }) { return store.find(r => r.id === where.id && r.userId === where.userId) ?? null; },
        async create({ data }) {
          createCalls += 1;
          if (failFirstCreate && createCalls === 1) { const e = new Error("dup"); e.code = "P2002"; throw e; }
          const row = { id: REC, createdAt: new Date(), endpointUrl: null, artifactSha256: null, ...data }; created.push(row); store.push(row); return row;
        },
      },
      filmCharacterTrainingImage: { async findFirst({ where }) { return images.find(i => i.id === where.id && i.jobId === where.jobId) ?? null; } },
    } },
    "@/lib/studio/character-training": { CHARACTER_TRAINING_BUCKET: "bucket" },
    "@/lib/studio/errors": { StudioError },
    "@/lib/supabase-storage": { async readPrivateStorageObject() { return Buffer.from("portrait-bytes"); } },
  });
  return { mod, created, store };
}
const img = (over) => ({ id: "i1", ordinal: 1, kind: "uploaded", reviewStatus: "accepted", imageStatus: "complete", ...over });
const job = (over = {}) => ({ id: "j1", userId: "u1", characterName: "Imran", triggerToken: "omni-abc", runId: "ct-1", result: { checkpointStep: 1000 }, images: [img({ id: "crop", ordinal: 1, kind: "face-crop" }), img({ id: "rejected", ordinal: 2, reviewStatus: "rejected" }), img({ id: "photo", ordinal: 3 })], ...over });

(async () => {
  // ID validation never accepts built-in or malformed ids.
  const { mod } = make();
  assert.equal(mod.isUserTrainedId(`u-${REC}`), true);
  assert.equal(mod.isUserTrainedId("ali"), false);
  assert.equal(mod.isUserTrainedId(`u-${REC}/../x`), false);
  assert.throws(() => mod.userTrainedRecordId("ali"), /not found/);

  // A completed job is registered once, with the first accepted ORIGINAL photo as portrait.
  let t = make({ jobs: [job()] });
  let items = await t.mod.listUserTrainedCharacters("u1");
  assert.equal(t.created.length, 1);
  assert.equal(t.created[0].portraitImageId, "photo");
  assert.equal(t.created[0].checkpointStep, 1000);
  assert.equal(items.length, 1);
  assert.equal(items[0].name, "Imran");
  assert.equal(items[0].id, `u-${REC}`);
  assert.equal(items[0].availability, "unavailable");
  assert.equal(items[0].deployed, false);
  assert.match(items[0].statusMessage, /not been deployed/);
  assert.equal(items[0].owned, true);
  await t.mod.listUserTrainedCharacters("u1");
  assert.equal(t.created.length, 1, "registration is idempotent");

  // A concurrent registration (unique violation) is harmless.
  t = make({ jobs: [job()], failFirstCreate: true });
  await t.mod.listUserTrainedCharacters("u1");

  // A deployed record reports it, and an existing record is never overwritten.
  t = make({ jobs: [job()], records: [{ id: REC, userId: "u1", trainingJobId: "j1", name: "Imran", endpointUrl: "https://x.modal.run", artifactSha256: "a".repeat(64), createdAt: new Date() }] });
  items = await t.mod.listUserTrainedCharacters("u1");
  assert.equal(t.created.length, 0);
  assert.equal(items[0].deployed, true);

  // Another user never sees it, and cannot read its portrait.
  items = await t.mod.listUserTrainedCharacters("u2");
  assert.equal(items.length, 0);
  await assert.rejects(t.mod.readUserTrainedPortrait("u2", `u-${REC}`), /unavailable/);

  // The owner reads the portrait only when its stored hash matches.
  const good = require("node:crypto").createHash("sha256").update(Buffer.from("portrait-bytes")).digest("hex");
  t = make({ records: [{ id: REC, userId: "u1", trainingJobId: "j1", portraitImageId: "photo" }], images: [{ id: "photo", jobId: "j1", imageStatus: "complete", objectPath: "p/1.png", sha256: good }] });
  const portrait = await t.mod.readUserTrainedPortrait("u1", `u-${REC}`);
  assert.equal(portrait.contentType, "image/png");
  t = make({ records: [{ id: REC, userId: "u1", trainingJobId: "j1", portraitImageId: "photo" }], images: [{ id: "photo", jobId: "j1", imageStatus: "complete", objectPath: "p/1.jpg", sha256: "0".repeat(64) }] });
  await assert.rejects(t.mod.readUserTrainedPortrait("u1", `u-${REC}`), /integrity/);
  console.log("user trained character library tests passed");
})().catch(error => { console.error(error); process.exit(1); });
