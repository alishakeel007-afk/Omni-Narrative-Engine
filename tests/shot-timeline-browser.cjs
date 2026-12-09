const {
    chromium
  } = require('playwright'),
  esbuild = require('esbuild'),
  assert = require('node:assert/strict');
(async () => {
  const built = await esbuild.build({
    stdin: {
      resolveDir: process.cwd(),
      sourcefile: 'timeline-harness.tsx',
      loader: 'tsx',
      contents: `import React,{useState}from'react';import{createRoot}from'./tests/confirmation-root';import{GenerateStep}from'./components/film/generate-step';import{EditStep}from'./components/film/edit-step';import{appendSelectedShots}from'./lib/film/shot-timeline';import{moveClip}from'./lib/film/edit';import{normalizeStudioState}from'./types/studio';const shot=id=>({id,sceneId:'s',visualAction:'Door',dialogueIds:[],characterIds:[],expectedSeconds:5,camera:'Wide',wardrobe:{},referenceIds:[]});const take=(id,shotId)=>({id,sceneId:'s',shotId,assetId:id,assetUrl:'https://demo.supabase.co/'+id+'.mp4',duration:5,status:'complete',prompt:'',createdAt:'now'});function App(){const[state,setState]=useState(normalizeStudioState({revision:1,title:'Film',step:'generate',language:'en',characters:[],scenes:[{id:'s',title:'Room',description:'Door',characterIds:[],dialogues:[],takes:[],plannedShots:[shot('p1'),shot('p2')]}],messages:[],clips:[],shotVideoTakes:[take('a','p1'),take('b','p2')],selectedShotVideos:{[JSON.stringify(['s','p1'])]:'a',[JSON.stringify(['s','p2'])]:'b'}} as any));window.fetch=async(u,o)=>{if(u.endsWith('/jobs'))return{ok:true,json:async()=>({jobs:[],storyboardFresh:{},shotVideoFresh:{a:true,b:true},state})} as any;if(u.endsWith('/render')){localStorage.setItem('export','requested');return{ok:true,json:async()=>({job:{status:'queued'},state})} as any}const body=JSON.parse(o.body);if(body.action==='shotTimeline'){const r=appendSelectedShots(state as any,body.sceneId,body.shotId) as any;if(r.problem)return{ok:false,json:async()=>({error:r.problem})} as any;return{ok:true,json:async()=>({state:{...state,clips:r.clips,step:'edit',revision:2}})} as any}return{ok:false,json:async()=>({error:'Unsupported'})} as any};const onEdit=async(o)=>{if(o.kind==='move'){const r=moveClip(state.clips,o.clipId,o.toIndex) as any;setState({...state,clips:r.clips});return true}return false};return state.step==='generate'?<GenerateStep projectId="w" state={state} onState={setState} onAssemble={async()=>true} onSelect={async()=>true} onReview={async()=>true} onGoToStep={()=>{}} onLockAll={async()=>true}/>:<EditStep projectId="w" state={state} onState={setState} onEdit={onEdit} onBackToGenerate={()=>{}}/>};createRoot(document.getElementById('root')!).render(<App/>);`
    },
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    jsx: 'automatic',
    alias: {
      '@': process.cwd()
    },
    define: {
      'process.env.NODE_ENV': '"test"',
      'process.env': '{}'
    }
  });
  const browser = await chromium.launch({
    headless: true
  });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(4000);
    page.on('dialog', dialog => dialog.accept());
    await page.route('http://localhost:31998/**', r => {
      const url=new URL(r.request().url());
      if(url.searchParams.has('shotVideoId')) return r.fulfill({status:200,contentType:'video/mp4',body:require('node:fs').readFileSync('deliverables/final-qa/five.mp4')});
      return r.fulfill({status:200,contentType:'text/html',body:'<div id="root"></div>'});
    });
    page.on('pageerror', e => console.error('PAGE:', e.message));
    await page.goto('http://localhost:31998');
    await page.addStyleTag({
      content: require('node:fs').readFileSync('app/public.css', 'utf8')
    });
    await page.addScriptTag({
      content: built.outputFiles[0].text
    });
    await page.getByRole('button', {
      name: 'Assemble Film & Continue'
    }).click();
    await page.getByRole('heading', {
      name: 'Film',
      exact: true
    }).waitFor();
    await page.waitForFunction(()=>document.querySelector('.pro-preview video[data-active="true"]')?.src.includes("shotVideoId=a"));
    assert.match(await page.locator('.pro-preview video[data-active="true"]').getAttribute('src'), /shotVideoId=a/);
    assert.equal(await page.getByRole('button', {
      name: 'Relink selected source',
      exact: true
    }).count(), 0);
    await page.locator('.pro-clip').nth(0).dragTo(page.locator('.pro-clip').nth(1));
    await page.getByRole('button', {
      name: /Timeline clip 1.*Shot 2/
    }).waitFor();
    await page.waitForFunction(()=>document.querySelector('.pro-preview video[data-active="true"]')?.src.includes("shotVideoId=b"));
    assert.match(await page.locator('.pro-preview video[data-active="true"]').getAttribute('src'), /shotVideoId=b/);
    await page.getByRole('button', {
      name: 'Export Film',
      exact: true
    }).click();
    await page.getByRole('button', {
      name: 'Export MP4'
    }).waitFor();
    await page.getByRole('button', {
      name: 'Export MP4'
    }).click();
    assert.equal(await page.evaluate(() => localStorage.getItem('export')), 'requested');
    console.log('PASS: selected shots to timeline, authorized preview, drag reorder, fresh-source relink guard and integrated export dialog.');
  } finally {
    await browser.close();
  }
})().catch(e => {
  console.error(e);
  process.exitCode = 1;
});
