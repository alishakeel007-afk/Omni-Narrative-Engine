// Real Setup / API script application / Generate controls, with local provider fixtures.
const assert = require("node:assert/strict");
const fs = require("node:fs"), http = require("node:http"), path = require("node:path");
const { loadTs } = require("../scripts/test-studio.cjs");
const { chromium, expect: baseExpect } = require("@playwright/test");
const expect = baseExpect.configure({ timeout: 10000 });

(async () => {
  process.env.STUDIO_CLIP_MAX_SECONDS = "20";
  const { normalizeStudioState } = loadTs("types/studio.ts");
  const { clipCapability } = loadTs("lib/film/duration.ts");
  const identity = loadTs("lib/studio/identity.ts"), { scenePrompt } = loadTs("lib/studio/logic.ts");
  const lines = ["ہر کہانی ایک خیال سے شروع ہوتی ہے۔", "ہماری کہانی یہاں سے شروع ہوتی ہے۔", "آئیے شروع کریں۔"];
  let row = { id: "project", userId: "owner", revision: 0, state: normalizeStudioState({ title: "Our story", step: "setup", sourceScript: "Every story starts with an idea. Our story starts here. Let us begin.", clipSeconds: 15,
    storyPlan: { sceneCount: 1, characterCount: 2 }, characters: [{ id: "ali", name: "Ali", appearance: "Blue shirt", origin: "user", locked: true, referenceId: "ali-photo" }, { id: "imran", name: "Imran", appearance: "Red jacket", origin: "user", locked: true, referenceId: "imran-photo" }] }) };
  const jobs = [], submitted = [];
  const mocks = {
    "@/lib/prisma": { prisma: { filmWorkspace: { findFirst: async () => structuredClone(row), updateMany: async ({ where, data }) => { if (where.revision !== row.revision) return { count: 0 }; row = { ...row, ...structuredClone(data) }; return { count: 1 }; } } } },
    "@/lib/studio/auth": { requireStudioUser: async () => ({ id: "owner" }) },
    "@/lib/studio/ai": { askModel: async prompt => {
      if (prompt.startsWith("Translate these spoken lines")) return { lines };
      assert.match(prompt, /exactly 1 scenes/);
      return { scenes: [{ title: "آغاز", visualAction: "Ali and Imran sit together at a desk with both faces visible." }] };
    } },
    "@/lib/studio/scene-jobs": { listSceneJobs: async () => ({ jobs, threads: [] }) },
    "next/server": { NextResponse: { json: (value, init) => Response.json(value, init) } },
  };
  const route = loadTs("app/api/studio/[id]/route.ts", mocks);
  const context = { params: Promise.resolve({ id: "project" }) };
  const bundle = await require("esbuild").build({ stdin: { contents: `import React,{useState}from'react';import{createRoot}from'./tests/confirmation-root';import{SetupStep}from'./components/film/setup-step';import{GenerateStep}from'./components/film/generate-step';
const initial=${JSON.stringify(row.state)},capability=${JSON.stringify(clipCapability())};
function App(){const[state,setState]=useState(initial),[stage,setStage]=useState('setup');async function post(body){const r=await fetch('/api/studio/project',{method:'POST',body:JSON.stringify(body)}),data=await r.json();if(!r.ok)throw Error(data.error);setState(data.state);return true;}
return stage==='setup'?<SetupStep projectId="project" state={state} capability={capability} busy={false} onSave={patch=>post({action:'workflow',patch})} onGenerateScript={async()=>{await post({action:'script'});setStage('generate')}} onContinue={()=>setStage('generate')} characters={{}}/>:<GenerateStep projectId="project" state={state} capability={capability} onState={setState} onAssemble={async()=>true} onReview={async()=>true} onLockAll={async()=>true} onGoToStep={()=>{}} onSelect={(sceneId,takeId)=>post({action:'select',sceneId,takeId})}/>};createRoot(document.getElementById('root')).render(<App/>);`, resolveDir: process.cwd(), loader: "tsx" }, bundle: true, write: false, platform: "browser", format: "iife", jsx: "automatic", banner: { js: "var process={env:{}};" }, define: { "process.env.NODE_ENV": '"production"' } });
  const css = (await require("postcss")([require("tailwindcss")]).process(fs.readFileSync("app/globals.css", "utf8"), { from: path.resolve("app/globals.css") })).css;
  const server = http.createServer(async (req, res) => {
    try {
      if (req.url === "/bundle.js") { res.setHeader("Content-Type", "text/javascript"); return res.end(bundle.outputFiles[0].text); }
      if (req.url === "/style.css") { res.setHeader("Content-Type", "text/css"); return res.end(css); }
      if (req.url.startsWith("/api/")) {
        let result;
        if (req.method === "POST") {
          const chunks = []; for await (const chunk of req) chunks.push(chunk);
          const input = JSON.parse(Buffer.concat(chunks).toString());
          if (req.url.endsWith("/jobs")) {
            submitted.push(input);
            const scene = row.state.scenes[0];
            if (input.kind === "image") scene.takes.push({ id: "frame", providerId: "frame", kind: "image", status: "complete", prompt: "Both people", url: "https://demo.supabase.co/frame.png", identity: identity.sceneIdentity(row.state, scene), continuityKey: scenePrompt(row.state, scene.id).continuityKey, sourceImageRequirements: identity.sceneImageRequirements(row.state, scene), sourceRequirements: identity.sceneRequirements(row.state, scene), continuity: { status: "passed", method: "visual-review" }, createdAt: new Date().toISOString() });
            row.state.revision = ++row.revision;
            result = Response.json({});
          } else result = await route.POST({ json: async () => input }, context);
        } else result = Response.json({ state: row.state, jobs, threads: [] });
        res.statusCode = result.status; res.setHeader("Content-Type", "application/json"); return res.end(await result.text());
      }
      res.setHeader("Content-Type", "text/html"); res.end('<html><head><link rel="stylesheet" href="/style.css"></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>');
    } catch (error) { res.statusCode = 500; res.end(JSON.stringify({ error: error.message })); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  let browser;
  try {
    browser = await chromium.launch({ headless: true, channel: "chrome" });
    const page = await browser.newPage({ viewport: { width: 1280, height: 1100 } }), errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await expect(page.getByRole("radio", { name: "My characters read my exact script", exact: true })).toBeChecked();
    const jump = async name => { await page.locator(".decision-jump-trigger").click(); await page.getByRole("option", { name }).click(); };
    await jump(/Set the basics/);
    await page.getByRole("combobox", { name: "Language", exact: true }).click();
    await page.getByRole("option", { name: /Urdu/ }).click();
    await jump(/Ready to shape your scenes/);
    await expect(page.locator(".story-review")).toContainText("Ali, Imran");
    await page.getByRole("button", { name: "Build my script", exact: true }).click();
    await expect(page.getByRole("heading", { name: /آغاز/ })).toBeVisible();
    assert.equal(row.state.scenes.length, 1);
    assert.equal(row.state.clipSeconds, 15);
    assert.deepEqual(row.state.scenes[0].dialogues.map(line => line.text), lines);
    assert.deepEqual(row.state.scenes[0].characterIds, ["ali", "imran"]);
    await expect(page.getByRole("button", { name: "Generate video", exact: true })).toBeDisabled();
    await expect(page.getByText(/Generate a scene image first showing every selected character/)).toBeVisible();
    await page.getByRole("button", { name: "Generate reference image", exact: true }).click();
    await page.getByRole("button", { name: "Use this reference", exact: true }).click();
    await expect(page.getByRole("button", { name: "Generate video", exact: true })).toBeEnabled();
    await page.getByRole("button", { name: "Generate video", exact: true }).click();
    await expect.poll(() => submitted.some(input => input.kind === "video")).toBe(true);
    assert.equal(submitted.at(-1).direct, false, "Default generation actually uses the approved two-person image");
    assert.equal(row.state.language, "ur");
    assert.deepEqual(errors, []);
    console.log("PASS: Chrome: default exact cast script, Urdu selectable, selected one scene/15s retained through real script API, both named characters, image-first controls and approved image sent to video queue. No live providers.");
  } finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error); process.exitCode = 1; });
