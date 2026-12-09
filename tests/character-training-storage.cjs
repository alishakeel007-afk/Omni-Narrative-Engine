const assert = require("node:assert/strict");
const { loadTs } = require("../scripts/test-studio.cjs");

process.env.NEXT_PUBLIC_SUPABASE_URL = "https://private-project.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "server-only-test-key";
const originalFetch = global.fetch;

class StudioError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

async function main() {
  const storage = loadTs("lib/supabase-storage.ts", { "@/lib/studio/store": { StudioError } });
  const requests = [];
  global.fetch = async (input, init = {}) => {
    requests.push({ url: String(input), init });
    const url = String(input);
    if (url.endsWith("/bucket/open")) return Response.json({ public: true, file_size_limit: null });
    if (url.endsWith("/bucket/small")) return Response.json({ public: false, file_size_limit: 1024 });
    if (url.includes("/bucket/")) return Response.json({ public: false, file_size_limit: 5 * 1024 * 1024 });
    if (url.includes("/object/sign/")) return Response.json({ signedURL: "/object/sign/b/p.jpg?token=t" });
    return new Response(Buffer.from("x".repeat(40)), { status: 200 });
  };
  try {
    await storage.assertPrivateStorageBucket("character-training-private");
    await assert.rejects(() => storage.assertPrivateStorageBucket("open"), /must not be public/);
    await assert.rejects(() => storage.assertPrivateStorageBucket("small"), /at least 4 MiB/);
    const signed = await storage.createPrivateSignedUrl("b", "owners/x/p.jpg", 600);
    assert.equal(signed, "https://private-project.supabase.co/storage/v1/object/sign/b/p.jpg?token=t");
    assert.equal(storage.privateStorageOrigin(), "https://private-project.supabase.co");
    const bytes = await storage.readPrivateStorageObject("b", "owners/x/p.jpg", 100);
    assert.equal(bytes.length, 40);
    await assert.rejects(() => storage.readPrivateStorageObject("b", "owners/x/p.jpg", 10), /exceeds/);
    assert.ok(requests.every(item => item.init.redirect === "error"));
    assert.ok(requests.every(item => !item.url.includes("/public/")));
  } finally {
    global.fetch = originalFetch;
  }
  const cost = loadTs("lib/admin/modal-cost.ts", { "@/lib/studio/modal-usage": { modalExecutionUsage: () => null } });
  const estimate = cost.estimateModalResourceCost({ gpu: "A100-80GB", cpuCores: 8, memoryGib: 96, seconds: 21600 });
  assert.ok(estimate.computeUsd > 0 && estimate.rateVersion);
  assert.equal(cost.estimateModalResourceCost({ gpu: "unknown", cpuCores: 8, memoryGib: 96, seconds: 1 }), null);
  console.log("character training storage tests passed");
}

main().catch(error => { console.error(error); process.exitCode = 1; });
