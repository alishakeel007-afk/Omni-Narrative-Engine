const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { loadTs } = require("../scripts/test-studio.cjs");
const { normalizeStudioState } = loadTs("types/studio.ts");
const { sceneRequirements, sceneImageRequirements } = loadTs("lib/studio/identity.ts");
const { buildFilmPrompt } = loadTs("lib/film/prompt.ts");
const { sceneSpeechFit } = loadTs("lib/film/dialogue.ts");

(async () => {
  const lines = ["Every Story starts with an idea", "our story starts here", "let us begin"];
  let row, submitted = [], exported = [];
  const reset = () => { row = { id: "project", userId: "owner", revision: 0, state: normalizeStudioState({ title: "Our intro", step: "setup", visualStyle: "Warm cinematic animation" }) }; submitted = []; exported = []; };
  reset();
  const mocks = {
    "@/lib/studio/scripted-speech": { prepareScriptedSpeech: async () => [] },
    "@/lib/prisma": { prisma: { filmWorkspace: {
      findFirst: async () => structuredClone(row),
      updateMany: async ({ where, data }) => { if (where.revision !== row.revision) return { count: 0 }; row = { ...row, ...structuredClone(data) }; return { count: 1 }; },
    } } },
    "@/lib/studio/auth": { requireStudioUser: async () => ({ id: "owner" }) },
    "@/lib/studio/ai": { askModel: async prompt => {
      if (prompt.startsWith("Plan simple illustrative visuals")) return { scenes: lines.map((_line, index) => ({ title: `Opening ${index + 1}`, visualAction: `A warm point of light expands across a quiet studio, movement ${index + 1}.`, narration: "This model rewrite must be ignored" })) };
      if (prompt.startsWith("You are the director of this short story")) return { scenes: row.state.scenes.map(scene => ({ id: scene.id, location: "A quiet minimal studio", lighting: "Warm light", music: "No music", delivery: "Calm and welcoming" })) };
      throw new Error("Unexpected model request");
    } },
    "@/lib/studio/scene-jobs": { listSceneJobs: async () => ({ jobs: [], threads: [] }) },
    "@/lib/studio/ltx": {
      nativeVideoEnabled: () => true,
      startLtxVideo: async input => { submitted.push(input); return { ...input, id: randomUUID(), providerId: randomUUID(), kind: "video", status: "complete", url: "https://demo.supabase.co/intro.mp4", duration: 5.04, nativeAudio: true, createdAt: new Date().toISOString() }; },
      exportSourceUrl: async url => url,
      ltxRequest: async (path, body) => { assert.equal(path, "/exports"); exported.push(body); return Response.json({ id: randomUUID() }); },
    },
    "next/server": { NextResponse: { json: (value, init) => Response.json(value, init) } },
  };
  const store = loadTs("lib/studio/store.ts", mocks);
  const ai = loadTs("lib/film/ai.ts", mocks);
  const route = loadTs("app/api/studio/[id]/route.ts", mocks);
  const render = loadTs("app/api/studio/[id]/render/route.ts", mocks);
  const media = loadTs("lib/studio/media.ts", mocks);
  const context = { params: Promise.resolve({ id: "project" }) };
  const post = body => route.POST({ json: async () => body }, context);
  const load = async () => (await store.loadStudio("owner", "project")).state;
  const generate = async sceneId => {
    const loaded = await store.loadStudio("owner", "project"), scene = loaded.state.scenes.find(item => item.id === sceneId);
    const take = await media.startMedia(loaded.state, "project", sceneId, "video", true);
    take.sourceRequirements = sceneRequirements(loaded.state, scene);
    scene.takes.push(take);
    await store.saveStudio(loaded, loaded.state);
    return take;
  };
  const ok = async response => { const body = await response.json(); assert.ok(response.ok, JSON.stringify(body)); return body; };
  await ok(await post({ action: "workflow", patch: { sourceScript: lines.join("\n"), scriptPresentation: "narrated-captions", completedDecisions: ["setup:title"] } }));
  await ok(await post({ action: "script" }));
  assert.deepEqual(row.state.scenes.map(scene => scene.narration), lines, "The model only plans visuals and cannot rewrite spoken lines");
  assert.equal(row.state.scenes.length, 3, "A short intro is not expanded into an unrelated story");
  assert.ok(row.state.scenes.every(scene => !scene.dialogues.length && scene.captionNarration));
  await ok(await post({ action: "autoDirect", requestId: randomUUID() }));
  for (const scene of (await load()).scenes) {
    const prompt = buildFilmPrompt({ state: row.state, scene, language: "en", clipSeconds: 5 });
    assert.ok(prompt.includes(`The off-screen narrator says exactly: ${JSON.stringify(scene.narration)}`));
    assert.doesNotMatch(prompt, /NO speech of any kind|No one speaks during this shot/);
    assert.ok(sceneSpeechFit(scene, "en", 5).estimatedSeconds > 0);
    const imageKey = sceneImageRequirements(row.state, scene), videoKey = sceneRequirements(row.state, scene);
    const altered = { ...scene, narration: "A different spoken line" };
    assert.equal(sceneImageRequirements(row.state, altered), imageKey);
    assert.notEqual(sceneRequirements(row.state, altered), videoKey);
    const take = await generate(scene.id);
    assert.equal(take.narration, scene.narration);
    await ok(await post({ action: "select", sceneId: scene.id, takeId: take.id }));
  }
  await ok(await post({ action: "assemble" }));
  assert.deepEqual(row.state.clips.map(clip => clip.texts[0].text), lines);
  await ok(await render.POST({ json: async () => ({ requestId: randomUUID() }) }, context));
  assert.deepEqual(exported[0].clips.map(clip => clip.texts[0].text), lines);
  const scene = row.state.scenes[0];
  await ok(await post({ action: "scenePatch", sceneId: scene.id, patch: { narration: "An edited narration line" } }));
  assert.equal(row.state.scenes[0].narration, "An edited narration line");
  await assert.rejects(ai.generateFilmScript({ state: row.state, sourceScript: "far too many words ".repeat(30), idea: "" }), /too long/);
  const withCast = normalizeStudioState({ ...row.state, characters: [
    { id: "a", name: "Ayesha", appearance: "Short dark hair and a red jacket.", locked: true, referenceId: "a-photo", origin: "user" },
    { id: "b", name: "Bilal", appearance: "Curly hair and a blue shirt.", locked: true, referenceId: "b-photo", origin: "user" },
  ] });
  const castScript = await ai.generateFilmScript({ state: withCast, sourceScript: lines.join("\n"), idea: "" });
  assert.ok(castScript.scenes.every(scene => JSON.stringify(scene.characters) === JSON.stringify(["Ayesha", "Bilal"])), "Narrated intros must not silently omit the writer's saved cast");
  ai.applyFilmScript(withCast, castScript);
  assert.ok(withCast.scenes.every(scene => JSON.stringify(scene.characterIds) === JSON.stringify(["a", "b"])));
  assert.equal(withCast.characters[0].referenceId, "a-photo");
  assert.equal(withCast.characters[1].referenceId, "b-photo");
  const castPrompt = buildFilmPrompt({ state: withCast, scene: withCast.scenes[0], language: "en", clipSeconds: 5, imageConditioned: true });
  assert.match(castPrompt, /2 DISTINCT people: Ayesha, Bilal/);
  assert.match(castPrompt, /red jacket/); assert.match(castPrompt, /blue shirt/);
  console.log("PASS: the supplied three lines survive script planning, Omni direction, narration prompting, stored takes, editable captions and the real export route; narration timing and revision checks apply. No provider calls.");
  if (!process.argv.includes("--browser")) return;
  reset();
  const fs = require("node:fs"), http = require("node:http"), path = require("node:path");
  const { chromium, expect: baseExpect } = require("@playwright/test"), expect = baseExpect.configure({ timeout: 10000 });
  const bundle = await require("esbuild").build({ stdin: { contents: `import React from 'react';import{createRoot}from'react-dom/client';import Film from './screens/FilmStudioScreen';import{ConfirmationProvider}from'./components/ui/confirmation';createRoot(document.getElementById('root')).render(<ConfirmationProvider><Film/></ConfirmationProvider>);`, resolveDir: process.cwd(), loader: "tsx" }, bundle: true, write: false, platform: "browser", format: "iife", jsx: "automatic", banner: { js: "var process={env:{}};" }, define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "fixture", setup(build) {
      build.onResolve({ filter: /^(next\/navigation|next\/link|@\/components\/protected-route)$/ }, args => ({ path: args.path, namespace: "fixture" }));
      build.onLoad({ filter: /.*/, namespace: "fixture" }, args => ({ loader: "js", contents: args.path === "next/navigation" ? `export const useParams=()=>({id:'project'});export const useRouter=()=>({push:()=>{}});` : args.path === "next/link" ? `import React from 'react';export default function Link({href,children}){return React.createElement('a',{href},children)}` : `export function ProtectedRoute({children}){return children}` }));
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
        if (req.url.endsWith("/jobs")) { await generate(input.sceneId); result = Response.json({ state: await load() }); }
        else result = req.url.endsWith("/render") ? await render.POST({ json: async () => input }, context) : await post(input);
      } else result = Response.json(req.url.endsWith("/jobs") ? { jobs: [], state: await load() } : { state: await load() });
      res.statusCode = result.status; res.setHeader("Content-Type", "application/json"); res.end(await result.text()); return;
    }
    if (req.url !== "/") { res.statusCode = 404; res.end(); return; }
    res.setHeader("Content-Type", "text/html"); res.end('<!doctype html><html><head><link rel="stylesheet" href="/style.css"></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>');
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  let browser;
  try {
    browser = await chromium.launch({ headless: true, channel: "chrome" });
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } }), errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.getByRole("button", { name: "I have a script", exact: true }).click();
    await page.getByLabel("Your existing script", { exact: true }).fill(lines.join("\n"));
    await page.getByRole("radio", { name: "Speak and show my exact lines", exact: true }).check();
    await page.locator(".decision-jump-trigger").click();
    await page.getByRole("option", { name: /Ready to shape your scenes/ }).click();
    await page.getByRole("button", { name: "Build my script", exact: true }).click();
    await page.getByRole("button", { name: /Let Omni do it/ }).click();
    for (let index = 0; index < lines.length; index++) {
      await page.getByText("Review scene plan", { exact: true }).click();
      await expect(page.locator(".scene-generation-flow details p").filter({ hasText: lines[index] })).toBeVisible();
      await page.getByRole("button", { name: "Generate video", exact: true }).click();
      await page.getByRole("button", { name: "Use this video", exact: true }).click();
      await expect(page.getByRole("button", { name: "Using this video", exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Continue", exact: true }).click();
    }
    await page.getByRole("button", { name: "Assemble and edit", exact: true }).click();
    await expect(page.locator('span[aria-hidden="true"]').filter({ hasText: lines[0] })).toBeVisible();
    for (const heading of ["Trim and arrange", "Add on-screen text", "Set the sound", "Download your story"]) {
      await page.getByRole("button", { name: "Continue", exact: true }).click();
      await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    }
    await page.getByRole("button", { name: "Export the story", exact: true }).click();
    await expect.poll(() => exported.length).toBe(1);
    assert.deepEqual(exported[0].clips.map(clip => clip.texts[0].text), lines);
    assert.deepEqual(submitted.map(input => input.narration), lines);
    assert.deepEqual(errors, []);
    console.log("PASS: Chrome selects the new intro format, preserves all three lines through Let Omni do it, previews captions and exports the exact text using simulated media providers.");
  } finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error); process.exitCode = 1; });
