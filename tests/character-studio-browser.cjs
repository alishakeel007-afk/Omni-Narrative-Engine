const assert=require('node:assert/strict');
const fs=require('node:fs');
const esbuild=require('esbuild');
const {chromium}=require('playwright');
(async()=>{
 const bundle=await esbuild.build({stdin:{resolveDir:process.cwd(),sourcefile:'character-studio-harness.tsx',loader:'tsx',contents:`import React from 'react';import{createRoot}from'react-dom/client';import{CharacterStudioContent}from'./screens/CharacterStudioScreen';import{ConfirmationProvider}from'./components/ui/confirmation';createRoot(document.getElementById('root')!).render(<ConfirmationProvider><CharacterStudioContent/></ConfirmationProvider>);`},bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',alias:{'@':process.cwd()},define:{'process.env.NODE_ENV':'"test"'},plugins:[{name:'router-fixtures',setup(build){build.onResolve({filter:/^next\/(navigation|link)$|^@\/lib\/auth\/studio-fetch$|^@\/components\/protected-route$/},args=>({path:args.path,namespace:'fixture'}));build.onLoad({filter:/.*/,namespace:'fixture'},args=>({resolveDir:process.cwd(),loader:'tsx',contents:args.path==='next/navigation'?`export function useRouter(){return{push(path){localStorage.setItem('destination',path)}}}`:args.path==='next/link'?`import React from'react';export default function Link({children,...props}){return <a {...props}>{children}</a>}`:args.path==='@/lib/auth/studio-fetch'?`export const studioFetch=(...args)=>window.fetch(...args)`:`import React from'react';export function ProtectedRoute({children}){return <>{children}</>}`}))}}]});
 fs.mkdirSync('.run-screenshots/character-studio',{recursive:true});
 const browser=await chromium.launch({headless:true});
 try{for(const width of [390,1440]){
  const page=await browser.newPage({viewport:{width,height:1000}});const errors=[];page.on('pageerror',error=>errors.push(error.message));let mode='error',creates=0,adds=0,last;
  const catalog=[{id:'ali',name:'Ali',description:'Ready for a new story role and wardrobe.',previewUrl:'/ali.jpg',artifactId:'ali-fixture',artifactVersion:'a'.repeat(64),availability:'ready'},{id:'hashir',name:'Hashir',description:'Ready for a new story role and wardrobe.',previewUrl:'/hashir.jpg',artifactId:'hashir-fixture',artifactVersion:'b'.repeat(64),availability:'unavailable'}];
  await page.route('http://localhost:31978/**',async route=>{const request=route.request(),url=new URL(request.url()),pathname=url.pathname;let body,status=200;
   if(pathname==='/api/studio/trained-characters'){status=mode==='error'?503:200;body=mode==='error'?{error:'Fixture library outage'}:{characters:catalog};}
   else if(pathname==='/api/studio'&&request.method()==='POST'){creates++;body={id:'created',state:{revision:0}};}
   else if(pathname==='/api/studio'){body={projects:[{id:'existing',title:'Existing film'}]};}
   else if(pathname.endsWith('/trained-characters')){adds++;last=request.postDataJSON();status=mode==='conflict'?409:200;body=status===409?{error:'This story changed. Reload before adding the character.'}:{state:{revision:1}};}
   else if(pathname.startsWith('/api/studio/')){body={state:{revision:7}};}
   else if(pathname.endsWith('.jpg'))return route.fulfill({contentType:'image/jpeg',body:fs.readFileSync('assets/trained-characters/ali.jpg')});
   else return route.fulfill({contentType:'text/html',body:'<div id="root"></div>'});
   return route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  });
  await page.goto('http://localhost:31978');
  await page.addStyleTag({content:fs.readFileSync('app/globals.css','utf8').replace(/@tailwind[^;]+;/g,'')+fs.readFileSync('app/character-studio/character-studio.css','utf8')+'*{box-sizing:border-box}body{margin:0;font-family:Arial}button,input,select{font:inherit}.sr-only{position:absolute;width:1px;height:1px;overflow:hidden}'});
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  assert.equal(await page.getByRole('button',{name:'Refresh',exact:true}).count(),0);
  await page.getByText('Fixture library outage',{exact:false}).waitFor();mode='ready';await page.getByRole('button',{name:'Try again'}).click();
  await page.getByRole('heading',{name:'Ali',exact:true}).waitFor();assert(await page.getByRole('button',{name:'Choose Hashir'}).isDisabled());
  await page.getByRole('button',{name:'Choose Ali'}).click();await page.getByLabel('Story name',{exact:true}).fill('Adam');await page.getByLabel('Role').fill('Engineer');
  await page.getByRole('button',{name:'Create story'}).click();await page.waitForFunction(()=>localStorage.getItem('destination')==='/story/created');assert.equal(creates,1);assert.equal(adds,1);assert.equal(last.expectedRevision,0);assert.equal(last.name,'Adam');assert.equal(last.characterId,'ali');assert.equal(last.narrativeRole,'Engineer');assert.equal(last.artifactId,undefined);
  await page.locator('.cs-selection select').selectOption('existing');mode='conflict';await page.getByRole('button',{name:'Add and open story'}).click();await page.getByText('This story changed. Reload before adding the character.',{exact:false}).waitFor();assert.equal(last.expectedRevision,7);assert.equal(creates,1);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`No horizontal overflow at ${width}px`);assert.deepEqual(errors,[]);
  await page.screenshot({path:`.run-screenshots/character-studio/page-${width}.png`,fullPage:true});await page.close();
 }
 console.log('PASS: styled desktop/mobile Character Studio, outage recovery, endpoint-unavailable guard, identity selection, story alias/role, new/existing story handoff and revision-conflict feedback. No real writes or inference.');
 }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
