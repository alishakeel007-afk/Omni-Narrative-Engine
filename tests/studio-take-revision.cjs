// Exercise the actual state store, selection/assembly routes and export boundary.
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { loadTs } = require("../scripts/test-studio.cjs");
const { normalizeStudioState } = loadTs("types/studio.ts");
const identity = loadTs("lib/studio/identity.ts");
const { filmGeneration } = loadTs("lib/film/generate.ts");
const { markStaleClips, exportProblem } = loadTs("lib/film/edit.ts");

(async () => {
  const initial = normalizeStudioState({ version: 2, step: "generate", title: "The return",
    premise: "A caretaker returns to the empty rehearsal room.", characters: [],
    scenes: [{ id: "s1", title: "Rehearsal", description: "The caretaker opens the door.",
      visualAction: "The caretaker opens the door.", characterIds: [], dialogues: [], takes: [] }] });
  const originalRequirements = identity.sceneRequirements(initial, initial.scenes[0]);
  initial.scenes[0].takes = [{ id: "t1", providerId: "video", kind: "video", status: "complete",
    conditioningMode: "text", duration: 5, nativeAudio: true, url: "https://media.example/clip.mp4",
    prompt: "The caretaker opens the door.", createdAt: new Date().toISOString(), sourceRequirements: originalRequirements }];
  initial.scenes[0].description = "The caretaker closes the door.";
  initial.scenes[0].visualAction = "The caretaker closes the door.";
  initial.scenes[0].outdated = true;
  let row, queue = [], exports = [];
  const reset = () => { row = { id: "project", userId: "owner", revision: 0, state: structuredClone(initial) }; };
  reset();
  const mocks = {
    "@/lib/prisma": { prisma: { filmWorkspace: {
      findFirst: async ({ where }) => where.id === row.id && where.userId === row.userId ? structuredClone(row) : null,
      updateMany: async ({ where, data }) => {
        if (where.revision !== row.revision || where.id !== row.id || where.userId !== row.userId) return { count: 0 };
        row = { ...row, ...structuredClone(data) }; return { count: 1 };
      },
    } } },
    "@/lib/studio/auth": { requireStudioUser: async () => ({ id: "owner" }) },
    "@/lib/studio/scene-jobs": { listSceneJobs: async () => ({ jobs: queue, threads: [] }) },
    "@/lib/studio/ltx": { exportSourceUrl: async url => url, ltxRequest: async (path, body) => {
      assert.equal(path, "/exports"); exports.push(body); return Response.json({ id: randomUUID() });
    } },
    "next/server": { NextResponse: { json: (value, init) => Response.json(value, init) } },
  };
  const store = loadTs("lib/studio/store.ts", mocks);
  const route = loadTs("app/api/studio/[id]/route.ts", mocks);
  const render = loadTs("app/api/studio/[id]/render/route.ts", mocks);
  const context = { params: Promise.resolve({ id: "project" }) };
  const post = body => route.POST({ json: async () => body }, context);
  const choose = (acceptRevision = false, takeId = "t1") => post({ action: "select", sceneId: "s1", takeId, acceptRevision });
  const load = async () => (await store.loadStudio("owner", "project")).state;

  assert.equal((await choose()).status, 400, "An older video needs an explicit choice");
  assert.equal((await post({ action: "assemble" })).status, 400);
  assert.equal((await choose(true)).status, 200);
  let saved = await load(), scene = saved.scenes[0], take = scene.takes[0];
  assert.equal(take.sourceRequirements, originalRequirements, "Approval never rewrites the generation record");
  assert.equal(take.stale, true, "Raw revision history remains accurate after store reload");
  assert.ok(identity.videoRevisionOverridden(saved, scene, take));
  assert.equal(identity.continuityProblem(saved, scene, take), undefined);
  assert.equal(filmGeneration(saved, []).complete, true);
  queue = [{ id: "old-job", sceneId: "s1", kind: "video", status: "stale", phase: "done" }];
  assert.equal(filmGeneration(saved, queue).complete, true, "The old job status cannot undo the user's explicit selection");
  assert.equal((await post({ action: "assemble" })).status, 200);
  saved = await load();
  assert.equal(saved.step, "edit");
  assert.equal(exportProblem(saved, markStaleClips(saved, saved.clips)), null);
  const queued = await render.POST({ json: async () => ({ requestId: randomUUID() }) }, context);
  assert.equal(queued.status, 202, JSON.stringify(await queued.json()));
  assert.equal(exports.length, 1);
  assert.equal(exports[0].clips[0].url, take.url, "Export uses the exact video the user chose");
  const beforeChanges = structuredClone(row);
  const changed = mutation => {
    row = structuredClone(beforeChanges); mutation(row.state);
    const state = row.state, scene = state.scenes[0];
    assert.equal(identity.videoRevisionOverridden(state, scene, scene.takes[0]), false);
    assert.ok(identity.continuityProblem(state, scene, scene.takes[0]));
  };
  changed(state => { state.scenes[0].visualAction = "The caretaker walks outside."; });
  changed(state => { state.scenes[0].takes[0].url = "https://media.example/replaced.mp4"; });
  changed(state => { state.scenes[0].takes[0].sourceRequirements = "different generation"; });
  row = structuredClone(beforeChanges);
  row.state.scenes[0].takes[0].sceneCast = [{ characterId: "person", name: "Caretaker", appearance: "Blue coat" }];
  row.state.scenes[0].takes[0].continuity = { status: "failed", method: "visual-review",
    sceneCheck: { verdict: "mismatch", notes: "The required person is missing." } };
  assert.equal((await choose(true)).status, 400, "Revision approval does not erase failed scene/cast checks");
  reset();
  row.state.scenes[0].takes[0].kind = "image";
  assert.equal((await choose(true)).status, 400, "Video revision approval cannot approve an obsolete opening image");
  reset();
  delete row.state.scenes[0].takes[0].duration;
  assert.equal((await choose(true)).status, 400, "Exports still need measured media");
  reset();
  assert.equal((await choose(true)).status, 200);
  const lateTake = structuredClone(row.state.scenes[0].takes[0]); delete lateTake.revisionOverride;
  const jobs = loadTs("lib/studio/scene-jobs.ts", mocks);
  assert.equal(await jobs.publishSceneTake("owner", "project", "s1", lateTake), true);
  assert.ok((await load()).scenes[0].takes[0].revisionOverride, "Late worker updates preserve the user's choice");
  console.log("PASS: explicit revision approval survives real store reloads and late publication, permits assembly/export of the chosen media, expires on changed requirements/media, and preserves review and duration checks.");

  if (!process.argv.includes("--browser")) return;
  reset(); queue = []; exports = [];
  const fs = require("node:fs"), http = require("node:http"), path = require("node:path");
  const { chromium, expect } = require("@playwright/test");
  const bundle = await require("esbuild").build({ stdin: { contents: `import React from 'react';import{createRoot}from'react-dom/client';import Film from './screens/FilmStudioScreen';import{ConfirmationProvider}from'./components/ui/confirmation';createRoot(document.getElementById('root')).render(<ConfirmationProvider><Film/></ConfirmationProvider>);`, resolveDir: process.cwd(), loader: "tsx" },
    bundle: true, write: false, platform: "browser", format: "iife", jsx: "automatic", banner: { js: "var process={env:{}};" }, define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "fixture", setup(build) {
      build.onResolve({ filter: /^(next\/navigation|next\/link|@\/components\/protected-route)$/ }, args => ({ path: args.path, namespace: "fixture" }));
      build.onLoad({ filter: /.*/, namespace: "fixture" }, args => ({ loader: "js", contents: args.path === "next/navigation"
        ? `export const useParams=()=>({id:'project'});export const useRouter=()=>({push:()=>{}});`
        : args.path === "next/link" ? `import React from 'react';export default function Link({href,children}){return React.createElement('a',{href},children)}`
          : `export function ProtectedRoute({children}){return children}` }));
    } }],
  });
  const css = (await require("postcss")([require("tailwindcss")]).process(fs.readFileSync("app/globals.css", "utf8"), { from: path.resolve("app/globals.css") })).css;
  const server = http.createServer(async (req, res) => {
    if (req.url === "/bundle.js") { res.setHeader("Content-Type", "text/javascript"); res.end(bundle.outputFiles[0].text); return; }
    if (req.url === "/style.css") { res.setHeader("Content-Type", "text/css"); res.end(css); return; }
    if (req.url.startsWith("/api/")) {
      let result;
      if (req.method === "POST") {
        const chunks = []; for await (const chunk of req) chunks.push(chunk);
        const input = JSON.parse(Buffer.concat(chunks).toString());
        result = req.url.endsWith("/render") ? await render.POST({ json: async () => input }, context) : await post(input);
      } else result = Response.json(req.url.endsWith("/jobs") ? { jobs: queue, state: await load() } : { state: await load() });
      res.statusCode = result.status; res.setHeader("Content-Type", "application/json"); res.end(await result.text()); return;
    }
    if (req.url !== "/") { res.statusCode = 404; res.end(); return; }
    res.setHeader("Content-Type", "text/html"); res.end('<!doctype html><html><head><link rel="stylesheet" href="/style.css"></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>');
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  let browser;
  try {
    browser = await chromium.launch({ headless: true, channel: "chrome" });
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
    const errors = []; page.on("pageerror", error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.getByRole("button", { name: "Use this version anyway", exact: true }).click();
    await expect(page.getByRole("button", { name: "Using this video", exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("button", { name: "Using this video", exact: true })).toBeVisible();
    const fills = await page.locator(".story-stage-number").evaluateAll(elements => elements.map(el => parseFloat(el.style.getPropertyValue("--story-circle-fill"))));
    fills.forEach((fill, index) => { if (fill > 0) assert.ok(fills.slice(0, index).every(earlier => earlier === 100)); });
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.getByRole("button", { name: "Assemble and edit", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Watch your story", exact: true })).toBeVisible();
    for (const heading of ["Trim and arrange", "Add on-screen text", "Set the sound", "Download your story"]) {
      await page.getByRole("button", { name: "Continue", exact: true }).click();
      await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    }
    await page.getByRole("button", { name: "Export the story", exact: true }).click();
    await expect.poll(() => exports.length).toBe(1);
    assert.deepEqual(errors, []);
    console.log("PASS: Chrome keeps the older video after reload, fills numbered stages in order, opens the final editing step, and queues the real export route with a simulated provider.");
  } finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error); process.exitCode = 1; });
