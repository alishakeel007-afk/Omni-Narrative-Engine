const { chromium } = require('playwright'), esbuild = require('esbuild'), assert = require('node:assert/strict');
const { loadTs } = require('../scripts/test-studio.cjs');
// Renders the actual Evaluation Lab component against a report built by the real builder. No network.
(async () => {
  const { buildVideoLab } = loadTs('lib/admin/video-lab.ts');
  const report = buildVideoLab([{ id: 'w', title: 'Story', scenes: [{ id: 's', shots: [{ id: 'a', characterIds: ['t'], expectedSeconds: 5 }] }], characters: [{ id: 't', trained: true }],
    takes: [{ id: 'v1', sceneId: 's', shotId: 'a', createdAt: '2026-12-01T00:00:00Z', duration: 3.5, intendedSeconds: 5 }, { id: 'v2', sceneId: 's', shotId: 'a', createdAt: '2026-12-01T01:00:00Z', duration: 5, intendedSeconds: 5 }],
    evaluations: [{ takeId: 'v2', status: 'complete', modelVersion: 'm', results: [{ face: { status: 'match', score: .9 }, clothing: { status: 'match' } }] }], selected: {} }], []);
  const built = await esbuild.build({ stdin: { resolveDir: process.cwd(), sourcefile: 'lab-harness.tsx', loader: 'tsx', contents: `
import React from 'react';import{createRoot}from'react-dom/client';import{AdminEvaluationLab}from'./components/admin/evaluation-lab';
window.fetch=(async()=>({ok:true,json:async()=>(${JSON.stringify(report)})})) as any;
createRoot(document.getElementById('root')!).render(<AdminEvaluationLab/>);` }, bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic', alias: { '@': process.cwd() }, define: { 'process.env.NODE_ENV': '"test"' } });
  const browser = await chromium.launch(); const page = await browser.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.route('http://localhost/', route => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })); await page.goto('http://localhost/');
  await page.addScriptTag({ content: built.outputFiles[0].text });
  await page.getByText('Video by video').waitFor();
  assert.equal(await page.getByText('Videos reviewed').isVisible(), true);
  assert.equal(await page.locator('tbody tr').filter({ hasText: 'Story' }).count() >= 2, true);
  await page.getByRole('button', { name: 'Needs review' }).click();
  assert.equal(await page.locator('tbody tr').filter({ hasText: 'Shorter than planned' }).count(), 1);
  await page.getByRole('button', { name: 'Show details' }).click();
  await page.getByText('Cast in shot').waitFor();
  assert.deepEqual(errors, []);
  await browser.close();
  console.log('PASS: Evaluation Lab renders summary, filters videos and shows per-video details.');
})().catch(error => { console.error(error); process.exit(1); });
