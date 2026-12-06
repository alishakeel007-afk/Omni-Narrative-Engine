const assert = require("node:assert/strict");
const { loadTs } = require("../scripts/test-studio.cjs");
const { portraitReadyForReview } = loadTs("lib/film/portrait-readiness.ts");
const legacy = { image: { status: "complete", url: "https://legacy.example/image.png" } };
assert.equal(portraitReadyForReview(legacy), true);
const recent = { portraitStorageRequired: true, image: { kind: "image", status: "complete", url: "https://storage.example/image.png", stored: false } };
assert.equal(portraitReadyForReview(recent), false);
assert.equal(portraitReadyForReview({ ...recent, image: { ...recent.image, stored: true } }), true);
assert.equal(portraitReadyForReview({ ...recent, image: { ...recent.image, stored: true, kind: "video" } }), false);
assert.equal(portraitReadyForReview({ ...recent, image: { ...recent.image, stored: true, url: "" } }), false);
console.log("PASS: new portraits require stored images; legacy records remain readable.");
const sharp = require("sharp");
class StudioError extends Error { constructor(message, status) { super(message); this.status = status; } }
const { validatePortraitImage } = loadTs("lib/studio/portrait-image.ts", { "./store": { StudioError } });
(async () => {
  const png = await sharp({ create: { width: 40, height: 40, channels: 3, background: "red" } }).png().toBuffer();
  assert.equal(await validatePortraitImage(png), "png");
  await assert.rejects(() => validatePortraitImage(Buffer.from("not an image")), /valid supported image/);
  const tiny = await sharp({ create: { width: 1, height: 1, channels: 3, background: "red" } }).png().toBuffer();
  await assert.rejects(() => validatePortraitImage(tiny), /valid supported image/);
  console.log("PASS: portrait bytes and dimensions are validated before publication.");
})().catch(error => { console.error(error); process.exitCode = 1; });
