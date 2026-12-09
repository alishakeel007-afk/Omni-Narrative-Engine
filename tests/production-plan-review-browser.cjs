const assert = require('node:assert/strict');
const esbuild = require('esbuild');
const path = require('node:path');
const {chromium} = require('playwright');

(async () => {
  const built = await esbuild.build({
    stdin: {
      resolveDir: process.cwd(), sourcefile: 'production-plan-review-harness.tsx', loader: 'tsx',
      contents: `
        import React,{useState} from 'react';
        import {createRoot} from 'react-dom/client';
        import {ProductionPlanReview} from './components/film/production-plan-review';
        const initial={revision:5,storyPlan:{targetSeconds:120},characters:[],scenes:[{id:'s',title:'Arrival',takes:[],plannedShots:[{id:'p',expectedSeconds:45}]}]};
        window.requests=[];
        window.fetch=async(_url,init)=>{const request=JSON.parse(init.body);window.requests.push(request);if(request.action==='preview'){const plan=request.plan;return{ok:true,json:async()=>({summary:{planned:plan.scenes.flatMap(scene=>scene.shots).reduce((sum,shot)=>sum+shot.expectedSeconds,0),target:plan.targetSeconds},scenes:plan.scenes.map((scene,index)=>({id:scene.id,title:'Scene '+(index+1),dialogues:scene.dialogues,shots:scene.shots}))})}}if(request.action==='prepare')return{ok:true,json:async()=>({plan:{version:'production-plan-v1',targetSeconds:150},summary:{planned:146,target:150},scenes:[{id:'s',title:'Arrival',dialogues:[{id:'l',character:'Ali',text:'The clock is stopped.'}],shots:[{id:'p',expectedSeconds:146,visualAction:'Ali finds a photograph.',startingFrame:'Ali alone beside the bench.',camera:'Close-up',purpose:'Reveal the clue.',characterIds:[],dialogueIds:['l']}]}]})};return{ok:true,json:async()=>({state:{...window.currentState,revision:6,storyPlan:{targetSeconds:150}}})}};
        function App(){const[state,setState]=useState(initial);window.currentState=state;return <ProductionPlanReview projectId="w" state={state as any} onState={setState as any}/>};
        createRoot(document.getElementById('root')!).render(<App/>);
      `,
    },
    bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic',
    alias: {'@': process.cwd()}, define: {'process.env.NODE_ENV': '"test"'},
  });
  const browser = await chromium.launch({headless:true});
  try {
    const page = await browser.newPage();
    await page.route('http://localhost:31978/**', route => route.fulfill({status:200,contentType:'text/html',body:'<div id="root"></div>'}));
    await page.goto('http://localhost:31978');
    await page.addScriptTag({content:built.outputFiles[0].text});
    await page.evaluate(() => { window.confirm = () => true; });
    assert.match(await page.getByRole('status').innerText(), /45.0s planned versus 120.0s requested/);
    await page.getByRole('button',{name:'Review or expand duration plan'}).click();
    // A self-contained synthetic plan exercises the same import gate without private project data.
    let shotIndex = 0;
    const plan = {version:'production-plan-v1',targetSeconds:150,scenes:Array.from({length:9},(_,sceneIndex)=>({id:`scene-${sceneIndex}`,dialogues:[],shots:Array.from({length:sceneIndex<6?3:2},()=>({id:`shot-${++shotIndex}`,expectedSeconds:shotIndex<=2?7:6,visualAction:'A light flashes.',startingFrame:'The light is dark.',camera:'Close-up',characterIds:[],dialogueIds:[]}))}))};
    await page.getByLabel('Load proposed shot plan').setInputFiles({name:'plan.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(plan))});
    await page.getByText('146.0s proposed · target 150s · 24 shots').waitFor();
    const imported = await page.evaluate(() => window.requests);
    assert.deepEqual(imported.map(item=>item.action), ['preview'], 'Importing the prepared JSON must not request AI planning.');
    assert.equal(imported[0].plan.scenes.length, 9);
    assert.equal(imported[0].plan.scenes.reduce((sum,scene)=>sum+scene.shots.length,0), 24);
    const apply = page.getByRole('button',{name:'Apply reviewed production plan'});
    assert(await apply.isDisabled(), 'The imported proposal must remain behind the review gate.');
    await page.getByRole('checkbox').check();
    await apply.click();
    await page.waitForFunction(() => window.currentState.revision === 6);
    assert.deepEqual(await page.evaluate(() => window.requests.map(item=>item.action)), ['preview','apply']);

    await page.reload();
    await page.addScriptTag({content:built.outputFiles[0].text});
    await page.evaluate(() => { window.confirm = () => true; });
    await page.getByRole('button',{name:'Review or expand duration plan'}).click();
    const aiApply = page.getByRole('button',{name:'Apply reviewed production plan'});
    await page.getByRole('button',{name:'Prepare expanded coverage proposal (AI)'}).click();
    await page.getByText('146.0s proposed · target 150s · 1 shots').waitFor();
    assert(await aiApply.isDisabled(), 'The user must review before the proposal can be applied.');
    await page.getByRole('checkbox').check();
    assert(await aiApply.isEnabled());
    await aiApply.click();
    await page.waitForFunction(() => window.currentState.revision === 6);
    assert.deepEqual(await page.evaluate(() => window.requests.map(item => item.action)), ['prepare','apply']);
    console.log('PASS: prepared JSON import and apply without AI; short-plan warning, explicit expansion action and reviewed AI proposal apply. Network is mocked.');
  } finally { await browser.close(); }
})().catch(error => {console.error(error);process.exitCode = 1;});
