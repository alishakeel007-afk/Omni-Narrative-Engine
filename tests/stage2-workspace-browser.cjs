const { chromium } = require("playwright");
const esbuild = require("esbuild");
const assert = require("node:assert/strict");
const fs = require("node:fs");
(async () => {
  const built = await esbuild.build({ stdin: { resolveDir: process.cwd(), sourcefile: "stage2-harness.tsx", loader: "tsx", contents: `
    import React from 'react'; import {createRoot} from 'react-dom/client'; import {ConfirmationProvider} from './components/ui/confirmation';
    import {ScriptStep} from './components/film/script-step'; import {normalizeStudioState} from './types/studio';
    const state=normalizeStudioState({title:'The Signal',premise:'A message arrives.',revision:1,characters:[{id:'ada',name:'Ada',appearance:'Dark hair and blue coat',locked:false,references:[]}],scenes:[{id:'s',title:'The arrival',description:'A light flashes',visualAction:'A light flashes',characterIds:[],dialogues:[],takes:[],beats:[{id:'beat',visualAction:'A light flashes',dialogueIds:[]}],plannedShots:[{id:'p',sceneId:'s',visualAction:'A light flashes',dialogueIds:[],characterIds:[],expectedSeconds:5,camera:'Wide',wardrobe:{},referenceIds:[]}]},{id:'s2',title:'Another scene',description:'A door opens',visualAction:'A door opens',characterIds:[],dialogues:[],takes:[]}],storyboards:[{id:'b',sceneId:'s',shotId:'p',status:'complete',assetId:'asset',fingerprint:'f'}],messages:[],timeline:[],edits:{}});
    const ok=async()=>true; const action=async(body:Record<string,unknown>)=>{if(body.action==='planMissingShots'){const tracker=window as Window & {planCalls?:number;finishPlan?:()=>void};tracker.planCalls=(tracker.planCalls??0)+1;await new Promise<void>(resolve=>{tracker.finishPlan=resolve;});}return true;}; createRoot(document.getElementById('root')!).render(<ConfirmationProvider><ScriptStep projectId="p" state={state} onState={()=>{}} onAction={action} onScenePatch={ok} onDialogue={ok} onBeats={ok} onCharacter={ok} onReference={ok} onUpload={async()=>null} onContinue={()=>{}} onEditSetup={()=>{}} onAutoDirect={async()=>{localStorage.setItem('auto-direct-called','yes');return true}} onDirect={ok} directing={false}/></ConfirmationProvider>);` }, bundle: true, write: false, platform: "browser", format: "iife", jsx: "automatic", alias: { "@": process.cwd() }, define: { "process.env.NODE_ENV": '"test"' } });
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.on("pageerror", error => console.error("Fixture error:", error.message));
    await page.route("http://localhost:31980/**", route => route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>' }));
    await page.goto("http://localhost:31980/");
    await page.addStyleTag({ content: (process.env.STYLED_CSS ? fs.readFileSync(process.env.STYLED_CSS,"utf8") : "") + fs.readFileSync("app/public.css", "utf8") + fs.readFileSync("app/studio.css", "utf8") });
    await page.addScriptTag({ content: built.outputFiles[0].text });
    if (process.env.STYLED_SCREENSHOTS) {
      const capture = async name => { await page.setViewportSize({width:1365,height:900}); await page.screenshot({path:`${process.env.STYLED_SCREENSHOTS}/${name}-desktop.png`,fullPage:true}); await page.setViewportSize({width:390,height:844}); await page.screenshot({path:`${process.env.STYLED_SCREENSHOTS}/${name}-mobile.png`,fullPage:true}); };
      await capture('story');
      await page.getByRole('button',{name:'Story Review (optional)'}).click(); await capture('quality');
      await page.getByRole('button',{name:/Characters \(/}).click(); await capture('characters');
      await page.getByRole('button',{name:/Scenes & Shots/}).click(); await capture('scenes');
      await page.getByRole('button',{name:'Advanced Directing (optional)'}).click(); await capture('directing'); await page.getByRole('button',{name:'Story Overview'}).click();
    }
    let reviewRequests = 0;
    page.on('request', request => { if (request.url().includes('/story-quality')) reviewRequests++; });
    await page.getByRole('button',{name:'Edit Story'}).click();
    await page.getByLabel('Story title').fill('Unsaved title');
    await page.getByRole("complementary", { name: "Story preparation" }).getByRole("button", { name: "Review Story (optional)", exact:true }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
    assert(await page.getByLabel('Story title').isVisible(), 'declining the unsaved warning keeps the editor open');
    await page.getByLabel('Story title').fill('The Signal');
    await page.getByRole("complementary", { name: "Story preparation" }).getByRole("button", { name: "Review Story (optional)", exact:true }).click();
    await page.getByRole("button", { name: "Quick Check" }).waitFor();
    assert.equal(reviewRequests, 0, 'opening review must not submit an assessment');
    await page.getByRole("button", { name: "Review Characters", exact:true }).click();
    assert(await page.getByRole("heading", { name: "Character library" }).isVisible());
    await page.getByRole("button", { name: "Story Overview", exact:true }).click();
    await page.getByRole("button", { name: "Review Characters", exact:true }).click();
    assert(await page.getByRole("heading", { name: "Character library" }).isVisible());
    await page.getByRole("button", { name: "Plan Shots", exact:true }).click();
    await page.getByRole("button", { name: /Scenes & Shots/ }).click();
    const planButton = page.getByRole("button", { name: /Plan All Missing Shots/ });
    await planButton.waitFor();
    await planButton.click();
    await page.waitForFunction(() => (window).planCalls === 1);
    const duplicateButton = page.getByRole("button", { name: "Complete Missing Shot Plans", exact:true });
    assert.equal(await duplicateButton.isDisabled(), true, "Planning disables repeated clicks while the request is in flight");
    await page.evaluate(() => {
      const button = [...document.querySelectorAll("button")].find(item => item.textContent?.includes("Complete Missing Shot Plans"));
      button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await page.waitForTimeout(50);
    assert.equal(await page.evaluate(() => window.planCalls), 1, "A repeated click cannot submit a duplicate planning request");
    await page.evaluate(() => window.finishPlan?.());
    await page.getByText("Shot planning finished. Review the per-scene results in Workspace updates.").waitFor();
    assert(await page.getByText("Scene 1 - 1 shot - 5.0s planned", {exact:true}).first().isVisible());
    await page.getByText("Scene cast", {exact:true}).first().click();
    assert.equal(await page.getByText(/legacy scene-video target|Legacy cuts inside one scene video|Target duration for historical scene-video generation/i).count(),0);
    await page.getByRole("button", { name: "Advanced Directing (optional)" }).click();
    assert(await page.getByText(/Changes to this scene's direction may make/).isVisible());
    await page.getByRole('button',{name:/AI-Assisted Direction/}).click();
    await page.getByRole('button',{name:'Fill missing direction'}).click();
    const directionConfirmation = page.getByRole("alertdialog");
    assert.match(await directionConfirmation.innerText(),/outdated.*regeneration.*optional paid action/i);
    await directionConfirmation.getByRole('button',{name:'Cancel'}).click();
    assert.equal(await page.evaluate(()=>localStorage.getItem('auto-direct-called')),null);
    await page.getByRole("button", { name: "Environment", exact: true }).click();
    await page.getByRole("button", { name: "Natural", exact: true }).waitFor();
    await page.getByRole("button", { name: "Camera", exact: true }).click();
    await page.getByRole("img", { name: "wide framing illustration" }).waitFor();
    const dimensions = await page.evaluate(() => ({ width: document.documentElement.clientWidth, content: document.documentElement.scrollWidth }));
    assert.ok(dimensions.content <= dimensions.width + 1, `mobile horizontal overflow: ${JSON.stringify(dimensions)}`);
    console.log("PASS: isolated Stage 2 tabs, planning actions, illustrated directing categories and mobile width.");
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
