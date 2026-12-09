const { chromium } = require('playwright');
const esbuild = require('esbuild');
const assert = require('node:assert/strict');
(async () => {
  const built = await esbuild.build({stdin:{resolveDir:process.cwd(),sourcefile:'return-fixture.tsx',loader:'tsx',contents:`
    import React,{useState} from 'react';import{createRoot}from'./tests/confirmation-root';
    import{StoryboardPanel}from'./components/film/storyboard-panel';import{PlannedShotsEditor}from'./components/film/planned-shots-editor';
    const shots=['a','b'].map(id=>({id,sceneId:'s',visualAction:'Action '+id,camera:'Wide',expectedSeconds:5,dialogueIds:[],characterIds:[],wardrobe:{},referenceIds:[]}));
    function App(){const[stage,setStage]=useState('production');const[context,setContext]=useState<any>();const[state,setState]=useState<any>({revision:0,characters:[],scenes:[{id:'s',title:'Room',description:'Room',characterIds:[],dialogues:[],takes:[],plannedShots:shots}],storyboards:[{id:'board',sceneId:'s',shotId:'b',status:'complete',assetId:'asset',assetUrl:'asset',fingerprint:'f',approvedFingerprint:'f',approvedAt:'now'}],shotVideoTakes:[],selectedStoryboards:{[JSON.stringify(['s','b'])]:'board'},selectedShotVideos:{}});
      if(stage==='script')return <><PlannedShotsEditor scene={state.scenes[0]} state={state} initialShotId={context.shotId} onShotChange={id=>setContext({...context,shotId:id})} save={async body=>{setState({...state,revision:state.revision+1,scenes:[{...state.scenes[0],plannedShots:body.shots}]});return true}}/><button onClick={()=>setStage('production')}>Return to production</button><button onClick={()=>{setState({...state,scenes:[{...state.scenes[0],plannedShots:state.scenes[0].plannedShots.filter(shot=>shot.id!==context.shotId)}]});setStage('production')}}>Remove selected fixture</button></>;
      return <StoryboardPanel projectId='w' state={state} jobs={[]} fresh={{board:true}} ready onState={setState} refresh={async()=>{}} initialSceneId={context?.sceneId} returnContext={context} onContextConsumed={()=>setContext(undefined)} onPlanShots={(scene,value)=>{setContext(value);setStage('script')}}/>}
    createRoot(document.getElementById('root')!).render(<App/>);`},bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',alias:{'@':process.cwd()},define:{'process.env.NODE_ENV':'"test"'}});
  const browser=await chromium.launch({headless:true});
  try {const page=await browser.newPage();await page.route('http://localhost:31988/**',r=>r.fulfill({contentType:'text/html',body:'<div id="root"></div>'}));await page.goto('http://localhost:31988');await page.addScriptTag({content:built.outputFiles[0].text});
    await page.getByRole('button',{name:'2. Videos'}).click();await page.getByRole('button',{name:'Open shot controls'}).first().click();
    await page.getByRole('button',{name:'Edit shot plan'}).click();
    assert.equal(await page.locator('section.shot-detail:visible textarea').first().inputValue(),'Action b');
    await page.locator('section.shot-detail:visible textarea').first().fill('Updated b');
    await page.getByRole('button',{name:'Save shot plan'}).click();await page.getByText('Shot plan saved.').waitFor();
    await page.getByRole('button',{name:'Return to production'}).click();
    assert(await page.getByRole('button',{name:'Back to Gallery'}).isVisible());assert.equal(await page.getByRole('button',{name:'2. Videos'}).getAttribute('aria-current'),'page');assert(await page.getByRole('button',{name:'Generate video',exact:true}).isVisible());
    assert(await page.locator('.production-preview-caption').getByText('Updated b').isVisible());
    await page.getByRole('button',{name:'Edit shot plan'}).click();
    await page.getByRole('button',{name:/Shot 1/}).click();
    await page.getByRole('button',{name:'Return to production'}).click();
    assert(await page.locator('.production-preview-caption').getByText('Action a').isVisible(), 'newer shot selection takes precedence');
    await page.getByRole('button',{name:'Edit shot plan'}).click();await page.getByRole('button',{name:'Remove selected fixture'}).click();
    assert.equal(await page.getByRole('button',{name:'Back to Gallery'}).isVisible(),false);
    assert(await page.getByRole('button',{name:'Open shot controls'}).first().isVisible());
    console.log('PASS: restore exact shot and phase after save; removed shot falls back to gallery.');
  } finally {await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
