const {chromium}=require('playwright');
const esbuild=require('esbuild');
const assert=require('node:assert/strict');
const fs=require('node:fs');
(async()=>{
 const built=await esbuild.build({stdin:{resolveDir:process.cwd(),sourcefile:'trained-library-harness.tsx',loader:'tsx',contents:`import React from 'react';import{createRoot}from'./tests/confirmation-root';import{SetupStep}from'./components/film/setup-step';import{normalizeStudioState}from'./types/studio';const state=normalizeStudioState({revision:0,title:'Fixture',premise:'A quiet engineer repairs a clock.',characters:[],scenes:[]});const yes=async()=>true;createRoot(document.getElementById('root')!).render(<SetupStep projectId="fixture" state={state} busy={false} onSave={async(p)=>{localStorage.setItem('saved',JSON.stringify(p));return true}} onGenerateScript={async()=>{localStorage.setItem('generated','yes')}} onContinue={()=>{}} characters={{onCharacter:yes,onReference:yes,onUpload:yes,onAction:yes}}/>);`},bundle:true,write:false,platform:'browser',format:'iife',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"'}});
 const browser=await chromium.launch({headless:true});
 fs.mkdirSync('deliverables/dual-model-generation',{recursive:true});
 try{for(const width of [390,1440]){
  const page=await browser.newPage({viewport:{width,height:1000}});
  let response='error';
  await page.route('http://localhost:31998/**',request=>{
   if(request.request().url().endsWith('/trained-characters'))return request.fulfill({status:response==='error'?503:200,contentType:'application/json',body:JSON.stringify(response==='error'?{error:'Unavailable'}:{characters:response==='empty'?[]:[{id:'fixture-only',name:'Fixture actor',description:'Synthetic library entry',previewUrl:'/preview.svg',modelFamily:'ltx-2.5',artifactId:'fixture-artifact',artifactVersion:'fixture-version',availability:response==='unavailable'?'unavailable':'ready',statusMessage:'Configure STUDIO_LTX_TRAINED_FIXTURE_URL, then reload the library.'}]})});
   if(request.request().url().endsWith('/preview.svg'))return request.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="gray"/></svg>'});
   return request.fulfill({contentType:'text/html',body:'<div id="root"></div>'});
  });
  await page.goto('http://localhost:31998');
  for(const path of ['app/globals.css','app/public.css','app/studio.css'])await page.addStyleTag({content:fs.readFileSync(path,'utf8').replace(/@tailwind[^;]+;/g,'')});
  await page.addStyleTag({content:'*{box-sizing:border-box}body{margin:0;font-family:Arial}button,input,textarea{font:inherit}[hidden]{display:none!important}.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)}'});
  await page.addScriptTag({content:built.outputFiles[0].text});
  await page.getByRole('button',{name:/Choose from trained character library/}).click();
  await page.getByRole('button',{name:'Reload library'}).waitFor();
  response='empty';await page.getByRole('button',{name:'Reload library'}).click();await page.getByText('No verified trained characters are available yet.',{exact:false}).waitFor();
  await page.getByRole('button',{name:'Let AI create characters'}).click();response='unavailable';await page.getByRole('button',{name:/Choose from trained character library/}).click();
  await page.getByText('Configure STUDIO_LTX_TRAINED_FIXTURE_URL, then reload the library.',{exact:true}).waitFor();
  assert(await page.getByRole('button',{name:/Fixture actor.*Unavailable/}).isDisabled());
  response='ready';await page.getByRole('button',{name:'Reload library'}).click();
  await page.getByRole('button',{name:/Fixture actor.*Add to cast/}).click();
  await page.getByLabel('Narrative role for character 1').fill('Engineer');
  assert(await page.getByRole('button',{name:/Fixture actor.*Added to cast/}).isDisabled());
  await page.getByRole('button',{name:'Build My Story',exact:true}).evaluate(button=>{button.click();button.click()});await page.getByRole('alertdialog').getByRole('button',{name:'Cancel'}).click();assert.equal(await page.getByRole('alertdialog').count(),0,'duplicate clicks must not queue a second paid confirmation');assert.equal(await page.evaluate(()=>localStorage.getItem('saved')),null);
  await page.getByRole('button',{name:'Build My Story',exact:true}).click();await page.getByRole('alertdialog').getByRole('button',{name:'Build story'}).click();await page.waitForFunction(()=>localStorage.getItem('generated')==='yes');
  response='ready';await page.getByRole('button',{name:/Choose from trained character library/}).click();await page.getByRole('button',{name:/Choose from trained character library/}).click();
  await page.getByRole('button',{name:/Fixture actor.*Add to cast/}).click();
  await page.getByLabel('Narrative role for character 1').fill('Engineer');
  assert(await page.getByRole('button',{name:/Fixture actor.*Added to cast/}).isDisabled());
  await page.getByRole('button',{name:'Build My Story',exact:true}).click();await page.waitForFunction(()=>localStorage.getItem('generated')==='yes');
  const saved=JSON.parse(await page.evaluate(()=>localStorage.getItem('saved')));assert.equal(saved.setupCharacters[0].trainedCharacterId,'fixture-only');assert.equal(saved.setupCharacters[0].narrativeRole,'Engineer');assert.equal(saved.setupCharacters[0].artifactId,undefined);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.screenshot({path:`deliverables/dual-model-generation/library-${width}.png`,fullPage:true});await page.close();
 }
 console.log('PASS: styled mobile/desktop Setup library, failure/reload/empty/selection, role editing, duplicate prevention, registered ID-only save and paid-action cancellation. Browser API fixtures only.');
 }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
