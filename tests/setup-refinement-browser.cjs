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
const captureOnly = process.argv.includes('--capture-only');
const layoutOnly = process.argv.includes('--layout-only');
const phase = process.env.SETUP_CAPTURE_PHASE || 'proportions';
const layoutViewports = [{width:1280,height:720},{width:1366,height:768},{width:1920,height:1080},{width:2560,height:1440},{width:3440,height:1440},{width:1024,height:768},{width:768,height:1024},{width:390,height:844}];
const out = path.resolve('deliverables/setup-ui', phase);
fs.mkdirSync(out, {recursive:true});
const sessions = new Map(), requests = [], errors = [], checks = [], contrast = [];
async function dimensions(page){return page.evaluate(()=>{
  const selectors={navigation:'.setup-stage-navigation',workspace:'.studio-workspace-main',layout:'.setup-layout',main:'.setup-main-column',guidance:'.setup-brief-column',preview:'.style-1 .setup-style-art',textarea:'#story-idea',heading:'.setup-intro h2',action:'.setup-primary-action',button:'.setup-primary-action .decision-next'};
  return {viewport:{width:innerWidth,height:innerHeight,scale:visualViewport.scale,dpr:devicePixelRatio,scrollWidth:document.documentElement.scrollWidth},elements:Object.fromEntries(Object.entries(selectors).map(([key,sel])=>{const el=document.querySelector(sel);if(!el)return[key,null];const r=el.getBoundingClientRect(),s=getComputedStyle(el);return[key,{x:r.x,y:r.y,width:r.width,height:r.height,maxWidth:s.maxWidth,position:s.position,columns:s.gridTemplateColumns,fontSize:s.fontSize,aspectRatio:s.aspectRatio,zoom:s.zoom,transform:s.transform}]}))};
});}
function fixture(id) {
  const existing = id.startsWith('existing');
  return normalizeStudioState({version:1,revision:3,step:'setup',language:id.includes('legacy-language')?'ur':'en',title:existing?'Final Deadline · synthetic acceptance fixture':'Untitled story',
    premise:existing?'An engineer races to restore a laboratory before midnight.':'',
    sourceScript:existing?'INT. LABORATORY — NIGHT. Alex types at a workstation. A warning sounds. ALEX: We still have time.':'',
    storyInputMode:existing?'script':'idea',visualStyle:existing?'Watercolour dream':'',
    creativeBrief:existing?{genre:'Quiet fable',tone:'Melancholy',audience:'Family viewers',purpose:'Reflect',ending:'Open',setting:'A mountain laboratory in 2030'}:{},
    storyPlan:existing?{sceneCount:7,characterCount:2,targetSeconds:90}:{},
    characters:existing?[{id:'11111111-1111-4111-8111-111111111111',name:'Alex',appearance:'Short dark hair',setupDefined:true,locked:true,references:[{id:'ref-a',assetId:'ref-a',kind:'image'}]}]:[],
    scenes:existing?Array.from({length:10},(_,i)=>({id:'scene-'+i,title:'Scene '+(i+1),description:'A laboratory monitor flashes.',characterIds:['11111111-1111-4111-8111-111111111111'],dialogues:[],takes:[{id:'video-'+i,kind:'video',url:'/synthetic-not-fetched.mp4',assetId:'video-'+i}],plannedShots:[]})):[],
    storyboards:existing?Array.from({length:10},(_,i)=>({id:'board-'+i,sceneId:'scene-'+i,shotId:'shot-'+i,status:'complete',assetId:'board-'+i,fingerprint:'historical-'+i,approvedFingerprint:'historical-'+i,approvedAt:'2026-12-01T00:00:00Z',prompt:'Historical synthetic storyboard',referenceIds:['ref-a'],identityRevisions:[],recipeVersion:'film-bible-7',createdAt:'2026-12-01T00:00:00Z'})):[],
    shotVideoTakes:existing?Array.from({length:10},(_,i)=>({id:'shot-video-'+i,sceneId:'scene-'+i,shotId:'shot-'+i,storyboardId:'board-'+i,assetId:'shot-video-'+i,assetUrl:'/synthetic-not-fetched.mp4',status:'complete',fingerprint:'historical-video-'+i,prompt:'Historical synthetic video',startingImageAssetId:'board-'+i,identityRevisions:[],wardrobe:{},recipeVersion:'film-bible-7',provider:'modal-ltx',createdAt:'2026-12-01T00:00:00Z'})):[],messages:[],timeline:[],edits:{}});
}
const getSession=id=>{if(!sessions.has(id))sessions.set(id,fixture(id));return sessions.get(id)};
const summary = (page, text) => page.locator('summary').filter({hasText:text}).first();
async function open(page,text){console.log('Open:',text);const s=summary(page,text);if(await s.locator('..').getAttribute('open')===null)await s.click();}
async function capture(page,name){
  console.log('Capture:',name);
  if(name==='advanced')await summary(page,'Advanced Settings').scrollIntoViewIfNeeded();
  else if(['custom','trained'].includes(name))await page.locator('.setup-character-option').scrollIntoViewIfNeeded();
  else await page.locator('.studio-workspace-main').evaluate(el=>el.scrollTo({top:0,behavior:'instant'}));
  await page.screenshot({path:path.join(out,name+'.png'),fullPage:false});
  if(phase!=='before'){
    const scale=await page.evaluate(()=>({scale:visualViewport.scale,zoom:getComputedStyle(document.documentElement).zoom}));
    assert.equal(scale.scale,1,'Capture at 100% viewport scale');assert(['1','normal'].includes(scale.zoom),'No CSS zoom');
    if(['default','advanced','script','custom','trained','existing'].includes(name)){
      const original=page.viewportSize();
      for(const size of [{width:1280,height:720},{width:1366,height:768},{width:1920,height:1080}]){
        await page.setViewportSize(size);
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'No page overflow in capture state');
        await page.screenshot({path:path.join(out,`${name}-${size.width}x${size.height}.png`),fullPage:false});
        await page.screenshot({path:path.join(out,`${name}-${size.width}x${size.height}-full.png`),fullPage:true});
      }
      await page.setViewportSize(original);
    }
    const measured=await page.locator('.setup-refined').evaluate(root=>{
      const rgb=s=>(s.match(/[\d.]+/g)||[]).map(Number);
      const lum=c=>{const a=c.slice(0,3).map(n=>{n/=255;return n<=.04045?n/12.92:((n+.055)/1.055)**2.4});return .2126*a[0]+.7152*a[1]+.0722*a[2]};
      const results=[];const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
      while(walker.nextNode()){
        const t=walker.currentNode,el=t.parentElement;if(!t.textContent.trim()||!el.getClientRects().length||el.closest('[aria-hidden=true],button:disabled,fieldset:disabled'))continue;
        const style=getComputedStyle(el);if(style.visibility==='hidden')continue;
        let bg=el;while(bg&&rgb(getComputedStyle(bg).backgroundColor)[3]===0)bg=bg.parentElement;
        if(!bg)continue;const fg=rgb(style.color),back=rgb(getComputedStyle(bg).backgroundColor);if(fg.length<3||back.length<3)continue;
        const a=lum(fg),b=lum(back),ratio=(Math.max(a,b)+.05)/(Math.min(a,b)+.05);
        const large=parseFloat(style.fontSize)>=24||(parseFloat(style.fontSize)>=18.66&&Number(style.fontWeight)>=700);
        results.push({text:t.textContent.trim().slice(0,80),ratio:Number(ratio.toFixed(2)),minimum:large?3:4.5});
      }return results;
    });
    contrast.push({screenshot:name,textSamples:measured.length,failures:measured.filter(r=>r.ratio<r.minimum)});
  }
}

(async()=>{
  const built=await esbuild.build({stdin:{loader:'tsx',resolveDir:process.cwd(),contents:`import React from 'react';import{createRoot}from'react-dom/client';import Screen from './screens/FilmStudioScreen';import{Navbar}from'./components/navbar';import{ConfirmationProvider}from'./components/ui/confirmation';createRoot(document.getElementById('root')).render(<ConfirmationProvider><><Navbar/><div className="relative"><Screen/></div></></ConfirmationProvider>);`},
    bundle:true,write:false,platform:'browser',format:'iife',jsx:'automatic',alias:{'@':process.cwd()},define:{'process.env.NODE_ENV':'"production"'},
    plugins:[{name:'isolated-studio',setup(build){
      build.onResolve({filter:/^next\/navigation$/},()=>({path:'navigation',namespace:'fixture'}));
      build.onResolve({filter:/^next\/link$/},()=>({path:'link',namespace:'fixture'}));
      build.onResolve({filter:/^@\/context\/AuthContext$/},()=>({path:'auth',namespace:'fixture'}));
      build.onResolve({filter:/^@\/components\/protected-route$/},()=>({path:'protected',namespace:'fixture'}));
      build.onResolve({filter:/^@\/lib\/auth\/studio-fetch$/},()=>({path:'fetch',namespace:'fixture'}));
      build.onLoad({filter:/.*/,namespace:'fixture'},({path:p})=>({loader:'jsx',resolveDir:process.cwd(),contents:p==='navigation'?`const router={push:p=>{window.__navigation=p},replace:p=>{window.__navigation=p}};export const useRouter=()=>router;export const usePathname=()=>location.pathname;export const useParams=()=>({id:location.pathname.split('/').pop()});`:p==='protected'?`export const ProtectedRoute=({children})=>children;`:p==='link'?`import React from 'react';export default function Link({children,href,...props}){return <a href={href} {...props}>{children}</a>}`:p==='auth'?`export const useAuth=()=>({currentUser:{id:'fixture-owner',name:'Studio Owner',email:'owner@example.test'},loading:false,logout:async()=>{}});`:`export const studioFetch=(...args)=>window.fetch(...args);`}));
    }}]});
  const compiled=await require('postcss')([require('tailwindcss')]).process(fs.readFileSync('app/globals.css','utf8'),{from:path.resolve('app/globals.css')});
  const css=compiled.css+fs.readFileSync('app/public.css','utf8')+fs.readFileSync('app/studio.css','utf8')+`\n@font-face{font-family:Manrope;src:url('/fonts/Manrope.ttf')} :root{--font-body:Manrope}body{margin:0;font-family:Manrope,sans-serif}`;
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
      if(req.method==='GET')return send({state});
      let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw||'{}');requests.push({id,body});
      if(id.includes('save-failure'))return send({error:'Fixture save failed. Your draft is still here.'},503);
      if(body.action==='assist'){await new Promise(r=>setTimeout(r,120));return send({assist:{reply:'A suggestion for your story.',value:'A lighthouse keeper receives a message from tomorrow.'}});}
      if(body.action==='script'){await new Promise(r=>setTimeout(r,1000));state.scenes=[{id:'built',title:'The arrival',description:'A signal arrives.',characterIds:[],dialogues:[],takes:[]}];}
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
    const visit=async id=>{await page.goto(base+'/story/'+id);await expect(page.getByLabel('Story idea').or(page.getByLabel('Your existing script'))).toBeVisible();await page.evaluate(()=>document.fonts.ready);};
    const advanced=phase==='before'?'Creative Direction':'Advanced Settings';
    await visit('new-default');
    const layoutMeasurements=[];
    for(const size of layoutViewports){await page.setViewportSize(size);await page.locator('.studio-workspace-main').evaluate(el=>el.scrollTo({top:0,behavior:'instant'}));const measured=await dimensions(page);layoutMeasurements.push(measured);await page.screenshot({path:path.join(out,`layout-${size.width}x${size.height}.png`),fullPage:false});await page.locator('.setup-visual-section').evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}));await page.screenshot({path:path.join(out,`styles-${size.width}x${size.height}.png`),fullPage:false});}
    fs.writeFileSync(path.join(out,'dimensions.json'),JSON.stringify(layoutMeasurements,null,2));
    if(layoutOnly){console.log('PASS: rendered layout measurements at eight viewports.');return;}
    for(const m of layoutMeasurements){assert.equal(m.viewport.scale,1);assert(m.viewport.scrollWidth<=m.viewport.width,'No page overflow');assert.equal(m.elements.guidance,null,'Guidance card is removed');assert.equal(m.elements.action.position,'static','Primary action follows the form');if(m.viewport.width>=1280){assert(m.elements.navigation.width>=220&&m.elements.navigation.width<=240,'Balanced navigation rail');const frame=m.elements.workspace.width+m.elements.navigation.width;assert(frame<=1600,'Bounded overall workspace');assert(Math.abs(m.elements.navigation.x-(m.viewport.width-frame)/2)<=1,'Centered overall shell');assert(m.elements.preview.height<=140.1,'Compact thumbnails');assert(m.elements.main.width<=1100,'Bounded central form');}assert.equal(m.elements.workspace.transform,'none','No global scaling');}
    await page.setViewportSize({width:1366,height:768});
    await expect(page.getByText('What happens next?',{exact:true})).toHaveCount(0);await expect(page.getByText('Visual inspiration / illustrative image',{exact:true})).toHaveCount(0);await capture(page,'default');
    await open(page,advanced);await open(page,'More Creative Options');await capture(page,'advanced');
    await visit('new-script');await page.getByRole('button',{name:'I have a script',exact:true}).click();await page.getByLabel('Your existing script').fill('INT. LIGHTHOUSE — NIGHT. A keeper reads a message from tomorrow. KEEPER: This cannot be right.');await capture(page,'script');
    await page.getByRole('button',{name:'Define my own characters',exact:true}).click();await page.getByRole('button',{name:'Add character',exact:true}).click();await page.getByLabel('Name for character 1').fill('Elara');await page.getByLabel('Narrative role for character 1').fill('Lighthouse keeper');await capture(page,'custom');
    await page.getByRole('button',{name:/Choose from trained character library/}).click();await expect(page.getByText('No verified trained characters are available yet.',{exact:false})).toBeVisible();await capture(page,'trained');
    await visit('existing-capture');await capture(page,'existing');
    await page.setViewportSize({width:390,height:844});await visit('new-narrow');await capture(page,'narrow');
    if(!captureOnly){
      await expect(summary(page,'Advanced Settings').locator('..')).not.toHaveAttribute('open','');
      await expect(page.locator('body')).toHaveCSS('background-color','rgb(16, 20, 17)');
      await page.getByRole('button',{name:'Toggle navigation menu',exact:true}).click();await expect(page.getByRole('navigation',{name:'Primary navigation',exact:true})).toBeVisible();await page.getByRole('button',{name:'Toggle navigation menu',exact:true}).click();
      for(const viewport of [{width:1280,height:720},{width:1366,height:768},{width:1920,height:1080},{width:390,height:844}]){
        await page.setViewportSize(viewport);assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'No horizontal overflow');await capture(page,`viewport-${viewport.width}`);
        if(viewport.width>=1280){await expect(page.locator('.setup-primary-action .decision-next')).toHaveCount(1);await expect(page.locator('.setup-brief-column')).toHaveCount(0);await expect(page.locator('.setup-primary-action')).toHaveCSS('position','static');await expect(page.locator('.setup-stage-navigation')).toHaveCSS('position','fixed');}
      }
      checks.push('Styled new workspace and all four requested viewports; no horizontal overflow');
      await page.setViewportSize({width:1366,height:768});
      await visit('new-interactions');
      const activeNav=page.locator('header').getByRole('link',{name:'My stories',exact:true});await expect(activeNav).toHaveCSS('color','rgb(17, 24, 39)');await activeNav.hover();await expect(activeNav).toHaveCSS('color','rgb(255, 255, 255)');await page.getByRole('button',{name:'Open profile menu',exact:true}).click();await expect(page.getByRole('menu',{name:'Profile menu',exact:true})).toHaveCSS('background-color','rgb(21, 27, 22)');await expect(page.getByRole('menuitem',{name:'View Profile',exact:true})).toHaveCSS('color','rgb(248, 250, 252)');await expect(page.getByRole('menuitem',{name:'Change Password',exact:true})).toHaveCSS('color','rgb(248, 250, 252)');await page.keyboard.press('Escape');
      const build=page.getByRole('button',{name:'Build My Story',exact:true});
      await expect(build).toBeDisabled();
      await page.getByLabel('Story idea').fill('A lighthouse keeper receives an impossible message.');
      await expect(build).toBeEnabled();
      await page.getByRole('button',{name:'I have a script',exact:true}).click();
      await page.getByLabel('Your existing script').fill('x'.repeat(40));await expect(build).toBeDisabled();
      await page.getByLabel('Your existing script').fill('x'.repeat(41));await expect(build).toBeEnabled();
      await page.getByRole('button',{name:'I have an idea',exact:true}).click();await expect(page.getByLabel('Story idea')).toHaveValue('A lighthouse keeper receives an impossible message.');
      await page.getByRole('button',{name:'I have a script',exact:true}).click();await expect(page.getByLabel('Your existing script')).toHaveValue('x'.repeat(41));
      await page.getByRole('button',{name:'I have an idea',exact:true}).click();
      for(const name of ['Let Omni decide','Cinematic realism','Animation','Documentary','Film noir','Custom style']){const b=page.locator('.setup-style-grid').getByRole('button',{name,exact:true});await b.click();await expect(b).toHaveAttribute('aria-pressed','true');}
      await page.getByLabel('Custom visual style').fill('Ink and moonlight');
      const animationCard=page.locator('.setup-style-card.style-2');await animationCard.click();await expect(animationCard.locator('.setup-style-art img')).toBeVisible();await expect(animationCard).toHaveCSS('background-color','rgb(190, 242, 100)');await expect(animationCard.locator('strong')).toHaveCSS('color','rgb(17, 24, 39)');await page.locator('.setup-style-grid').getByRole('button',{name:'Custom style',exact:true}).click();await expect(page.getByLabel('Custom visual style')).toHaveValue('Ink and moonlight');
      const genre=page.getByRole('group',{name:'Genre',exact:true});
      for(const name of ['Let Omni decide','Science fiction','Drama','Mystery','Fantasy','Romance','Thriller','Comedy','Custom']){const b=genre.getByRole('button',{name,exact:true});await b.click();await expect(b).toHaveAttribute('aria-pressed','true');}
      await page.getByLabel('Custom genre').fill('Maritime fable');
      const target=page.getByLabel('Target film duration');
      for(const value of ['0','181']){await target.fill(value);await expect(target).toHaveAttribute('aria-invalid','true');await expect(build).toBeDisabled();}
      for(const value of ['1','180','']){await target.fill(value);await expect(build).toBeEnabled();}
      await target.fill('90');await expect(target).toHaveValue('90');
      const duration=page.getByRole('group',{name:'Duration suggestions',exact:true});
      for(const [label,value] of [['30s','30'],['1 min','60'],['90s','90'],['2 min','120'],['3 min','180'],['Open','']]){await duration.getByRole('button',{name:label,exact:true}).click();await expect(target).toHaveValue(value);}
      await target.fill('90');
      checks.push('Idea/script drafts and length boundary; all styles/genres; optional duration boundaries and live summary');
      await open(page,'Advanced Settings');
      const storySize=page.getByRole('group',{name:'Story size',exact:true});for(const [name,durationText] of [['Quick story','About 30 seconds'],['Short film','About 1 minute'],['Extended story','About 2 minutes']]){const choice=storySize.getByRole('button',{name:new RegExp(name)});await choice.click();await expect(choice).toHaveCSS('background-color','rgb(190, 242, 100)');await expect(choice.locator('strong')).toHaveCSS('color','rgb(17, 24, 39)');await expect(choice.locator('small')).toHaveText(durationText);}
      for(const name of ['Let Omni decide','Emotional','Suspenseful','Dark','Inspiring','Lighthearted','Custom'])await page.getByRole('group',{name:'Tone',exact:true}).getByRole('button',{name,exact:true}).click();
      await page.getByLabel('Custom tone').fill('Hopeful unease');
      await page.getByRole('group',{name:'Story size',exact:true}).getByRole('button',{name:/Custom/}).click();await page.getByLabel('Exact scene count').fill('7');
      await open(page,'Story location preference');await page.getByRole('button',{name:'Choose a setting',exact:true}).click();await page.getByLabel('Country (optional)',{exact:true}).fill('Japan');await page.getByLabel('City, region or place (optional)').fill('A coastal village');await page.getByLabel('Surroundings (optional)').fill('Cliffs and a lighthouse');await page.getByLabel('Culture or local details (optional)').fill('A local lantern festival');
      await page.getByLabel('Setting or time period').fill('Winter, 2030');await open(page,'More Creative Options');
      for(const [label,value] of [['Story title','The Signal'],['Target audience','Families'],['Story purpose or extra creative guidance','A hopeful mystery'],['Ending preference','Leave a possibility open']])await page.getByLabel(label,{exact:true}).fill(value);
      await page.getByRole('button',{name:'Follow my direction',exact:true}).click();await page.getByRole('button',{name:'4 characters',exact:true}).click();
      await page.setViewportSize({width:390,height:844});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Expanded Advanced Settings cannot overflow');await page.setViewportSize({width:1366,height:768});
      await summary(page,'Advanced Settings').click();await open(page,'Advanced Settings');
      await expect(page.getByLabel('Custom tone')).toHaveValue('Hopeful unease');await expect(page.getByLabel('Story title')).toHaveValue('The Signal');await expect(page.getByLabel('Country (optional)',{exact:true})).toHaveValue('Japan');
      checks.push('All tone options, custom scene count, structured location, extra creative preferences, cast size and collapse retention');
      await page.getByRole('button',{name:'Define my own characters',exact:true}).click();await page.getByRole('button',{name:'Add character',exact:true}).click();await expect(build).toBeDisabled();
      await page.getByLabel('Name for character 1').fill('Elara');await page.getByLabel('Narrative role for character 1').fill('Keeper');await open(page,'More character details');
      for(const [label,value] of [['Personality','Curious'],['Motivation','Find the sender'],['Background','Raised by the sea'],['Relationships','Sister of Kai'],['Physical appearance','Short dark hair'],['Wardrobe preferences','Blue wool coat']])await page.getByLabel(label+' for character 1',{exact:true}).fill(value);
      await page.getByRole('button',{name:'Add character',exact:true}).click();await page.getByLabel('Name for character 2').fill('Elara');await expect(build).toBeDisabled();await expect(page.getByRole('alert')).toContainText('unique');await page.getByLabel('Name for character 2').fill('Kai');
      await page.getByRole('button',{name:'Remove character 2',exact:true}).click();await expect(build).toBeEnabled();
      await page.getByRole('button',{name:'Let AI create characters',exact:true}).click();await page.getByRole('button',{name:'Define my own characters',exact:true}).click();await expect(page.getByLabel('Name for character 1')).toHaveValue('Elara');
      const prior=requests.length;await build.click();await page.getByRole('alertdialog').getByRole('button').first().click();assert.equal(requests.length,prior,'Cancelled build does not save or generate');
      await build.click();await page.getByRole('alertdialog').getByRole('button').last().click();await expect(page.locator('.setup-review .decision-next')).toBeDisabled();
      await expect(page.getByRole('button',{name:'Story Overview',exact:true})).toBeVisible();
      await expect(page.locator('body')).toHaveCSS('background-color','rgb(16, 20, 17)');
      const saved=requests.find(r=>r.id==='new-interactions'&&r.body.action==='workflow').body.patch;
      assert.equal(saved.setupCharacters[0].wardrobeDefault,'Blue wool coat');assert.equal(saved.setupCharacters[0].relationships,'Sister of Kai');assert.equal(saved.storyPlan.sceneCount,7);assert.equal(saved.storyPlan.characterCount,4);assert.equal(saved.storyPlan.targetSeconds,90);assert.equal(saved.sourceScript,'x'.repeat(41));assert.equal(saved.setting.country,'Japan');assert.equal(saved.visualStyle,'Ink and moonlight');assert.equal(saved.creativeBrief.genre,'Maritime fable');assert.equal(saved.assist,'custom');assert.equal(requests.filter(r=>r.id==='new-interactions'&&r.body.action==='script').length,1);
      checks.push('All custom character fields, unique names, add/remove, mode retention, paid confirmation, double-submit disabled and save payload');
      await visit('new-assist');const assist=page.getByRole('button',{name:/Ask Omni.*develop my idea/});await assist.click();await page.getByRole('alertdialog').getByRole('button').first().click();assert(!requests.some(r=>r.id==='new-assist'));
      await assist.click();await page.getByRole('alertdialog').getByRole('button').last().click();await page.getByRole('button',{name:'Use this',exact:true}).click();await expect(page.getByLabel('Story idea')).toHaveValue('A lighthouse keeper receives a message from tomorrow.');
      await open(page,'Story inspiration');await page.getByRole('button',{name:/SCI-FI/}).click();await expect(page.getByLabel('Story idea')).toHaveValue(/not been built yet/);
      checks.push('Ask Omni confirmation/proposal/accept and compact inspiration');
      await visit('new-library-available');await page.getByRole('button',{name:/Choose from trained character library/}).click();
      await expect(page.getByRole('button',{name:/Unavailable fixture/})).toBeDisabled();await page.getByRole('button',{name:/Registered fixture/}).click();await expect(page.getByRole('button',{name:/Registered fixture/})).toBeDisabled();await expect(page.getByLabel('Name for character 1')).toHaveValue('Registered fixture');
      await visit('new-library-recovery');await page.getByRole('button',{name:/Choose from trained character library/}).click();await expect(page.getByRole('alert')).toContainText('could not be loaded');await page.getByRole('button',{name:'Reload library',exact:true}).click();await expect(page.getByText('No verified trained characters are available yet.',{exact:false})).toBeVisible();
      checks.push('Registered-ready selection; unavailable and duplicate selection blocked; empty and failed library/reload');
      await visit('existing-save');const before=structuredClone(getSession('existing-save'));assert.equal(requests.filter(r=>r.id==='existing-save').length,0,'Hydration must not save');
      await expect(page.getByLabel('Your existing script')).toHaveValue(before.sourceScript);await expect(page.getByLabel('Custom visual style')).toHaveValue('Watercolour dream');await expect(page.getByLabel('Custom genre')).toHaveValue('Quiet fable');await expect(page.getByLabel('Name for character 1')).toBeDisabled();await expect(page.getByRole('button',{name:'Remove character 1',exact:true})).toBeDisabled();
      await expect(page.getByRole('heading',{name:'Your saved project',exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:'Save and continue',exact:true})).toBeVisible();
      await page.getByLabel('Your existing script').fill(before.sourceScript+' A new detail.');await page.getByRole('navigation',{name:'Production stages',exact:true}).getByRole('button',{name:/2\. Script & Characters/}).click();await page.getByRole('alertdialog').getByRole('button').first().click();await expect(page.getByLabel('Your existing script')).toHaveValue(before.sourceScript+' A new detail.');assert.equal(requests.filter(r=>r.id==='existing-save').length,0);await page.getByLabel('Your existing script').fill(before.sourceScript);
      await open(page,'Advanced Settings');await expect(page.getByLabel('Custom tone')).toHaveValue('Melancholy');await expect(page.getByLabel('Exact scene count')).toHaveValue('7');await open(page,'Legacy scene video settings');await expect(page.getByRole('button',{name:'5s',exact:true})).toBeVisible();
      await page.getByRole('button',{name:'Rebuild script from these changes',exact:true}).click();await page.getByRole('alertdialog').getByRole('button').first().click();assert.equal(requests.filter(r=>r.id==='existing-save').length,0);
      await page.getByRole('button',{name:'Save and continue',exact:true}).click();await expect(page.getByRole('button',{name:'Story Overview',exact:true})).toBeVisible();
      const after=getSession('existing-save');assert.deepEqual(after.scenes,before.scenes);assert.deepEqual(after.storyboards,before.storyboards);assert.deepEqual(after.shotVideoTakes,before.shotVideoTakes);assert.equal(after.shotVideoTakes.length,10);assert.equal(after.storyboards.filter(b=>b.approvedAt).length,10);assert.deepEqual(after.characters[0].references,before.characters[0].references);assert(!requests.some(r=>r.id==='existing-save'&&r.body.action==='script'));assert(!('setting' in requests.find(r=>r.id==='existing-save'&&r.body.action==='workflow').body.patch),'Absent historical setting remains absent');
      for(const viewport of [{width:1280,height:720},{width:1366,height:768},{width:1920,height:1080},{width:390,height:844}]){await page.setViewportSize(viewport);await visit('existing-width-'+viewport.width);assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Completed workspace has no page overflow');}
      await page.setViewportSize({width:1366,height:768});
      checks.push('Completed fixture hydration, protected cast/references, legacy controls, cancellation and save without rebuild; ten boards/videos retained');
      await visit('new-save-failure');await page.getByLabel('Story idea').fill('My unsaved story stays here.');await page.getByRole('button',{name:'Build My Story',exact:true}).click();await page.getByRole('alertdialog').getByRole('button').last().click();await expect(page.getByRole('alert')).toContainText('Fixture save failed');await expect(page.getByLabel('Story idea')).toHaveValue('My unsaved story stays here.');assert(!requests.some(r=>r.id==='new-save-failure'&&r.body.action==='script'));
      await visit('new-keyboard');const idea=page.getByLabel('Story idea');await idea.focus();await expect(idea).toBeFocused();assert.notEqual(await idea.evaluate(e=>getComputedStyle(e).outlineStyle),'none');await page.keyboard.press('Tab');await expect(page.getByRole('button',{name:/Ask Omni.*develop my idea/})).toBeFocused();
      const advancedSummary=summary(page,'Advanced Settings');await advancedSummary.focus();await page.keyboard.press('Enter');await expect(advancedSummary.locator('..')).toHaveAttribute('open','');await page.keyboard.press('Enter');await expect(advancedSummary.locator('..')).not.toHaveAttribute('open','');
      checks.push('Visible save error, draft retained, no generation after failure; keyboard focus and native accordion keyboard operation');
      await visit('new-detect');await page.getByRole('button',{name:'I have a script',exact:true}).click();await page.getByLabel('Your existing script').fill('A lighthouse keeper reads a message. KEEPER: Who sent this warning?');
      await page.getByRole('button',{name:'Find characters in my script',exact:true}).click();await page.getByRole('alertdialog').getByRole('button').first().click();assert(!requests.some(r=>r.id==='new-detect'));
      await page.getByRole('button',{name:'Find characters in my script',exact:true}).click();await page.getByRole('alertdialog').getByRole('button').last().click();await expect.poll(()=>requests.filter(r=>r.id==='new-detect'&&r.body.action==='detectCast').length).toBe(1);
      await visit('new-capacity');await page.getByRole('button',{name:'Define my own characters',exact:true}).click();for(let i=1;i<=12;i++){await page.getByRole('button',{name:'Add character',exact:true}).click();await page.getByLabel('Name for character '+i,{exact:true}).fill('Character '+i);}await expect(page.getByRole('button',{name:'Add character',exact:true})).toBeDisabled();await page.getByRole('button',{name:'Remove character 12',exact:true}).click();await expect(page.getByRole('button',{name:'Add character',exact:true})).toBeEnabled();
      await visit('existing-legacy-language');await expect(page.getByRole('button',{name:'Save and continue',exact:true})).toBeDisabled();await page.getByRole('button',{name:'Switch production to English',exact:true}).click();await expect(page.getByRole('button',{name:'Save and continue',exact:true})).toBeEnabled();
      checks.push('Script cast detection confirmation, twelve-character capacity and explicit legacy English recovery');
      const failures=contrast.flatMap(s=>s.failures.map(f=>({...f,screenshot:s.screenshot})));
      fs.writeFileSync(path.join(out,'contrast.json'),JSON.stringify({scope:'Rendered enabled text on solid computed backgrounds; not a complete WCAG audit',captures:contrast},null,2));
      assert.deepEqual(failures,[],'Enabled text must meet the AA contrast threshold in captured states');
    }
    assert.deepEqual(errors,[]);fs.writeFileSync(path.join(out,'results.json'),JSON.stringify({phase,captureOnly,checks,errors,requests:requests.length,screenshots:fs.readdirSync(out).filter(f=>f.endsWith('.png'))},null,2));
    console.log(`PASS: ${phase} isolated styled Setup captures; ${checks.length} functional check groups.`);
  }catch(error){console.error(error);throw error;}finally{await browser?.close();server.closeAllConnections();await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1});
