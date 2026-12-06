const { chromium } = require("playwright");
const esbuild = require("esbuild");
const fs = require("node:fs");
const assert = require("node:assert/strict");

(async () => {
  const built = await esbuild.build({
    stdin: {
      resolveDir: process.cwd(),
      sourcefile: "edit-stage-harness.tsx",
      loader: "tsx",
      contents: `
        import React,{useState} from "react";
        import {createRoot} from "react-dom/client";
        import {EditStep} from "./components/film/edit-step";
        import {normalizeStudioState} from "./types/studio";
        const shot={id:"p1",sceneId:"s1",visualAction:"A door opens",dialogueIds:["d1"],characterIds:[],expectedSeconds:5,camera:"Wide",wardrobe:{},referenceIds:[]};
        const take={id:"v1",sceneId:"s1",shotId:"p1",status:"complete",assetId:"a1",assetUrl:"https://example.test/v1.mp4",duration:5,prompt:"Door",createdAt:"now",nativeAudio:true};
        const initial=normalizeStudioState({revision:2,title:"The Room",language:"en",characters:[],scenes:[{id:"s1",title:"Opening",description:"Door",characterIds:[],dialogues:[{id:"d1",character:"Mara",text:"Open the door"}],takes:[],plannedShots:[shot]}],messages:[],clips:[{id:"c1",sceneId:"s1",shotId:"p1",sourceTakeId:"v1",sourceIn:0,sourceOut:5,clipVolume:1,texts:[{text:"A door opens",x:.5,y:.85,size:32,color:"#ffffff",start:0,end:3}]}],history:{past:[],future:[]},shotVideoTakes:[take],selectedShotVideos:{[JSON.stringify(["s1","p1"])]: "v1"}});
        function App(){
          const [state,setState]=useState(()=>{const saved=localStorage.getItem('caption-fixture');return saved ? JSON.parse(saved) : initial});
          window.fetch=async(url,options)=>{
            if(String(url).includes("/render")){
              return {ok:true,json:async()=>({job:{status:"queued",requestId:"r1"},state})} as any;
            }
            return {ok:true,json:async()=>({state})} as any;
          };
          const onEdit=async(operation)=>{if(operation.kind==='patch'){const next={...state,clips:state.clips.map(clip=>clip.id===operation.clipId?{...clip,...operation.patch}:clip)};localStorage.setItem('caption-fixture',JSON.stringify(next));setState(next)}return true};
          return <><EditStep projectId="w" state={state} onState={setState} onEdit={onEdit} onBackToGenerate={()=>{}} onAppend={async()=>{}}/><button onClick={()=>setState({...state,clips:[]})}>Empty timeline fixture</button></>;
        }
        createRoot(document.getElementById("root")!).render(<App/>);
      `,
    },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    jsx: "automatic",
    alias: { "@": process.cwd() },
    define: { "process.env.NODE_ENV": '"test"', "process.env": "{}" },
  });

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: Number(process.env.EDIT_WIDTH || 390), height: 844 } });
    await page.route("http://localhost:31997/**", route => route.fulfill({ status: 200, contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>' }));
    await page.goto("http://localhost:31997/");
    await page.addStyleTag({ content: (process.env.STYLED_CSS ? fs.readFileSync(process.env.STYLED_CSS,"utf8") : "") + fs.readFileSync("app/public.css", "utf8") + fs.readFileSync("app/studio.css", "utf8") });
    await page.addScriptTag({ content: built.outputFiles[0].text });

    if (process.env.EDIT_SCREENSHOT) await page.screenshot({path:process.env.EDIT_SCREENSHOT,fullPage:true});
    await page.getByRole("heading", { name: "The Room", exact: true }).waitFor();
    await page.getByText("Media library", { exact: true }).waitFor();
    await page.getByText("Clip inspector", { exact: true }).waitFor();
    await page.getByText("1 timeline clip", { exact: false }).waitFor();
    await page.getByRole("button", { name: "Export Film", exact: true }).click();
    await page.getByText("Export your finished film", { exact: true }).waitFor();
    await page.getByText("MP4", { exact: true }).first().waitFor();
    await page.getByRole("button", { name: "Titles & captions", exact: true }).click();
    await page.getByText("1 saved", { exact: true }).waitFor();
    await page.getByRole('button',{name:'Add planned dialogue captions'}).click();
    await page.getByLabel('Overlay 2 text').waitFor();
    assert.equal(await page.getByLabel('Overlay 2 text').inputValue(),'Open the door');
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('caption-fixture')).clips[0].texts[1].text),'Open the door');
    await page.getByLabel('Overlay 2 text').fill('Open it now'); await page.getByLabel('Overlay 2 text').blur();
    await page.waitForFunction(()=>JSON.parse(localStorage.getItem('caption-fixture')).clips[0].texts[1].text==='Open it now');
    await page.reload(); await page.addStyleTag({ content: '.edit-cinematic-preview{width:300px;height:169px}' + (process.env.STYLED_CSS ? fs.readFileSync(process.env.STYLED_CSS,"utf8") : "") + fs.readFileSync("app/public.css", "utf8") + fs.readFileSync("app/studio.css", "utf8") }); await page.addScriptTag({ content: built.outputFiles[0].text }); await page.getByRole('button',{name:'Titles & captions',exact:true}).click();
    assert.equal(await page.getByLabel('Overlay 2 text').inputValue(),'Open it now');
    assert(await page.locator('.edit-cinematic-preview').getByText('Open it now').isVisible());
    await page.getByRole("button", { name: "Arrange", exact: true }).click();
    await page.getByRole("button", { name: /Timeline clip 1.*Opening.*Shot 1.*5\.0s/ }).waitFor();

    await page.getByRole("button", { name: "Empty timeline fixture" }).click();
    await page.getByText("Put your shots together.", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Open Generate Video", exact: true }).waitFor();

    const size = await page.evaluate(() => ({ width: document.documentElement.clientWidth, content: document.documentElement.scrollWidth }));
    assert.ok(size.content <= size.width + 1, `horizontal overflow: ${JSON.stringify(size)}`);
    console.log("PASS: mocked Stage 4 editor header, media library, inspector, timeline, export summary, empty state and mobile width.");
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
