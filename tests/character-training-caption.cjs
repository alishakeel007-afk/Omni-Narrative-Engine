const assert = require("node:assert/strict");
const { loadTs } = require("../scripts/test-studio.cjs");
const { applyTriggerWordToCaption: apply } = loadTs("lib/studio/character-training-caption.ts");

assert.equal(apply("A person standing in a red jacket", "omni-abc123"), "omni-abc123, standing in a red jacket");
assert.equal(apply("The man is seated at a desk, lit by a window", "omni-abc123"), "omni-abc123, seated at a desk, lit by a window");
assert.equal(apply("Close-up, neutral expression, white shirt", "omni-abc123"), "omni-abc123, close-up, neutral expression, white shirt");
// Idempotent, and safe on captions saved earlier.
const once = apply("A person standing outdoors", "omni-abc123");
assert.equal(apply(once, "omni-abc123"), once);
assert.equal(apply("omni-abc123 walking in rain", "OMNI-ABC123"), "omni-abc123, walking in rain");
assert.equal(apply("A person", "omni-abc123"), "omni-abc123");
assert.throws(() => apply("A person standing", "Bad Token!"));
console.log("character training caption tests passed");
