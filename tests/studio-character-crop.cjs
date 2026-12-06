const assert = require("node:assert/strict");
const sharp = require("sharp");
const { loadTs } = require("../scripts/test-studio.cjs");
class StudioError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }

(async () => {
  const { prepareCharacterImages } = loadTs("lib/studio/character-crop.ts", { "./store": { StudioError } });
  const subject = await sharp({ create: { width: 400, height: 800, channels: 3, background: "blue" } }).png().toBuffer();
  const wide = await sharp({ create: { width: 2400, height: 1200, channels: 3, background: "white" } })
    .composite([{ input: subject, left: 1000, top: 200 }]).png().toBuffer();
  const original = { mimeType: "image/png", data: wide.toString("base64") };
  const box = { left: 1000 / 2400, top: 200 / 1200, right: 1400 / 2400, bottom: 1000 / 1200, confidence: 0.96 };
  const detection = (people = [box], imageIndex = 0) => ({ images: [{ imageIndex, people }] });
  const decode = image => Buffer.from(image.data, "base64");
  let calls = 0;
  const prepared = await prepareCharacterImages([original], async previews => {
    calls++;
    const meta = await sharp(decode(previews[0])).metadata();
    assert.equal(previews[0].mimeType, "image/jpeg"); assert.equal(meta.width, 1280); assert.equal(meta.height, 640);
    return detection();
  });
  assert.equal(calls, 1);
  assert.equal(prepared.references[0].data, original.data, "Original pixels are retained unchanged");
  const crop = prepared.references[0].analysisCrop;
  assert.ok(crop.left < 1000 && crop.left + crop.width > 1400, "Margin protects the subject's sides");
  assert.ok(crop.top < 200 && crop.top + crop.height > 1000, "Hair and feet stay inside the crop");
  const croppedMeta = await sharp(decode(prepared.analysisImages[0])).metadata();
  assert.equal(croppedMeta.width, crop.width); assert.equal(croppedMeta.height, crop.height);
  assert.ok(croppedMeta.width < 500 && croppedMeta.height < 900, "Wide scenery is excluded before extraction");
  const colour = await sharp(decode(prepared.analysisImages[0])).extract({ left: Math.floor(crop.width / 2), top: Math.floor(crop.height / 2), width: 1, height: 1 }).removeAlpha().raw().toBuffer();
  assert.deepEqual([...colour], [0, 0, 255], "The actual crop contains the subject's original blue pixels");
  assert.equal(croppedMeta.orientation, undefined);
  const cached = await prepareCharacterImages(prepared.references, async () => { throw new Error("Cached photos must not call the locator"); });
  assert.deepEqual(cached.analysisImages, prepared.analysisImages);
  const mixed = await prepareCharacterImages([prepared.references[0], original], async previews => {
    assert.equal(previews.length, 1, "Only uncached references are located"); return detection();
  });
  assert.equal(mixed.analysisImages.length, 2);
  const reordered = await prepareCharacterImages([original, original], async () => ({ images: [
    { imageIndex: 1, people: [{ ...box, left: 0, top: 0, right: 1, bottom: 1 }] },
    { imageIndex: 0, people: [box] },
  ] }));
  assert.equal(reordered.references[0].analysisCrop.width, crop.width);
  assert.equal(reordered.references[1].analysisCrop.width, 2400, "Attachment IDs preserve the right crop even when results arrive out of order");
  const changed = { ...prepared.references[0], data: (await sharp(wide).negate().png().toBuffer()).toString("base64") };
  let relocated = false;
  await prepareCharacterImages([changed], async () => { relocated = true; return detection(); });
  assert.ok(relocated, "A crop never transfers to different source pixels");
  for (const cacheChange of [ { left: -20 }, { width: 2401 }, { version: 999 } ]) {
    let located = false;
    await prepareCharacterImages([{ ...prepared.references[0], analysisCrop: { ...crop, ...cacheChange } }], async () => { located = true; return detection(); });
    assert.ok(located, "Invalid crop metadata triggers detection again");
  }
  const edge = await prepareCharacterImages([original], async () => detection([{ ...box, left: 0, top: 0, right: 0.2, bottom: 1 }]));
  assert.equal(edge.references[0].analysisCrop.left, 0); assert.equal(edge.references[0].analysisCrop.top, 0);
  assert.equal(edge.references[0].analysisCrop.height, 1200, "Padding is clamped to the image edges");
  await assert.rejects(() => prepareCharacterImages([original], async () => detection([])), /No person was found/);
  await assert.rejects(() => prepareCharacterImages([original], async () => detection([box, { ...box, left: 0.01, right: 0.2 }])), /more than one person/);
  await assert.rejects(() => prepareCharacterImages([original], async () => detection([{ ...box, confidence: 0.7 }])), /hard to separate/);
  for (const bad of [ { ...box, right: 0.2 }, { ...box, left: -0.1 }, { ...box, bottom: 2 }, { ...box, right: NaN } ])
    await assert.rejects(() => prepareCharacterImages([original], async () => detection([bad])), /could not be located reliably/);
  await assert.rejects(() => prepareCharacterImages([original, original], async () => ({ images: [detection().images[0], detection().images[0]] })), /could not be located reliably/, "Duplicate attachment IDs cannot crop the wrong view");
  await assert.rejects(() => prepareCharacterImages([original], async () => detection([box], 1)), /could not be located reliably/);
  await assert.rejects(() => prepareCharacterImages([original], async () => detection([{ ...box, right: box.left + 0.001 }])), /too small in this photo/);
  await assert.rejects(() => prepareCharacterImages([{ mimeType: "image/png", data: Buffer.from("not an image").toString("base64") }], async () => { throw new Error("Must validate locally first"); }), /could not be read/);
  await assert.rejects(() => prepareCharacterImages([original], async () => { throw new StudioError("Omni is busy", 429); }), /Omni is busy/, "Provider failures never silently send the full image to extraction");

  // Phone images are often stored sideways with an EXIF orientation tag.
  const sideSubject = await sharp({ create: { width: 80, height: 600, channels: 3, background: "blue" } }).png().toBuffer();
  const sideways = await sharp({ create: { width: 400, height: 800, channels: 3, background: "white" } })
    .composite([{ input: sideSubject, left: 40, top: 100 }]).jpeg({ quality: 100 }).withMetadata({ orientation: 6 }).toBuffer();
  const oriented = await prepareCharacterImages([{ mimeType: "image/jpeg", data: sideways.toString("base64") }], async previews => {
    const meta = await sharp(decode(previews[0])).metadata(); assert.equal(meta.width, 800); assert.equal(meta.height, 400);
    return detection([{ left: 0.125, top: 0.1, right: 0.875, bottom: 0.3, confidence: 0.99 }]);
  });
  assert.equal(oriented.references[0].analysisCrop.sourceWidth, 800);
  assert.equal(oriented.references[0].analysisCrop.sourceHeight, 400);
  const upright = await sharp(decode(oriented.analysisImages[0])).raw().toBuffer({ resolveWithObject: true });
  const centre = ((Math.floor(upright.info.height / 2) * upright.info.width) + Math.floor(upright.info.width / 2)) * upright.info.channels;
  assert.ok(upright.data[centre + 2] > 240 && upright.data[centre] < 20, "Upright coordinates crop the actual rotated subject");

  // Detailed JPG uploads must not expand into oversized inline PNG requests.
  const noise = require("node:crypto").randomBytes(1800 * 1800 * 3);
  const detailedJpg = await sharp(noise, { raw: { width: 1800, height: 1800, channels: 3 } }).jpeg({ quality: 90 }).toBuffer();
  const bounded = await prepareCharacterImages([{ mimeType: "image/jpeg", data: detailedJpg.toString("base64") }], async () => detection([{ left: 0, top: 0, right: 1, bottom: 1, confidence: 0.99 }]));
  assert.equal(bounded.analysisImages[0].mimeType, "image/jpeg");
  assert.ok(decode(bounded.analysisImages[0]).byteLength <= 1_500_000);
  const boundedMeta = await sharp(decode(bounded.analysisImages[0])).metadata();
  assert.ok(boundedMeta.width <= 1536 && boundedMeta.height <= 1536);
  assert.equal(bounded.references[0].data, detailedJpg.toString("base64"));

  // Exercise the real upload handler and real two-stage analysis; only HTTP and storage are fixtures.
  const { EMPTY_STUDIO } = loadTs("types/studio.ts");
  let state = structuredClone(EMPTY_STUDIO), requests = [], rows = [], group = false;
  const store = { StudioError, loadStudio: async () => ({ project: { id: "workspace", userId: "owner" }, state: structuredClone(state) }),
    loadReferenceWorkspace: async (_owner,id) => ({id,characters:structuredClone(state.characters)}),
    saveStudio: async (_loaded, next) => (state = structuredClone(next)),
    referenceData: async (_workspace, id, includeCrop) => { const image = JSON.parse(rows.find(row => row.id === id).content); return includeCrop ? image : { data: image.data, mimeType: image.mimeType }; } };
  const route = loadTs("app/api/studio/[id]/reference/route.ts", {
    "next/server": { NextResponse: { json: (value, init) => Response.json(value, init) } },
    "@/lib/supabase/server": { createClient: async () => ({ auth: { getClaims: async () => ({ data: { claims: { sub: "owner" } }, error: null }) } }) },
    "@/lib/studio/store": store,
    "@/lib/prisma": { prisma: { filmReference: { create: async ({ data }) => { const row = { id: `ref-${rows.length + 1}`, ...data }; rows.push(row); return row; }, delete: async () => {} } } },
    "@/lib/env": { getEnvValue: names => names.includes("GEMINI_API_KEY") ? "fixture-key" : "" },
    fetch: async (_url, init) => {
      const request = JSON.parse(init.body); requests.push(request);
      const parts = request.contents[0].parts;
      const isLocation = parts[0].text.includes("bounding-box task only");
      const result = isLocation ? detection(group ? [box, box] : [box]) : { appearance: "Short dark hair, round glasses, blue clothing and an eyebrow mark." };
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(result) }] } }] });
    },
  });
  const context = { params: Promise.resolve({ id: "workspace" }) };
  const upload = async (fields = {}) => {
    const form = new FormData(); form.set("file", new File([wide], "wide-photo.png", { type: "image/png" })); form.set("expectedRevision", String(state.revision));
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    return route.POST(new Request("https://app.test/api/studio/workspace/reference", { method: "POST", body: form }), context);
  };
  assert.equal((await upload({ name: "Mira" })).status, 200);
  assert.equal(requests.length, 2, "One location request precedes feature extraction");
  const featureAttachments = requests[1].contents[0].parts.filter(part => part.inlineData);
  assert.equal(featureAttachments.length, 1);
  const extracted = await sharp(decode(featureAttachments[0].inlineData)).metadata();
  assert.equal(extracted.width, crop.width); assert.equal(extracted.height, crop.height, "Feature extraction sees only the crop");
  const savedImage = JSON.parse(rows[0].content);
  assert.equal(savedImage.data, original.data); assert.deepEqual(savedImage.analysisCrop, crop);
  assert.equal(state.characters[0].locked, false, "The user still reviews the extracted profile");
  const originalResponse = await route.GET(new Request("https://app.test/api/studio/workspace/reference?referenceId=ref-1"), context);
  assert.deepEqual(Buffer.from(await originalResponse.arrayBuffer()), wide, "Reference previews still serve the original upload");
  requests = [];
  assert.equal((await upload({ characterId: state.characters[0].id, name: "Mira", view: "Side" })).status, 200);
  assert.equal(requests[0].contents[0].parts.filter(part => part.inlineData).length, 1, "The existing view reuses its cached coordinates");
  assert.equal(requests[1].contents[0].parts.filter(part => part.inlineData).length, 2, "Combined feature extraction sees both cropped views");
  requests = []; group = true;
  const before = structuredClone(state), count = rows.length;
  const refused = await upload({ name: "Another character", createCharacter: "true" });
  assert.equal(refused.status, 400); assert.match((await refused.json()).error, /separate photo for each character/);
  assert.equal(requests.length, 1, "Ambiguous group photos never reach feature extraction");
  assert.equal(rows.length, count); assert.deepEqual(state, before, "A refused crop saves no profile or orphaned reference");

  const realStore = loadTs("lib/studio/store.ts", { "@/lib/prisma": { prisma: { filmReference: { findFirst: async ({ where }) => where.workspaceId === "workspace" && where.id === "ref-1" ? rows[0] : null } } } });
  assert.deepEqual(await realStore.referenceData("workspace", "ref-1"), original, "Generation providers receive only original image fields, never crop metadata");
  assert.deepEqual((await realStore.referenceData("workspace", "ref-1", true)).analysisCrop, crop);
  await assert.rejects(() => realStore.referenceData("another-workspace", "ref-1", true), /not found/);
  console.log("PASS: real pixel crops, original preservation, full-body margins, edge clamping, phone orientation, cached bounds and source changes, multi-view cropped feature payloads, ambiguous/malformed/failed detection refusal, upload persistence and owned original reads. No provider calls.");
})().catch(error => { console.error(error); process.exitCode = 1; });
