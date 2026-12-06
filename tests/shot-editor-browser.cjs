const { chromium } = require('playwright');
const esbuild = require('esbuild');
const assert = require('node:assert/strict');

(async () => {
  const bundle = await esbuild.build({ stdin: { resolveDir: process.cwd(), sourcefile: 'shot-editor-harness.tsx', loader: 'tsx', contents: `
    import React, { useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { PlannedShotsEditor } from './components/film/planned-shots-editor';
    const original = { id:'s1', title:'Scene', description:'A door opens', characterIds:['c1'], dialogues:[{id:'d1',character:'A',text:'Hello'}], takes:[] };
    function App() {
      const saved = JSON.parse(localStorage.getItem('shot-test') || 'null');
      const [state, setState] = useState({ revision:saved?.revision ?? 0, clipSeconds:5, scenes:[original], characters:[{id:'c1',name:'A', appearance:'', locked:false}], storyboards:[{sceneId:'s1',shotId:'legacy'}], storyRevisions:[{sceneIds:['s1'],before:[{id:'s1',visualAction:'A door is closed',dialogues:[]}],after:[{id:'s1',visualAction:'A door opens',dialogues:[]}]}] });
      const scene = { ...original, plannedShots:saved?.shots };
      async function save(body) {
        const current = JSON.parse(localStorage.getItem('shot-test') || 'null');
        if (body.expectedRevision !== (current?.revision ?? 0)) return false;
        const next = {revision:body.expectedRevision+1,shots:body.shots}; localStorage.setItem('shot-test',JSON.stringify(next)); setState({...state,revision:next.revision}); return true;
      }
      return <PlannedShotsEditor scene={scene as any} state={state as any} save={save}/>;
    }
    createRoot(document.getElementById('root')!).render(<App/>);
  ` }, bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic', alias: { '@': process.cwd() }, define: { 'process.env.NODE_ENV': '"test"' } });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.route('http://localhost:31991/', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<div id="root"></div>' }));
  await page.goto('http://localhost:31991/');
  await page.evaluate(() => localStorage.setItem('shot-test',JSON.stringify({revision:0,shots:[{id:'legacy',sceneId:'s1',visualAction:'A door opens',dialogueIds:['d1'],characterIds:['c1'],expectedSeconds:5,camera:'',wardrobe:{},referenceIds:[],promptRecipe:'film-bible-5'}]})));
  const boot = async () => page.addScriptTag({ content: bundle.outputFiles[0].text });
  if (process.env.STYLED_CSS) await page.addStyleTag({ path: process.env.STYLED_CSS });
  await boot();
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('shot-test')).shots[0].promptRecipe), 'film-bible-5', 'Historical recipe is not silently upgraded');
  assert(await page.locator('section.shot-detail:visible').getByLabel(/Starting frame/).isVisible());
  await page.locator('section.shot-detail:visible').getByLabel('Shot duration').fill('7');
  assert(await page.getByText(/not currently supported for video generation/).isVisible());
  assert(await page.getByText(/Draft duration|Planned duration/).first().innerText().then(text => text.includes('7.0s')));
  await page.locator('section.shot-detail:visible').getByLabel('Shot duration').fill('5');
  assert.equal(await page.getByText(/may make existing storyboards or videos outdated/).count(),0);
  await page.locator('section.shot-detail:visible textarea').first().fill('A person opens the door');
  assert(await page.getByText(/may make existing storyboards or videos outdated/).isVisible());
  assert.equal(await page.evaluate(() => window.dispatchEvent(new Event('studio:unsaved-check', {cancelable:true}))), false);
  await page.getByRole('button', {name:'Use improved storyboard recipe for this shot'}).click();
  await page.locator('section.shot-detail:visible').getByLabel(/Starting frame/).fill('The person reaches for the handle');
  await page.getByRole('button', { name: 'Add planned shot' }).click();
  await page.getByRole('button', { name: /Shot 2/ }).click();
  await page.locator('section.shot-detail:visible textarea').first().fill('A close-up');
  await page.locator('section.shot-detail:visible').getByLabel(/Starting frame/).fill('The door handle');
  await page.getByRole('button', { name: 'Move up' }).click();
  assert.equal(await page.locator('section.shot-detail:visible textarea').first().inputValue(), 'A close-up');
  await page.getByRole('button', { name: 'Save shot plan' }).click();
  await page.getByText('Shot plan saved.').waitFor();
  assert.equal(await page.evaluate(() => window.dispatchEvent(new Event('studio:unsaved-check', {cancelable:true}))), true);
  const savedRecipe = await page.evaluate(() => JSON.parse(localStorage.getItem('shot-test')).shots[0]);
  assert.equal(savedRecipe.promptRecipe, 'film-bible-6'); assert.equal(savedRecipe.startingFrame, 'The door handle');
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('shot-test')).shots[1].promptRecipe), 'film-bible-6');
  await page.evaluate(() => { const data = JSON.parse(localStorage.getItem('shot-test')); data.shots[0].narrativeReview = true; localStorage.setItem('shot-test',JSON.stringify(data)); });
  await page.reload(); await boot();
  assert.equal(await page.locator('section.shot-detail:visible textarea').first().inputValue(), 'A close-up');
  await page.getByText('See the latest narrative change').click();
  await page.getByText('Before: A door is closed').waitFor();
  await page.getByText('After: A door opens').waitFor();
  await page.getByRole('button',{name:'Mark this shot reviewed'}).click();
  await page.getByRole('button', { name: /Shot 2/ }).click();
  await page.locator('section.shot-detail:visible').getByLabel('A: Hello').uncheck();
  await page.getByText('Assign every dialogue line exactly once.').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Save shot plan' }).isDisabled(), true);
  await page.locator('section.shot-detail:visible').getByLabel('A: Hello').check();
  await page.evaluate(() => { const data = JSON.parse(localStorage.getItem('shot-test')); data.revision++; localStorage.setItem('shot-test', JSON.stringify(data)); });
  await page.getByRole('button', { name: 'Save shot plan' }).click();
  await page.getByText('Could not save the shot plan. Reload if the project changed.').waitFor();
  await browser.close();
  console.log('PASS: isolated active shot editor rendering, edit, order, validation, reload and conflict.');
})().catch(error => { console.error(error); process.exitCode = 1; });
