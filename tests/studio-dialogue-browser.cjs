// Real editor components with delayed local saves. No auth, model or paid render.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const esbuild = require("esbuild");
const { chromium, expect: baseExpect } = require("@playwright/test");
const { loadTs } = require("../scripts/test-studio.cjs");
const expect = baseExpect.configure({ timeout: 10000 });

(async () => {
  process.env.STUDIO_CLIP_SECONDS = "5,10,15,20";
  const { EMPTY_STUDIO } = loadTs("types/studio.ts");
  const { clipCapability } = loadTs("lib/film/duration.ts");
  const initial = { ...structuredClone(EMPTY_STUDIO), title: "Timing guidance", generateAllOffer: {id:"historical-timing-fixture",requestIds:{}}, clipSeconds: 5, directionMode: "director",
    characters: [{ id: "a", name: "Ayesha", appearance: "Black hair", locked: false }, { id: "b", name: "Bilal", appearance: "Brown hair", locked: false }],
    scenes: [{ id: "s", title: "The doorway", description: "Ayesha opens a door.", visualAction: "Ayesha opens a door.", characterIds: ["a", "b"], takes: [],
      dialogues: [{ id: "d1", character: "Ayesha", text: "I came back for the recording." }, { id: "d2", character: "Bilal", text: "Come inside." }] }] };
  const source = `import React,{useState} from 'react';import{createRoot}from'./tests/confirmation-root';
    import{filmProgress}from'./lib/film/progress';import{ScriptStep}from'./components/film/script-step';import{SetupStep}from'./components/film/setup-step';import{GenerateStep}from'./components/film/generate-step';
    const cap=${JSON.stringify(clipCapability())};window.saves=0;window.posts=0;
    function Fixture(){const[state,setState]=useState(${JSON.stringify(initial)});const[view,setView]=useState('script');
      const ok=async()=>true;const handlers={onCharacter:ok,onReference:ok,onUpload:async()=>null,onVoice:ok,onAction:ok};
      const patch=async(id,p)=>{setState(s=>({...s,scenes:s.scenes.map(scene=>scene.id===id?{...scene,...p}:scene)}));return true};
      const dialogue=async(id,op)=>{window.saves++;window.lastDialogue=op;await new Promise(r=>setTimeout(r,900));setState(s=>({...s,scenes:s.scenes.map(scene=>scene.id!==id?scene:{...scene,dialogues:op.kind==='add'?[...scene.dialogues,{id:'new',speakerIds:op.speakerIds,character:op.speakerIds?.map(id=>s.characters.find(c=>c.id===id).name).join(' & ')??op.character,text:op.text}]:scene.dialogues.map(line=>line.id===op.dialogueId?{...line,text:op.text??line.text,speakerIds:op.speakerIds??line.speakerIds,character:op.speakerIds?.map(id=>s.characters.find(c=>c.id===id).name).join(' & ')??line.character}:line)})}));return true};
      return <><output data-testid="progress">{filmProgress(state).percent}</output><nav><button onClick={()=>setView('setup')}>Show setup</button><button onClick={()=>setView('script')}>Show script</button><button onClick={()=>setView('generate')}>Show generate</button></nav>
        {view==='script'?<ScriptStep projectId="timing" state={state} capability={cap} {...handlers} onScenePatch={patch} onDialogue={dialogue} onBeats={ok} onContinue={()=>{}} onAutoDirect={ok} onDirect={ok} directing={false}/>:view==='setup'?<SetupStep projectId="timing" state={state} capability={cap} busy={false} onSave={async p=>{window.lastSetup=p;setState(s=>({...s,...p}));return true}} onGenerateScript={ok} onContinue={()=>{}} characters={handlers}/>:<GenerateStep projectId="timing" state={state} capability={cap} onState={setState} onAssemble={ok} onSelect={ok} onReview={ok} onScenePatch={patch} onGoToStep={()=>setView('script')} onLockAll={ok}/>}</>}
    createRoot(document.getElementById('root')).render(<Fixture/>);`;
  const bundle = await esbuild.build({ stdin: { contents: source, resolveDir: process.cwd(), loader: "tsx" }, bundle: true, write: false,
    platform: "browser", format: "iife", jsx: "automatic", banner: { js: "var process={env:{}};" }, define: { "process.env.NODE_ENV": '"production"' } });
  const compiled = await require("postcss")([require("tailwindcss")]).process(fs.readFileSync("app/globals.css", "utf8"), { from: path.resolve("app/globals.css") });
  const css = compiled.css + fs.readFileSync("app/public.css", "utf8") + '\n:root{--font-body:Arial}body{margin:20px;font-family:Arial}nav{display:flex;gap:16px;margin-bottom:20px}';
  const server = http.createServer(async (req, res) => {
    if (req.url === "/bundle.js") { res.setHeader("Content-Type", "text/javascript"); res.end(bundle.outputFiles[0].text); return; }
    if (req.url === "/style.css") { res.setHeader("Content-Type", "text/css"); res.end(css); return; }
    if (req.url.startsWith("/api/")) { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ jobs: [] })); return; }
    res.setHeader("Content-Type", "text/html"); res.end('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>');
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  let browser;
  try {
    browser = await chromium.launch({ headless: true, channel: "chrome" });
    const page = await browser.newPage({ viewport: { width: 1280, height: 1100 } });
    const errors = []; page.on("pageerror", error => { errors.push(error.message); console.error("Browser error:", error.message); });
    let posts = 0; page.on("request", req => { if (req.method() === "POST") posts++; });
    await page.addInitScript(() => localStorage.setItem("story:timing:script", "s:dialogue"));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.getByRole("button", {name:"Open scene", exact:true}).click();
    await page.getByText(/^Dialogue \(\d+ lines\)$/).click();
    const summary = page.locator("#scene-speech-s");
    const first = page.getByRole("textbox", { name: "Ayesha’s dialogue", exact: true });
    await expect(summary).toContainText("5s scene: aim for about 10 spoken words total");
    await expect(summary).toContainText("8 words");
    await first.fill("One two three four five six seven eight nine ten.");
    await expect(summary).toContainText("12 words", { timeout: 500 });
    await expect(summary).toContainText("choose 10s or longer");
    await expect(first).toHaveAttribute("aria-invalid", "true");
    assert.equal(await page.evaluate(() => window.saves), 0, "Live guidance needs no save or request");
    await first.fill("");
    await expect(summary).toContainText("2 words");
    await expect(first).not.toHaveAttribute("aria-invalid", "true");
    await first.fill("One two three four five six seven eight.");
    await first.blur();
    await first.fill(Array(16).fill("word").join(" "));
    await expect.poll(() => page.evaluate(() => window.saves)).toBe(1);
    await page.waitForTimeout(1100);
    await expect(first).toHaveValue(Array(16).fill("word").join(" "));
    await expect(summary).toContainText("18 words", { timeout: 500 });
    await page.getByRole("combobox", { name: "This scene's length", exact: true }).click();
    await page.getByRole("option", { name: "10s", exact: true }).click();
    await expect(summary).toContainText("10s scene: aim for about 20 spoken words total");
    await expect(summary).not.toContainText("blocked");
    await page.getByRole("button", { name: "Add a line", exact: true }).click();
    if (errors.length) throw new Error(errors.join("\n"));
    await page.waitForTimeout(200);
    if (!await page.getByRole("textbox", { name: "New dialogue", exact: true }).count()) {
      fs.mkdirSync(".run-screenshots", { recursive: true });
      await page.screenshot({ path: ".run-screenshots/dialogue-debug.png", fullPage: true });
      throw new Error(`Add-line form missing: ${await page.locator('.decision-answer').innerText()}`);
    }
    const newLine = page.getByRole("textbox", { name: "New dialogue", exact: true });
    await newLine.fill("One two three four.");
    await expect(page.locator("#new-dialogue-speech-s")).toContainText("22 words");
    await expect(page.locator("#new-dialogue-speech-s")).toContainText("choose 15s or longer");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByRole("button", { name: "Show generate", exact: true }).click();
    await page.getByText(/^Legacy scene-video workflow.*for historical projects$/).click();
    await page.getByRole("radio",{name:"Text only (no scene image)",exact:true}).check();
    await expect(page.getByRole("region", { name: "Video", exact: true })).toContainText("10s scene: aim for about 20 spoken words total");
    await page.getByRole("combobox", { name: "Video length", exact: true }).click();
    await page.getByRole("option", { name: "5s", exact: true }).click();
    await expect(page.getByRole("region", { name: "Video", exact: true })).toContainText("Video generation is blocked until it fits");
    await page.getByRole("button", { name: "Generate video", exact: true }).click();
    await expect(page.getByRole("region", { name: "Video", exact: true }).getByRole("alert")).toContainText(/dialogue.*more than the 4.0s/);
    assert.equal(posts, 0, "Direct video still refuses over-budget dialogue before submission");
    await page.getByRole("button", { name: "Show setup", exact: true }).click();
    const initialProgress=Number(await page.getByTestId("progress").textContent());
    await page.getByRole("textbox",{name:"Story idea",exact:true}).fill("Two partners bring their story to life at their desk.");
    await page.getByRole("button",{name:"Save and continue",exact:true}).click();
    await expect.poll(async()=>Number(await page.getByTestId("progress").textContent())).toBeGreaterThan(initialProgress);
    assert.equal(await page.evaluate(()=>Object.hasOwn(window.lastSetup,"setting")),false,"Untouched legacy setting remains absent");
    await page.locator("details.setup-options > summary").click();
    await page.locator("summary").filter({hasText:/^Story location preference$/}).click();
    await expect(page.getByRole("button",{name:"Let Omni choose",exact:true})).toHaveAttribute("aria-pressed","true");
    await page.getByRole("button",{name:"Choose a setting",exact:true}).click();
    await page.getByRole("textbox",{name:"Country (optional)",exact:true}).fill("Japan");
    await page.getByRole("textbox",{name:"City, region or place (optional)",exact:true}).fill("Kyoto");
    await page.getByRole("textbox",{name:"Surroundings (optional)",exact:true}).fill("A glass campus library beside a forest");
    await page.getByRole("textbox",{name:"Culture or local details (optional)",exact:true}).fill("Contemporary student life");
    fs.mkdirSync(".run-screenshots", { recursive: true });
    await page.screenshot({path:".run-screenshots/story-setting-desktop.png",fullPage:true});
    await page.setViewportSize({width:390,height:1000});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,"Story setting fits mobile");
    await page.screenshot({path:".run-screenshots/story-setting-mobile.png",fullPage:true});
    await page.setViewportSize({width:1280,height:1100});
    const sceneProgress=Number(await page.getByTestId("progress").textContent());
    await page.getByRole("button",{name:"Save and continue",exact:true}).click();
    await expect.poll(async()=>Number(await page.getByTestId("progress").textContent())).toBeGreaterThanOrEqual(sceneProgress);
    assert.deepEqual(await page.evaluate(()=>window.lastSetup.setting),{mode:"specific",country:"Japan",place:"Kyoto",surroundings:"A glass campus library beside a forest",culture:"Contemporary student life"});
    // Current Setup preserves optional choices in place, rather than a separate wizard page.
    await expect(page.getByRole("textbox",{name:"Country (optional)",exact:true})).toHaveValue("Japan");
    await page.getByRole("button",{name:"Let Omni choose",exact:true}).click();
    await expect(page.getByRole("textbox",{name:"Country (optional)",exact:true})).toHaveCount(0);
    // Current Setup preserves optional choices in place, rather than a separate wizard page.
    await page.getByRole("button",{name:"Save and continue",exact:true}).click();
    assert.deepEqual(await page.evaluate(()=>window.lastSetup.setting),{mode:"open"});
    await page.getByRole("button", { name: "I have a script", exact: true }).click();
    await expect(page.getByText("Your script is authoritative.",{exact:false})).toBeVisible();
    await page.getByRole("button", { name: "Show script", exact: true }).click();
    await page.getByRole("button", {name:"Open scene", exact:true}).click();
    await page.getByText(/^Dialogue \(\d+ lines\)$/).click();
    await expect(page.locator("#scene-speech-s")).toContainText("blocked");
    const speakerGroup=page.getByRole("group",{name:"Who says this line?",exact:true}).first();
    await speakerGroup.getByRole("checkbox",{name:"Bilal",exact:true}).click();
    await expect(speakerGroup.getByRole("checkbox",{name:"Bilal",exact:true})).toBeChecked();
    await speakerGroup.getByRole("checkbox",{name:"Ayesha",exact:true}).click();
    await expect(speakerGroup.getByRole("checkbox",{name:"Ayesha",exact:true})).not.toBeChecked();
    await speakerGroup.getByRole("button",{name:"All characters in this scene",exact:true}).click();
    await expect(speakerGroup.getByRole("checkbox",{name:"Ayesha",exact:true})).toBeChecked();
    assert.deepEqual(await page.evaluate(()=>window.lastDialogue.speakerIds),["a","b"]);
    await expect(page.getByText("These characters say this line together, in unison.",{exact:false})).toBeVisible();
    await page.getByRole("button",{name:"Add a line",exact:true}).click();
    const addSpeakers=page.getByRole("group",{name:"Who says this line?",exact:true}).last();
    await addSpeakers.getByRole("button",{name:"All characters in this scene",exact:true}).click();
    await page.getByRole("textbox",{name:"New dialogue",exact:true}).fill("We start together.");
    await page.getByRole("button",{name:"Add",exact:true}).click();
    await expect(page.getByRole("textbox",{name:/^Ayesha & Bilal.s dialogue$/}).last()).toHaveValue("We start together.");
    assert.deepEqual(await page.evaluate(()=>window.lastDialogue.speakerIds),["a","b"]);
    fs.mkdirSync(".run-screenshots", { recursive: true });
    await page.screenshot({ path: ".run-screenshots/dialogue-guidance-desktop.png", fullPage: true });
    await page.setViewportSize({ width: 390, height: 1000 });
    fs.writeFileSync("deliverables/branch-integration/dialogue-overflow.json",JSON.stringify(await page.evaluate(()=>Array.from(document.querySelectorAll("body *")).filter(el=>el.getBoundingClientRect().right>innerWidth+1).map(el=>({tag:el.tagName,cls:el.className,width:el.getBoundingClientRect().width,right:el.getBoundingClientRect().right,text:el.textContent?.slice(0,100)}))),null,2));
    await page.screenshot({path:"deliverables/branch-integration/dialogue-mobile-debug.png",fullPage:true});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.screenshot({ path: ".run-screenshots/dialogue-guidance-mobile.png", fullPage: true });
    assert.deepEqual(errors, []);
    assert.equal(posts, 0, "Typing, guidance and length changes never call a provider");
    console.log("PASS: live unsaved multi-speaker budgets, delayed-save preservation, duration overrides, new-line preview, longer-duration suggestions, script-import guidance, generation warnings and mobile layout. No provider calls.");
  } finally { if (browser) await browser.close(); await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error); process.exitCode = 1; });
