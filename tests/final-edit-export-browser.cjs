// Actual production components and edit helpers; in-memory authenticated API fixture.
// Media bytes are real local FFmpeg files. No external requests are permitted.
const {
  chromium
} = require('playwright');
const esbuild = require('esbuild');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const out = path.resolve('deliverables/final-qa');
const downloadOnly = process.argv.includes('--download');
(async () => {
  const source = `
    import React,{useState} from 'react'; import{createRoot}from'./tests/confirmation-root';
    import{GenerateStep}from'./components/film/generate-step'; import{FilmProductionBatch}from'./components/film/film-production-batch'; import{EditStep}from'./components/film/edit-step';
    import{normalizeStudioState}from'./types/studio'; import{appendSelectedShots}from'./lib/film/shot-timeline';
    import{trimClip,moveClip,patchClip,pushHistory,trimReviewKey,renderClips,filmDuration}from'./lib/film/edit';
    const names=['short','five','seven','nine','twelve'], lengths=[2,5,7,9,12];
    const scenes=names.map((name,i)=>({id:'s'+i,title:'Scene '+(i+1),description:'Synthetic '+name,visualAction:'Synthetic '+name,characterIds:[],dialogues:[{id:'d'+i,character:'Off-screen tester',text:'Caption '+(i+1)}],takes:[],plannedShots:[{id:'p'+i,sceneId:'s'+i,visualContext:{essentialText:'GATE 42 CLOSED'},visualAction:'Synthetic '+name,dialogueIds:['d'+i],characterIds:[],expectedSeconds:lengths[i],camera:'Wide',wardrobe:{},referenceIds:[]}]}));
    const takes=names.map((name,i)=>({id:name,sceneId:'s'+i,shotId:'p'+i,assetId:name,assetUrl:'https://demo.supabase.co/'+name+'.mp4',status:'complete',duration:i===0?5:lengths[i],requiresTrimReview:i===0,prompt:'fixture',createdAt:'now'}));
    takes.push({...takes[0],id:'two',assetId:'two',assetUrl:'https://demo.supabase.co/two.mp4',duration:2,requiresTrimReview:false});
    const initial=normalizeStudioState({revision:1,title:'Synthetic Final QA',language:'en',step:'generate',characters:[],scenes,messages:[],clips:[],shotVideoTakes:takes,selectedShotVideos:Object.fromEntries(names.map((name,i)=>[JSON.stringify(['s'+i,'p'+i]),i===0?'two':name]))});
    function App(){const[state,setState]=useState(()=>JSON.parse(localStorage.getItem('final-qa-state')||'null')||initial);const[stage,setStage]=useState(()=>state.clips.length?'edit':'select');
      const save=next=>{localStorage.setItem('final-qa-state',JSON.stringify(next));setState(next)};
      window.qaState=state; window.qaPayload=()=>renderClips(state,state.clips); window.qaDuration=()=>filmDuration(state.clips);
      window.fetch=async(url,options)=>{const u=String(url);if(!options||options.method!=='POST')return {ok:true,json:async()=>u.endsWith('/jobs')?{jobs:[],storyboardFresh:{},shotVideoFresh:Object.fromEntries(takes.map(t=>[t.id,true])),state}:{state}};
        const body=JSON.parse(options.body);
        if(u.endsWith('/render')){if(!localStorage.getItem('export-failed-once')){localStorage.setItem('export-failed-once','yes');return{ok:false,json:async()=>({error:'Synthetic renderer unavailable; edits preserved.'})}}const next={...state,renderJobs:[{requestId:body.requestId,status:'complete',url:'/download.mp4'}],exports:[{id:'export',name:'Synthetic mixed film',url:'/download.mp4',createdAt:new Date().toISOString()}]};save(next);return{ok:true,json:async()=>({state:next,job:next.renderJobs[0]})}}
        if(body.action==='shotVideoSelection'){const next={...state,revision:state.revision+1,selectedShotVideos:{...state.selectedShotVideos,[JSON.stringify([body.sceneId,body.shotId])]:body.takeId}};save(next);return{ok:true,json:async()=>({state:next})}}
        if(body.action==='shotTimeline'){const result=appendSelectedShots(state);if('problem'in result)return{ok:false,json:async()=>({error:result.problem})};const next={...state,clips:result.clips,step:'edit',revision:state.revision+1};save(next);return{ok:true,json:async()=>({state:next})}}
        throw new Error('Unexpected API mutation in isolated fixture');
      };
      const onEdit=async op=>{let result;if(op.kind==='trim')result=trimClip(state,state.clips,op.clipId,op);else if(op.kind==='move')result=moveClip(state.clips,op.clipId,op.toIndex);else if(op.kind==='patch')result=patchClip(state.clips,op.clipId,op.patch);else if(op.kind==='reviewTrim')result={clips:state.clips.map(c=>c.id===op.clipId?{...c,trimReview:trimReviewKey(c)}:c)};else return false;if('problem'in result)return false;save({...pushHistory(state,result.clips),revision:state.revision+1});return true};
      return stage==='select'?<><FilmProductionBatch projectId="qa" state={state} jobs={[]} fresh={{}} videoFresh={Object.fromEntries(takes.map(t=>[t.id,true]))} ready view="videos" onState={save} refresh={async()=>{}} inspect={()=>{}}/><button onClick={()=>setStage('assembly')}>Continue to assembly fixture</button></>:stage==='assembly'?<GenerateStep projectId="qa" state={state} onState={save} onAssemble={async()=>true} onSelect={async()=>true} onReview={async()=>true} onLockAll={async()=>true} onGoToStep={()=>setStage('edit')}/>:<EditStep projectId="qa" state={state} onState={save} onEdit={onEdit} onBackToGenerate={()=>{}}/>;
    }createRoot(document.getElementById('root')!).render(<App/>);`;
  const bundle = await esbuild.build({
    stdin: {
      resolveDir: process.cwd(),
      sourcefile: 'final-qa.tsx',
      loader: 'tsx',
      contents: source
    },
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    jsx: 'automatic',
    alias: {
      '@': process.cwd()
    },
    define: {
      'process.env.NODE_ENV': '"test"',
      'process.env': '{}'
    }
  });
  // Serve attachment bytes over actual local HTTP: Chromium can cancel
  // intercepted attachment fulfillments before Playwright saves them.
  const downloadServer=require('node:http').createServer((request,response)=>{
    if(!request.url.includes('exportId=')){response.writeHead(404);response.end();return;}
    const bytes=fs.readFileSync(path.join(out,'mixed-duration-film.mp4'));
    response.writeHead(200,{'Content-Type':'video/mp4','Content-Disposition':'attachment; filename="film.mp4"','Content-Length':bytes.length});response.end(bytes);
  });
  await new Promise(resolve=>downloadServer.listen(0,'127.0.0.1',resolve));
  const origin=`http://127.0.0.1:${downloadServer.address().port}`;
  const browser = await chromium.launch({
    headless: true
  });
  try {
    const page = await browser.newPage({
      viewport: {
        width: 1440,
        height: 1000
      },
      acceptDownloads: true
    });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => dialog.accept());
    await page.context().route('**/*', async route => {
      const url = new URL(route.request().url());
      if(url.origin===origin && url.searchParams.has('exportId')) return route.continue();
      if (url.origin !== origin) throw new Error('External browser request forbidden');
      if (url.pathname === '/download.mp4' || url.searchParams.get('exportId') === 'export') return route.fulfill({
        headers: {
          'content-type': 'video/mp4',
          'content-disposition': 'attachment; filename="mixed-duration-film.mp4"'
        },
        body: fs.readFileSync(path.join(out, 'mixed-duration-film.mp4'))
      });
      if (url.pathname.includes('/media')) {
        const name = url.searchParams.get('shotVideoId');
        assert(['short', 'two', 'five', 'seven', 'nine', 'twelve'].includes(name));
        const bytes = fs.readFileSync(path.join(out, name + '.mp4'));
        const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range || '');
        if (range) {
          const start = Number(range[1]),
            end = range[2] ? Math.min(Number(range[2]), bytes.length - 1) : bytes.length - 1;
          return route.fulfill({
            status: 206,
            headers: {
              'content-type': 'video/mp4',
              'accept-ranges': 'bytes',
              'content-range': `bytes ${start}-${end}/${bytes.length}`
            },
            body: bytes.subarray(start, end + 1)
          });
        }
        return route.fulfill({
          contentType: 'video/mp4',
          headers: {
            'accept-ranges': 'bytes'
          },
          body: bytes
        });
      }
      return route.fulfill({
        contentType: 'text/html',
        body: '<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'
      });
    });
    if (downloadOnly) {
      const saved = JSON.parse(fs.readFileSync(path.join(out, 'browser-state.json'), 'utf8'));
      await page.addInitScript(s => localStorage.setItem('final-qa-state', JSON.stringify(s)), saved);
    }
    const boot = async () => {
      await page.addStyleTag({
        content: fs.readFileSync('.scratch-local/final-qa-tailwind.css', 'utf8') + fs.readFileSync('app/public.css', 'utf8') + fs.readFileSync('app/studio.css', 'utf8')
      });
      await page.addScriptTag({
        content: bundle.outputFiles[0].text
      });
    };
    await page.goto(origin);
    await boot();
    if (downloadOnly) {
      await page.getByRole('button', {
        name: 'Export Film',
        exact: true
      }).click();
      const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', {
        name: 'Download Film'
      }).click()]);
      await download.saveAs(path.join(out, 'browser-downloaded-film.mp4'));
      assert.deepEqual(fs.readFileSync(path.join(out, 'browser-downloaded-film.mp4')), fs.readFileSync(path.join(out, 'mixed-duration-film.mp4')));
      console.log('PASS: actual MP4 download through the real export-list link; downloaded bytes match locally rendered film.');
      return;
    }
    await page.getByLabel('Film review video take for Scene 1 shot 1').selectOption('short');
    await page.waitForFunction(() => window.qaState.selectedShotVideos['["s0","p0"]'] === 'short');
    await page.getByRole('button', {
      name: 'Continue to assembly fixture'
    }).click();
    await page.getByRole('button', {
      name: 'Assemble Film & Continue'
    }).click();
    await page.getByRole('heading', {
      name: 'Synthetic Final QA',
      exact: true
    }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.qaState.clips.map(c => c.sourceTakeId)), ['short', 'five', 'seven', 'nine', 'twelve']);
    assert.equal(await page.evaluate(() => window.qaDuration()), 38);
    await page.locator('.pro-inspector > summary').click();
    await page.getByRole('button',{name:'Add planned dialogue captions',exact:true}).click();
    await page.getByRole('button',{name:'Add shot essential text'}).click();
    await page.waitForFunction(()=>window.qaState.clips[0].texts?.some(t=>t.role==='editorial' && t.text==='GATE 42 CLOSED'));
    assert.equal(await page.getByLabel('Overlay 2 text').inputValue(),'GATE 42 CLOSED');
    await page.locator('.pro-overlay').getByText('GATE 42 CLOSED',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Add shot essential text'}).click();
    assert.equal(await page.evaluate(()=>window.qaState.clips[0].texts.filter(t=>t.role==='editorial').length),1);
    await page.getByRole('button',{name:'Remove caption 2'}).click();
    await page.waitForFunction(()=>window.qaState.clips[0].texts?.length===1);
    const text = page.getByLabel('Overlay 1 text').first();
    await text.fill('Edited source-aligned caption');
    await text.blur();
    // Edit through the actual overlay controls, then trim across the cue's start.
    await page.getByLabel('Caption 1 start (s)', {
      exact: true
    }).first().fill('1');
    await page.getByLabel('Caption 1 end (s)', {
      exact: true
    }).first().fill('3');
    async function drag(label, delta) {
      const el = page.getByRole('button', {
        name: label,
        exact: true
      });
      await el.scrollIntoViewIfNeeded();
      const box = await el.boundingBox();
      delta = delta / 48 * Number(await page.locator('.pro-track').getAttribute('data-scale'));
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + delta, box.y + box.height / 2, {
        steps: 8
      });
      await page.mouse.up();
    }
    await drag('Trim the end of clip 1', -120); // 5 -> 2.5
    await drag('Trim the start of clip 1', 24); // 0 -> .5, usable 2s
    await page.waitForFunction(() => Math.abs(window.qaState.clips[0].sourceIn - .5) < .01);
    const first = await page.evaluate(() => window.qaState.clips[0]);
    assert.equal(first.sourceOut - first.sourceIn, 2);
    assert.equal(first.texts[0].start, .5);
    assert.equal(first.texts[0].end, 2);
    assert.equal(first.trimReview,JSON.stringify([first.sourceTakeId,first.sourceIn,first.sourceOut]),'Deliberate valid trim is already reviewed');
    await page.locator('.pro-clip').nth(0).dragTo(page.locator('.pro-clip').nth(1));
    await page.waitForFunction(() => window.qaState.clips[0].sourceTakeId === 'five');
    await drag('Trim the start of clip 1', 24); // 5 -> 4.5
    assert.equal(await page.evaluate(() => window.qaDuration()), 34.5);
    // Add captions to every remaining clip through the actual UI.
    for (let i = 0; i < 5; i++) {
      await page.getByRole('button', {
        name: new RegExp('^Timeline clip ' + (i + 1) + ' ')
      }).click();
      if (i !== 1) await page.getByRole('button', {
        name: 'Add planned dialogue captions'
      }).click();
    }
    const range = page.getByLabel('Story position');
    await range.evaluate(el => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '5.1');
      el.dispatchEvent(new Event('input', {
        bubbles: true
      }));
      el.dispatchEvent(new Event('change', {
        bubbles: true
      }));
    });
    await page.waitForFunction(() => { const video=document.querySelector('.edit-cinematic-preview video[data-active="true"]'); return video?.src.includes("shotVideoId=short") && video.currentTime > 1 && !video.seeking; });
    assert.match(await page.locator('.edit-cinematic-preview video[data-active="true"]').getAttribute('src'), /shotVideoId=short/);
    assert(await page.locator('.edit-cinematic-preview').getByText('Edited source-aligned caption').isVisible());
    await page.getByRole('button', {
      name: 'Play',
      exact: true
    }).click();
    const before = await page.locator('.edit-cinematic-preview video[data-active="true"]').evaluate(el => el.currentTime);
    await page.waitForFunction(t => document.querySelector('.edit-cinematic-preview video[data-active="true"]').currentTime > t + .2, before).catch(async e => {
      console.log('Playback failed', await page.locator('.edit-cinematic-preview video[data-active="true"]').evaluate(el => ({
        time: el.currentTime,
        paused: el.paused,
        seeking: el.seeking,
        ready: el.readyState,
        src: el.src
      })), await range.inputValue());
      throw e;
    });
    await page.getByRole('button', {
      name: 'Pause',
      exact: true
    }).click();
    assert(Number(await range.inputValue()) >= 5.1 && Number(await range.inputValue()) < 6.5, 'Playback stays in the short clip until its out-point');
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), 'Desktop timeline must scroll internally');
    await page.screenshot({
      path: path.join(out, 'editor-desktop.png'),
      fullPage: true
    });
    const saved = await page.evaluate(() => localStorage.getItem('final-qa-state'));
    await page.reload();
    await boot();
    assert.equal(await page.evaluate(() => localStorage.getItem('final-qa-state')), saved);
    await page.setViewportSize({
      width: 390,
      height: 844
    });
    await page.screenshot({
      path: path.join(out, 'editor-mobile.png'),
      fullPage: true
    });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
    await page.getByRole('button', {
      name: 'Export Film',
      exact: true
    }).click();
    await page.getByRole('button', {
      name: 'Export MP4',
      exact: true
    }).click();
    await page.getByRole('alert').getByText('Synthetic renderer unavailable; edits preserved.').waitFor();
    assert.equal(await page.evaluate(() => window.qaState.clips.length), 5);
    await page.getByRole('button', {
      name: 'Export MP4',
      exact: true
    }).click();
    await page.getByText('Export completed', {
      exact: true
    }).waitFor();
    fs.writeFileSync(path.join(out, 'browser-state.json'), JSON.stringify(await page.evaluate(() => window.qaState), null, 2));
    fs.writeFileSync(path.join(out, 'browser-render-payload.json'), JSON.stringify(await page.evaluate(() => window.qaPayload()), null, 2));
    assert.deepEqual(errors, []);
    console.log('PASS: actual selection, assembly order, pointer trims, range review, reorder, caption editing/offsets, 34.5s cumulative duration, real-media playback/seeking, reload, styled desktop/mobile and explicit export failure/success. API and persistence are isolated mocks.');
  } finally {
    await browser.close();
    await new Promise(resolve=>downloadServer.close(resolve));
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
