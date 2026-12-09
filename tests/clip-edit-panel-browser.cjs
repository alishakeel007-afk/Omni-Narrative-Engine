const { chromium } = require('playwright'), esbuild = require('esbuild'), assert = require('node:assert/strict');
// Isolated check of the Edit & Export "edit by description" tab. All network calls are mocked.
(async () => {
  const built = await esbuild.build({ stdin: { resolveDir: process.cwd(), sourcefile: 'clip-edit-harness.tsx', loader: 'tsx', contents: `
import React,{useState} from 'react';import{createRoot}from'react-dom/client';import{ClipEditPanel}from'./components/film/clip-edit-panel';
const base:any={revision:1,characters:[],scenes:[{id:'s',title:'Room',dialogues:[],takes:[],plannedShots:[{id:'p',sceneId:'s',visualAction:'A door opens',dialogueIds:[],characterIds:[],expectedSeconds:5,camera:'Wide',wardrobe:{},referenceIds:[]}]}],storyboards:[{id:'b',sceneId:'s',shotId:'p',status:'complete',assetId:'a',assetUrl:'https://example.test/image',fingerprint:'f',approvedFingerprint:'f',approvedAt:'now'}],selectedStoryboards:{[JSON.stringify(['s','p'])]:'b'},shotVideoTakes:[{id:'old',sceneId:'s',shotId:'p',status:'complete'}],selectedShotVideos:{[JSON.stringify(['s','p'])]:'old'}};
const clip:any={id:'c',sceneId:'s',shotId:'p',sourceTakeId:'old',sourceIn:0,sourceOut:5};
const log:any[]=[];(window as any).log=log;let newId='';let polls=0;
window.fetch=(async(u:any,o:any)=>{const url=String(u);const body=o?.body?JSON.parse(o.body):null;log.push({url,body});
 const ok=(d:any)=>({ok:true,json:async()=>d}) as any;
 if(url.endsWith('/edit-prompt'))return ok({edit:{summary:'Make the scene sunset',prompt:'Change: sunset light.\\nKeep: cast, dialogue, duration.'}});
 if(url.endsWith('/jobs')&&body?.action==='submit'){newId=body.requestId;return ok({job:{id:'j',status:'running'}});}
 if(url.endsWith('/jobs')){polls++;const done=polls>=1&&newId;const state=done?{...base,revision:2,shotVideoTakes:[...base.shotVideoTakes,{id:newId,sceneId:'s',shotId:'p',status:'complete'}]}:base;return ok({jobs:[{id:'j',status:done?'complete':'running'}],state,storyboardFresh:{b:true}});}
 const withNew=(revision:number)=>({...base,revision,shotVideoTakes:[...base.shotVideoTakes,{id:newId,sceneId:'s',shotId:'p',status:'complete'}]});
 if(body?.action==='shotVideoSelection')return ok({state:withNew(3)});
 if(body?.action==='shotTimeline')return ok({state:withNew(4)});
 return {ok:false,json:async()=>({error:'unexpected'})} as any;}) as any;
function App(){const [open,setOpen]=useState(true);return open?<ClipEditPanel projectId="p1" state={base} clip={clip} onClose={()=>setOpen(false)} onState={()=>{}} onGoToGenerate={()=>{}}/>:<p>closed</p>;}
createRoot(document.getElementById('root')!).render(<App/>);
` }, bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic', alias: { '@': process.cwd() }, define: { 'process.env.NODE_ENV': '"test"' } });
  const browser = await chromium.launch(); const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.route('http://localhost/', route => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })); await page.goto('http://localhost/'); await page.addScriptTag({ content: built.outputFiles[0].text });
  const create = page.getByRole('button', { name: /Create new version/ });
  await create.waitFor(); assert.equal(await create.isDisabled(), true, 'needs a description first');
  await page.getByLabel('What would you like to change?').fill('make it sunset');
  await page.waitForFunction(() => window.log.some(item => item.url.endsWith('/jobs') && !item.body)); // freshness loaded
  await create.click();
  await page.getByLabel('New clip version').waitFor({ timeout: 15000 }).catch(async e => { console.log(errors, await page.locator('dialog').innerText(), JSON.stringify(await page.evaluate(() => window.log)).slice(0,1500)); throw e; });
  const log = await page.evaluate(() => window.log);
  const submit = log.find(item => item.body?.action === 'submit');
  assert.equal(submit.body.kind, 'video'); assert.equal(submit.body.shotVideo.shotId, 'p'); assert.equal(submit.body.shotVideo.storyboardId, 'b');
  assert.match(submit.body.shotVideo.editInstruction, /Change: sunset light/);
  assert.equal(log.some(item => item.body?.action === 'shotVideoSelection'), false, 'must not replace the original automatically');
  await page.getByRole('button', { name: 'Use this version in my film' }).click();
  await page.getByText(/now in your film/).waitFor({ timeout: 5000 }).catch(async e => { console.log(await page.locator('dialog').innerText(), JSON.stringify(await page.evaluate(() => window.log.slice(-3)))); throw e; });
  const after = await page.evaluate(() => window.log);
  const relink = after.find(item => item.body?.operation === 'relink'); assert.equal(relink.body.clipId, 'c'); assert.equal(relink.body.expectedRevision, 3);
  assert.deepEqual(errors, []);
  await browser.close();
  console.log('PASS: edit-by-description tab organizes a plain request, queues one new video take, keeps the original until the user chooses it, then relinks the clip.');
})().catch(error => { console.error(error); process.exit(1); });
