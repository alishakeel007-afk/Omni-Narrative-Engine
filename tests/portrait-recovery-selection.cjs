const assert = require("node:assert/strict");
const { loadTs } = require("../scripts/test-studio.cjs");
const { latestRecoverablePortrait } = loadTs("lib/film/portrait-recovery.ts");
const messages = [
  { portraitCharacterId: "a", requestId: "old", imageRequest: { prompt: "old", referenceIds: [] } },
  { portraitCharacterId: "b", requestId: "other", imageRequest: { prompt: "other", referenceIds: [] } },
  { portraitCharacterId: "a", requestId: "new", imageRequest: { prompt: "new", referenceIds: [] } },
];
assert.equal(latestRecoverablePortrait(messages, "a").requestId, "new");
assert.equal(latestRecoverablePortrait(messages, "b").requestId, "other");
assert.equal(latestRecoverablePortrait(messages, "missing"), undefined);
assert.equal(latestRecoverablePortrait([...messages, { ...messages[2], image: { stored: true } }], "a").requestId, "new");
console.log("PASS: recovery selects a saved, character-scoped request without trusting a stale browser marker.");
