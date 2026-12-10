const assert = require("node:assert/strict");
const { loadTs } = require("../scripts/test-studio.cjs");

const REC = "11111111-2222-3333-4444-555555555555";
const SHA = "a".repeat(64);
const gen = loadTs("lib/film/character-generation.ts");
let rows = [{ id: REC, userId: "owner", name: "Imran", endpointUrl: "https://acct--omni-character-u-1111.us-east.modal.run", artifactId: "omni-x-r32", artifactSha256: SHA }];
let failQuery = false;
const registry = loadTs("lib/studio/user-trained-registry.ts", {
  "@/lib/film/character-generation": gen,
  "@/lib/prisma": { prisma: { filmTrainedCharacter: { async findMany() { if (failQuery) throw new TypeError("db down"); return rows; } } } },
});
const chars = [{ id: "c1", name: "Imran", generation: { source: "trained", characterId: `u-${REC}`, artifactId: "omni-x-r32", artifactVersion: SHA } }];

(async () => {
  // Unregistered: unavailable, never guessed.
  assert.throws(() => gen.resolveVideoGeneration(chars, ["c1"]), /unavailable/);

  await registry.refreshUserTrainedRegistry("owner", { force: true });
  const route = gen.resolveVideoGeneration(chars, ["c1"]);
  assert.equal(route.workflow, "dev-character");
  assert.equal(route.endpointKey, `u-${REC}`);
  assert.deepEqual(route.characters[0], { characterId: "c1", libraryId: `u-${REC}`, artifactId: "omni-x-r32", artifactVersion: SHA });
  assert.equal(gen.userTrainedCharacter(`u-${REC}`).endpointUrl, rows[0].endpointUrl);

  // A changed artifact is rejected, exactly like the built-in characters.
  const stale = [{ ...chars[0], generation: { ...chars[0].generation, artifactVersion: "b".repeat(64) } }];
  assert.throws(() => gen.resolveVideoGeneration(stale, ["c1"]), /registration changed/);

  // Only the owner may use it.
  gen.assertTrainedCharacterOwner(gen.registeredCharacter(`u-${REC}`), "owner");
  assert.throws(() => gen.assertTrainedCharacterOwner(gen.registeredCharacter(`u-${REC}`), "someone-else"), /unavailable/);
  assert.doesNotThrow(() => gen.assertTrainedCharacterOwner(gen.registeredCharacter("ali"), "anyone"), "built-in characters stay open to everyone");

  // Built-in routing is unchanged, and a trained shot still needs the sole visible character.
  const ali = [{ id: "a", name: "Ali", generation: { source: "trained", characterId: "ali", artifactId: "ali-facecrop-r32", artifactVersion: "953010541e8648c7f4e8a58310abc150be6f48a9e17b450604d012277cc8ce8d" } }, ...chars];
  assert.equal(gen.resolveVideoGeneration(ali, ["a"]).endpointKey, "ali");
  assert.throws(() => gen.resolveVideoGeneration(ali, ["a", "c1"]), /Multiple trained characters/);

  // Untrusted endpoint addresses are never registered.
  for (const bad of ["http://x.modal.run", "https://evil.example.com", "https://u:p@x.modal.run", "https://x.modal.run/?a=1", "not a url", null]) assert.equal(registry.trustedEndpoint(bad), false, String(bad));
  assert.equal(registry.trustedEndpoint("https://acct--app-api.us-east.modal.run"), true);
  rows = [{ ...rows[0], endpointUrl: "https://evil.example.com" }];
  await registry.refreshUserTrainedRegistry("owner", { force: true });
  assert.equal(gen.userTrainedCharacter(`u-${REC}`), undefined, "an untrusted address is dropped");

  // A database failure keeps what was registered instead of breaking story loading.
  rows = [{ ...rows[0], endpointUrl: "https://acct--omni-character-u-1111.us-east.modal.run" }];
  await registry.refreshUserTrainedRegistry("owner", { force: true });
  failQuery = true;
  await registry.refreshUserTrainedRegistry("owner", { force: true });
  assert.ok(gen.userTrainedCharacter(`u-${REC}`));
  // One user's refresh never removes another user's entries.
  failQuery = false; rows = [];
  await registry.refreshUserTrainedRegistry("other", { force: true });
  assert.ok(gen.userTrainedCharacter(`u-${REC}`));
  // The browser receives the user's characters without their endpoint address and resolves them the same way.
  rows = [{ id: REC, userId: "owner", name: "Imran", endpointUrl: "https://acct--omni-character-u-1111.us-east.modal.run", artifactId: "omni-x-r32", artifactSha256: SHA }];
  await registry.refreshUserTrainedRegistry("owner", { force: true });
  const shared = gen.publicUserTrainedCharacters("owner");
  assert.equal(shared.length, 1);
  assert.equal("endpointUrl" in shared[0], false);
  assert.deepEqual(gen.publicUserTrainedCharacters("someone-else"), []);
  const browser = loadTs("lib/film/character-generation.ts");
  assert.throws(() => browser.resolveVideoGeneration(chars, ["c1"]), /unavailable/, "an empty browser registry cannot resolve it");
  browser.setUserTrainedCharactersFromServer("owner", JSON.parse(JSON.stringify(shared)));
  assert.equal(browser.resolveVideoGeneration(chars, ["c1"]).endpointKey, `u-${REC}`);
  browser.setUserTrainedCharactersFromServer("owner", [{ ...shared[0], ownerId: "attacker" }]);
  assert.equal(browser.publicUserTrainedCharacters("attacker").length, 0, "entries for another owner are ignored");
  console.log("user-trained routing tests passed");
})().catch(error => { console.error(error); process.exit(1); });
