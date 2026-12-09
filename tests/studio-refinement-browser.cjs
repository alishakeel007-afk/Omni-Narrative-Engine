const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const esbuild = require('esbuild');
const {chromium, expect} = require('@playwright/test');
const {loadTs} = require('../scripts/test-studio.cjs');
const {normalizeStudioState} = loadTs('types/studio.ts');

// Actual four-stage screen and Setup components; only auth, Next routing,
// network providers and persistence are replaced. No .env or live API access.
const phase = process.argv.includes('--before') ? 'before' : 'after';
const stages = process.argv.includes('--stage2') ? ['script'] : process.argv.includes('--stage3') ? ['generate'] : process.argv.includes('--stage4') ? ['edit'] : ['script','generate','edit'];
const layoutViewports = [{width:1280,height:720},{width:1366,height:768},{width:1920,height:1080},{width:2560,height:1440},{width:3440,height:1440},{width:1024,height:768},{width:768,height:1024},{width:390,height:844}];
const out = path.resolve('deliverables/studio-refinement', phase);
fs.mkdirSync(out, {recursive:true});
const sessions = new Map(), requests = [], errors = [], checks = [];
function fixture(id) {
 const step=id.split('-')[0], empty=id.includes('empty');const chars=[{id:'c1',name:'Alex',appearance:'Short dark hair, blue shirt',locked:true,referenceId:'r1',wardrobeDefault:'Blue shirt',references:[{id:'r1',kind:'image'}]},{id:'c2',name:'Maya',appearance:'Brown hair, plaid shirt',locked:true,referenceId:'r2',references:[{id:'r2',kind:'image'}]}];
 const scenes=empty?[]:['The last stretch','System error','The upload'].map((title,i)=>({id:'s'+i,title,description:'An engineer works at a computer in the research laboratory.',visualAction:'Alex types at his workstation while Maya checks the monitors.',characterIds:['c1','c2'],dialogues:[{id:'d'+i,character:'Alex',speakerIds:['c1'],text:'We still have time.'}],takes:[],plannedShots:[0,1].map(j=>({id:'p'+i+j,sceneId:'s'+i,visualAction:j?'Maya turns toward the main monitor.':'Alex sits at the desk and types on the keyboard.',startingFrame:'Seated at the workstation, hands on the keyboard.',camera:'Medium shot',expectedSeconds:j?5:4,characterIds:[j?'c2':'c1'],dialogueIds:j?[]:['d'+i],wardrobe:{},referenceIds:[]}))}));
 const boards=scenes.flatMap(sc=>sc.plannedShots.map(sh=>({id:'b'+sh.id,sceneId:sc.id,shotId:sh.id,status:'complete',assetId:'asset-'+sh.id,assetUrl:'/fixture.jpg',fingerprint:'f',approvedFingerprint:'f',approvedAt:'2026-12-01T00:00:00Z',createdAt:'2026-12-01T00:00:00Z'})));
 const takes=scenes.flatMap(sc=>sc.plannedShots.map(sh=>({id:'v'+sh.id,sceneId:sc.id,shotId:sh.id,status:'complete',assetId:'asset-'+sh.id,assetUrl:'/fixture.mp4',duration:7,nativeAudio:true,storyboardId:'b'+sh.id,createdAt:'2026-12-01T00:00:00Z',wardrobe:{}})));
 const state=normalizeStudioState({version:1,revision:3,step,title:empty?'Untitled story':'Final Deadline - synthetic review',premise:'Two engineers race to restore a research laboratory before midnight.',roughIdea:'A research laboratory loses power.',language:'en',sourceScript:'INT. LABORATORY ? NIGHT. Alex works at a desk. ALEX: We still have time.',storyInputMode:'script',creativeBrief:{genre:'Drama'},characters:empty?[]:chars,scenes,messages:[],storyboards:boards,selectedStoryboards:Object.fromEntries(boards.map(b=>[JSON.stringify([b.sceneId,b.shotId]),b.id])),shotVideoTakes:takes,selectedShotVideos:Object.fromEntries(takes.map(t=>[JSON.stringify([t.sceneId,t.shotId]),t.id]))});
 if(step==='edit'&&!empty){const {appendSelectedShots}=loadTs('lib/film/shot-timeline.ts');state.clips=appendSelectedShots(state).clips;state.shotVideoTakes[0].requiresTrimReview=true;state.clips[2].texts=[{text:'Authored caption',start:0,end:2,x:.5,y:.88,size:32,color:'#ffffff'}];}return state;
}
const getSession=id=>{if(!sessions.has(id))sessions.set(id,fixture(id));return sessions.get(id)};
(async()=>{
  const built=await esbuild.build({stdin:{loader:'tsx',resolveDir:process.cwd(),contents:`import React from 'react';import{createRoot}from'react-dom/client';import Screen from './screens/FilmStudioScreen';import{Navbar}from'./components/navbar';import{ConfirmationProvider}from'./components/ui/confirmation';createRoot(document.getElementById('root')).render(<ConfirmationProvider><><Navbar/><div className="relative"><Screen/></div></></ConfirmationProvider>);`},
    bundle:true,write:false,platform:'browser',format:'iife',jsx:'automatic',alias:{'@':process.cwd()},define:{'process.env.NODE_ENV':'"production"'},
    plugins:[{name:'isolated-studio',setup(build){
      build.onLoad({filter:/\.tsx$/},args=>{if(phase!=='before')return;const relative=path.relative(process.cwd(),args.path).split(path.sep).join('/');const snapshot=path.resolve('deliverables/studio-refinement/before',relative.replaceAll('/','__')+'.snapshot');if(fs.existsSync(snapshot))return{contents:fs.readFileSync(snapshot,'utf8'),loader:'tsx'};});
      build.onResolve({filter:/^next\/navigation$/},()=>({path:'navigation',namespace:'fixture'}));
      build.onResolve({filter:/^next\/link$/},()=>({path:'link',namespace:'fixture'}));
      build.onResolve({filter:/^@\/context\/AuthContext$/},()=>({path:'auth',namespace:'fixture'}));
      build.onResolve({filter:/^@\/components\/protected-route$/},()=>({path:'protected',namespace:'fixture'}));
      build.onResolve({filter:/^@\/lib\/auth\/studio-fetch$/},()=>({path:'fetch',namespace:'fixture'}));
      build.onLoad({filter:/.*/,namespace:'fixture'},({path:p})=>({loader:'jsx',resolveDir:process.cwd(),contents:p==='navigation'?`const router={push:p=>{window.__navigation=p},replace:p=>{window.__navigation=p}};export const useRouter=()=>router;export const usePathname=()=>location.pathname;export const useParams=()=>({id:location.pathname.split('/').pop()});`:p==='protected'?`export const ProtectedRoute=({children})=>children;`:p==='link'?`import React from 'react';export default function Link({children,href,...props}){return <a href={href} {...props}>{children}</a>}`:p==='auth'?`export const useAuth=()=>({currentUser:{id:'fixture-owner',name:'Studio Owner',email:'owner@example.test'},loading:false,logout:async()=>{}});`:`export const studioFetch=(...args)=>window.fetch(...args);`}));
    }}]});
  const compiled=await require('postcss')([require('tailwindcss')]).process(fs.readFileSync('app/globals.css','utf8'),{from:path.resolve('app/globals.css')});
  const css=compiled.css+fs.readFileSync(phase==='before'?'deliverables/studio-refinement/before/app__public.css.snapshot':'app/public.css','utf8')+fs.readFileSync('app/studio.css','utf8')+`\n@font-face{font-family:Manrope;src:url('/fonts/Manrope.ttf')} :root{--font-body:Manrope}body{margin:0;font-family:Manrope,sans-serif}`;
  const server=http.createServer(async(req,res)=>{
    const url=new URL(req.url,'http://localhost');
    const send=(obj,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(obj))};
    if(url.pathname==='/bundle.js'){res.writeHead(200,{'Content-Type':'text/javascript'});return res.end(built.outputFiles[0].text)}
    if(url.pathname==='/style.css'){res.writeHead(200,{'Content-Type':'text/css'});return res.end(css)}
    if(url.pathname.startsWith('/api/')){
      const id=url.pathname.split('/')[3];const state=getSession(id);
      if(url.pathname.endsWith('/trained-characters')){
        if(id.includes('library-recovery')&&!sessions.get(id+'-library-attempt')){sessions.set(id+'-library-attempt',true);return send({error:'Fixture outage'},503);}
        await new Promise(r=>setTimeout(r,150));
        return send({characters:id.includes('library-available')?[
          {id:'ready-fixture',name:'Registered fixture',description:'Synthetic ready registry entry',previewUrl:'/posters/style-custom.svg',availability:'ready',artifactId:'fixture-artifact',artifactVersion:'1'},
          {id:'unavailable-fixture',name:'Unavailable fixture',description:'Not deployed',previewUrl:'/posters/style-custom.svg',availability:'unavailable',artifactId:'not-ready',artifactVersion:'1'}]:[]});
      }
      if(req.method==='GET'){
 if(url.searchParams.has('shotVideoId')){res.setHeader('Content-Type','video/mp4');return res.end(fs.readFileSync('deliverables/final-qa/seven.mp4'));}
 if(url.pathname.endsWith('/reference')||url.pathname.includes('/media')){res.setHeader('Content-Type','image/jpeg');return res.end(fs.readFileSync('public/posters/ltx-hero-20s.jpg'));}
 return send({state,jobs:[],storyboardFresh:Object.fromEntries((state.storyboards||[]).map(b=>[b.id,true])),shotVideoFresh:Object.fromEntries((state.shotVideoTakes||[]).map(t=>[t.id,true]))});}
      let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw||'{}');requests.push({id,body});
      if(id.includes('save-failure'))return send({error:'Fixture save failed. Your draft is still here.'},503);
      if(body.action==='assist'){await new Promise(r=>setTimeout(r,120));return send({assist:{reply:'A suggestion for your story.',value:'A lighthouse keeper receives a message from tomorrow.'}});}
      if(body.action==='script'){await new Promise(r=>setTimeout(r,1000));state.scenes=[{id:'built',title:'The arrival',description:'A signal arrives.',characterIds:[],dialogues:[],takes:[]}];}
      if(body.action==='clipEdit'){const op=body.operation;if(op.kind==='subtitles')state.filmSubtitles=op.mode;else {const lib=loadTs('lib/film/edit.ts');const result=op.kind==='trim'?lib.trimClip(state,state.clips,op.clipId,op):op.kind==='reviewFilmRanges'?lib.reviewFilmRanges(state,state.clips):null;if(result?.problem)return send({error:result.problem},400);if(result)state.clips=result.clips;}}
      if(body.patch){const {storyPlan,setupCharacters,...rest}=body.patch;Object.assign(state,rest);if(storyPlan)state.storyPlan=Object.fromEntries(Object.entries(storyPlan).filter(([,v])=>v!==null));if(setupCharacters)state.characters=[...state.characters.filter(c=>!c.setupDefined),...setupCharacters.map(c=>({...state.characters.find(old=>old.id===c.id),...c,setupDefined:true}))];}
      state.revision++;return send({state});
    }
    const file=path.resolve('public','.'+url.pathname);const root=path.resolve('public')+path.sep;
    if(file.startsWith(root)&&fs.existsSync(file)&&fs.statSync(file).isFile()){res.setHeader('Content-Type',file.endsWith('.svg')?'image/svg+xml':file.endsWith('.ttf')?'font/ttf':file.endsWith('.png')?'image/png':'image/jpeg');return res.end(fs.readFileSync(file))}
    res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>');
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}`;
  let browser;
  try{
    browser=await chromium.launch({headless:true});
    const page=await browser.newPage({viewport:{width:1366,height:768},deviceScaleFactor:1});page.setDefaultTimeout(7000);
    page.on('pageerror',e=>errors.push(e.message));
    // Fail closed on every off-fixture network request, including providers.
    await page.route('**/*',r=>r.request().url().startsWith(base)?r.continue():r.abort());
    const metrics=[];
    for(const stage of stages){
      await page.goto(base+'/story/'+stage+'-default');await expect(page.locator('.studio-workspace-main')).toBeVisible();await page.evaluate(()=>document.fonts.ready);if(stage==='edit'&& !process.argv.includes('--before'))await page.waitForFunction(()=>document.querySelector('.pro-preview video[data-active="true"]')?.readyState>=2);
      for(const size of layoutViewports.filter(v=>v.width!==3440)){
        await page.setViewportSize(size);await page.locator('.studio-workspace-main').evaluate(e=>e.scrollTop=0);await page.screenshot({path:path.join(out,stage+'-'+size.width+'x'+size.height+'.png'),fullPage:false});
        const m=await page.evaluate(()=>({width:innerWidth,height:innerHeight,scale:visualViewport.scale,scrollWidth:document.documentElement.scrollWidth,workspace:document.querySelector('.studio-workspace-main').getBoundingClientRect().toJSON()}));metrics.push({stage,...m});assert(m.scrollWidth<=m.width+1,'No horizontal overflow: '+stage+' '+m.width);assert.equal(m.scale,1);
      }
      await page.setViewportSize({width:1366,height:768});
      if(stage==='script'){
        await page.getByRole('button',{name:'Edit Story',exact:true}).click();await expect(page.getByLabel('Story title',{exact:true})).toBeVisible();await page.locator('.story-overview-edit').scrollIntoViewIfNeeded();await page.screenshot({path:path.join(out,'story-editor.png')});
        if(phase!=='before'){await page.locator('.story-shot-outline summary').first().click();await expect(page.locator('.story-shot-outline').first()).toContainText('keyboard');await page.screenshot({path:path.join(out,'shot-outline.png')});}
        if(phase!=='before'){
          const title=page.getByLabel('Story title',{exact:true});await title.fill('Unsaved title');await page.locator('.story-cast-card').nth(1).click();await page.getByRole('alertdialog').getByRole('button',{name:'Continue without saving'}).click();await expect(title).toHaveValue('Unsaved title');await title.fill(getSession('script-default').title);
          await page.locator('.story-cast-card').nth(1).click();await expect(page.locator('.character-editor:not([hidden])').getByLabel('Character name',{exact:true})).toHaveValue('Maya');
          await page.locator('.character-library-card').first().click();await page.getByRole('button',{name:'Story Overview',exact:true}).click();await page.locator('.story-cast-card').nth(1).click();await expect(page.locator('.character-editor:not([hidden])').getByLabel('Character name',{exact:true})).toHaveValue('Maya');
        }
        await page.getByRole('button',{name:'Characters (2)',exact:true}).click();await expect(page.getByLabel('New character name')).toHaveCount(0);await page.locator('.character-editor:not([hidden]) .character-editor-fields').evaluate(e=>e.scrollIntoView({block:'start'}));await page.screenshot({path:path.join(out,'character-panel.png')});
        await page.getByRole('button',{name:'Advanced Directing (optional)',exact:true}).click();await expect(page.getByText('AI-Assisted Direction',{exact:true})).toBeVisible();await page.screenshot({path:path.join(out,'advanced-directing.png')});await page.locator('.director-category-tabs').scrollIntoViewIfNeeded();await page.screenshot({path:path.join(out,'advanced-camera.png')});
        await page.getByRole('button',{name:'Scenes & Shots (3)',exact:true}).click();await expect(page.getByRole('heading',{name:'Scenes and independent cinematic shots'})).toBeVisible();await page.locator('.shot-detail:not([hidden])').first().evaluate(e=>e.scrollIntoView({block:'start'}));await page.screenshot({path:path.join(out,'shot-editor.png')});
        checks.push('Story editor, cast manager, directing and shot editor retained');
      }
      if(stage==='generate'){
        await page.locator('.film-batch-gallery').first().scrollIntoViewIfNeeded();await page.screenshot({path:path.join(out,'production-gallery.png')});
        await page.locator('.film-batch-image').first().click();await expect(page.getByRole('dialog',{name:/Storyboard preview/})).toBeVisible();await page.screenshot({path:path.join(out,'storyboard-preview.png')});await page.getByRole('button',{name:'Close preview',exact:true}).click();
        await page.getByRole('button',{name:'Open shot controls',exact:true}).first().click();await expect(page.getByRole('button',{name:'Back to Gallery',exact:true})).toBeVisible();await page.locator('.production-preview').scrollIntoViewIfNeeded();await page.screenshot({path:path.join(out,'production-inspector.png')});checks.push('Actual storyboard gallery, large preview and shot inspector, without approving or generating');
      }
      if(stage==='edit'&&phase!=='before'){
        await page.locator('.pro-header').evaluate(e=>e.scrollIntoView({block:'start'}));await page.screenshot({path:path.join(out,'editor-workspace.png')});
        const inspector=page.locator('.pro-inspector');await expect(inspector).not.toHaveAttribute('open','');await inspector.locator(':scope > summary').click();await expect(page.getByLabel('Source end (s)',{exact:true})).toBeVisible();await page.screenshot({path:path.join(out,'clip-controls.png')});await inspector.locator(':scope > summary').click();
        await page.getByRole('button',{name:'Export Film',exact:true}).click();await expect(page.getByText('REVIEW REQUIRED',{exact:true})).toBeVisible();await page.screenshot({path:path.join(out,'film-range-review.png')});await page.keyboard.press('Escape');
        const handle=page.getByRole('button',{name:'Trim the end of clip 1',exact:true});await handle.scrollIntoViewIfNeeded();const box=await handle.boundingBox(),scale=Number(await page.locator('.pro-track').getAttribute('data-scale'));await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+box.width/2-3*scale,box.y+box.height/2,{steps:12});await page.mouse.up();await expect.poll(()=>getSession('edit-default').clips[0].sourceOut).toBe(4);assert.equal(getSession('edit-default').clips[0].trimReview,JSON.stringify(['vp00',0,4]));
        await page.getByRole('button',{name:'Export Film',exact:true}).click();await expect(page.getByLabel('Film subtitles')).toBeVisible();await page.getByLabel('Film subtitles').selectOption('with');await expect(page.getByLabel('Film subtitles')).toHaveValue('with');await expect(page.getByText('READY TO EXPORT',{exact:true})).toBeVisible();await page.screenshot({path:path.join(out,'export-subtitles.png')});assert.equal(getSession('edit-default').clips[2].texts[0].text,'Authored caption');
        await page.getByLabel('Film subtitles').selectOption('without');await expect(page.getByLabel('Film subtitles')).toHaveValue('without');assert.equal(getSession('edit-default').clips[2].texts[0].text,'Authored caption');await page.keyboard.press('Escape');
        const savedClips=JSON.stringify(getSession('edit-default').clips);
        for(const [index,selector] of [[0,'.setup-refined'],[1,'.script-refined'],[2,'.produce-refined'],[3,'.pro-editor']]){await page.locator('.story-progress-stage button').nth(index).click();await expect(page.locator(selector)).toBeVisible();await expect(page.locator('body')).toHaveCSS('background-color','rgb(16, 20, 17)');}assert.equal(JSON.stringify(getSession('edit-default').clips),savedClips);
        await page.goto(base+'/story/edit-save-failure');await expect(page.locator('.pro-editor')).toBeVisible();await page.getByRole('button',{name:'Export Film',exact:true}).click();await page.getByLabel('Film subtitles').selectOption('with');await expect(page.getByText('The subtitle preference was not saved.',{exact:false})).toBeVisible();await expect(page.getByLabel('Film subtitles')).toHaveValue('');await page.keyboard.press('Escape');
        checks.push('Collapsed clip controls, direct 7-to-4 trim, film subtitle preference, failed-save recovery, retained manual captions and four-stage navigation; no render request');
      }
      await page.goto(base+'/story/'+stage+'-empty');await expect(page.locator('.studio-workspace-main')).toBeVisible();await page.screenshot({path:path.join(out,stage+'-empty.png')});
    }
    fs.writeFileSync(path.join(out,'dimensions.json'),JSON.stringify(metrics,null,2));assert.deepEqual(errors,[]);fs.writeFileSync(path.join(out,'results.json'),JSON.stringify({checks,errors,scope:'Actual styled screen with fixture auth/persistence/providers; no live service calls'},null,2));console.log('PASS: styled studio '+phase+' '+stages.join(', '));
  }finally{await browser?.close();server.closeAllConnections();await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1});
