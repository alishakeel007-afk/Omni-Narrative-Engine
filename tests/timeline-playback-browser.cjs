const fs = require('fs'),
  http = require('http'),
  path = require('path'),
  assert = require('assert/strict'),
  {
    chromium
  } = require('playwright'),
  esbuild = require('esbuild');
const out = path.resolve('deliverables/final-deadline-review'),
  before = process.argv.includes('--before'),
  delayed = process.argv.includes('--delayed');
const fixture = `import React,{useState}from'react';import{createRoot}from'react-dom/client';import{EditStep}from'./components/film/edit-step';import{normalizeStudioState}from'./types/studio';import{appendSelectedShots,storyOrder}from'./lib/film/shot-timeline';import{pushHistory,undo,redo,moveClip,trimClip,splitClip,deleteClip,renderClips}from'./lib/film/edit';
const names=['two','five','seven','nine','twelve','short','two','five','seven','nine'];
const shots=names.map((_,i)=>({id:'plan-'+[9,2,8,1,7,3,6,4,5,0][i],sceneId:'scene',visualAction:'Synthetic shot '+(i+1),characterIds:[],dialogueIds:[],expectedSeconds:1.25,camera:'Wide',wardrobe:{},referenceIds:[]}));const takes=names.map((name,i)=>({id:'v'+(i+1),sceneId:'scene',shotId:shots[i].id,status:'complete',assetId:'asset'+i,assetUrl:'https://demo.supabase.co/'+name+'.mp4',storyboardId:'board'+i,duration:2,prompt:'fixture',createdAt:String(10-i)})).reverse();
let initial=normalizeStudioState({revision:1,title:'Playback boundary proof',language:'en',scenes:[{id:'scene',title:'Synthetic lab',description:'Synthetic',takes:[],characterIds:[],dialogues:[],plannedShots:shots}],characters:[],messages:[],clips:[],shotVideoTakes:takes,selectedShotVideos:Object.fromEntries(takes.map(t=>[JSON.stringify([t.sceneId,t.shotId]),t.id]))});initial={...initial,clips:appendSelectedShots(initial).clips.map(c=>({...c,sourceIn:.125,sourceOut:1.375,texts:[{text:c.sourceTakeId,x:.5,y:.8,size:32,color:'#ffffff',start:0,end:1.25}]}))};
function App(){const[state,setState]=useState(()=>JSON.parse(localStorage.getItem('playback-state')||'null')||initial);const save=s=>{localStorage.setItem('playback-state',JSON.stringify(s));setState(s)};window.qaState=state;window.qaSet=save;window.qaPayload=()=>renderClips(state,state.clips);window.qaStoryOrder=()=>storyOrder(state,state.clips);const onEdit=async op=>{if(op.kind==='undo'||op.kind==='redo'){const next=op.kind==='undo'?undo(state):redo(state);if('problem'in next)return false;save(next);return true;}let result;if(op.kind==='restoreStoryOrder')result={clips:storyOrder(state,state.clips)};else if(op.kind==='move')result=moveClip(state.clips,op.clipId,op.toIndex);else if(op.kind==='split')result=splitClip(state,state.clips,op.clipId,op.filmSeconds);else if(op.kind==='delete')result=deleteClip(state.clips,op.clipId);else if(op.kind==='trim')result=trimClip(state,state.clips,op.clipId,op);else return false;if('problem'in result)return false;save(pushHistory(state,result.clips));return true;};return <EditStep projectId='test' state={state} onState={save} onEdit={onEdit} onBackToGenerate={()=>{}}/>;}createRoot(document.getElementById('root')!).render(<App/>);`;
(async () => {
  const bundle = await esbuild.build({
    stdin: {
      resolveDir: process.cwd(),
      sourcefile: 'boundary-fixture.tsx',
      loader: 'tsx',
      contents: fixture
    },
    bundle: true,
    write: false,
    jsx: 'automatic',
    format: 'iife',
    platform: 'browser',
    alias: {
      '@': process.cwd()
    },
    define: {
      'process.env.NODE_ENV': '"test"',
      'process.env': '{}'
    },
    plugins: before ? [{
      name: 'old-editor',
      setup(build) {
        build.onLoad({
          filter: /components[\\/]film[\\/]edit-step\.tsx$/
        }, () => ({
          contents: fs.readFileSync(path.join(out, 'before-edit-step.txt'), 'utf8'),
          loader: 'tsx'
        }));
      }
    }] : []
  });
  const sources = ['two', 'five', 'seven', 'nine', 'twelve', 'short', 'two', 'five', 'seven', 'nine'],
    requests = {},
    timers = new Set();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.searchParams.has('storyboardId')) {
      res.writeHead(200, {
        'Content-Type': 'image/png'
      });
      res.end(fs.readFileSync('deliverables/editor-redesign/export-frame-1.png'));
      return;
    }
    const id = url.searchParams.get('shotVideoId');
    if (id) {
      if (process.argv.includes('--unavailable') && id === 'v5') {
        res.writeHead(404);
        res.end();
        return;
      }
      const number = Number(id.slice(1)),
        bytes = fs.readFileSync('deliverables/final-qa/' + sources[number - 1] + '.mp4');
      requests[id] = (requests[id] || 0) + 1;
      const send = () => {
        if (res.destroyed) return;
        const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
        let start = range ? Number(range[1]) : 0,
          end = range && range[2] ? Math.min(Number(range[2]), bytes.length - 1) : bytes.length - 1;
        res.writeHead(range ? 206 : 200, {
          'Content-Type': 'video/mp4',
          'Accept-Ranges': 'bytes',
          'Content-Length': end - start + 1,
          ...(range ? {
            'Content-Range': `bytes ${start}-${end}/${bytes.length}`
          } : {})
        });
        res.end(bytes.subarray(start, end + 1));
      };
      const timer = setTimeout(() => {
        timers.delete(timer);
        send();
      }, requests[id] === 1 ? delayed && id === 'v5' ? 2600 : 600 : 0);
      timers.add(timer);
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/html'
    });
    res.end('<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({
    headless: true
  });
  const page = await browser.newPage({
    viewport: {
      width: 1366,
      height: 768
    }
  });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.context().route('**/*', route => {
    assert.equal(new URL(route.request().url()).origin, origin, 'No external requests');
    return route.continue();
  });
  const boot = async () => {
    await page.addStyleTag({
      content: fs.readFileSync('.scratch-local/final-qa-tailwind.css', 'utf8') + fs.readFileSync('app/public.css', 'utf8')
    });
    await page.addScriptTag({
      content: bundle.outputFiles[0].text
    });
  };
  try {
    await page.goto(origin);
    await boot();
    await page.getByRole('heading', {
      name: 'Playback boundary proof'
    }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.qaState.clips.map(c => c.sourceTakeId)), Array.from({
      length: 10
    }, (_, i) => 'v' + (i + 1)));
    await page.waitForFunction(() => {
      const v = document.querySelector('.pro-preview video[data-active="true"]') || document.querySelector('.pro-preview video');
      return v && v.readyState >= 2 && !v.seeking;
    });
    await page.evaluate(() => {
      window.framesProof = [];
      window.mediaEvents = [];
      window.collecting = true;
      const c = document.createElement('canvas');
      c.width = 16;
      c.height = 9;
      const ctx = c.getContext('2d');
      for (const name of ['loadedmetadata', 'loadeddata', 'canplay', 'seeking', 'seeked', 'waiting', 'ended', 'playing']) document.addEventListener(name, e => {
        if (e.target.tagName === 'VIDEO') window.mediaEvents.push({
          event: name,
          time: performance.now(),
          buffer: e.target.dataset.buffer,
          src: e.target.getAttribute('src')
        });
      }, true);
      const tick = () => {
        if (!window.collecting) return;
        const root = document.querySelector('.pro-preview'),
          video = root.querySelector('video[data-active="true"]') || root.querySelector('video'),
          held = root.querySelector('canvas:not([hidden])');
        let black = true, rgb = null;
        if (video && (held || video.readyState >= 2)) {
          try {
            ctx.drawImage(held || video, 0, 0, 16, 9);
            const p = ctx.getImageData(8, 4, 1, 1).data;
            rgb=Array.from(p).slice(0,3);black = p[0] + p[1] + p[2] < 30;
          } catch {}
        }
        const source = held?.dataset.source || video?.getAttribute('src') || '';
        const id = new URL(source || '/', location.href).searchParams.get('shotVideoId');
        const audible = Array.from(root.querySelectorAll('video')).filter(v => !v.paused && !v.muted && v.volume > 0).length;
        window.framesProof.push({
          t: performance.now(),
          film: Number(document.querySelector('.pro-editor').dataset.filmTime),
          id,
          black,
          rgb,
          audible,
          buffering: !!root.querySelector('.pro-buffering')
        });
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await page.getByRole('button', {
      name: 'Play',
      exact: true
    }).click();
    if (process.argv.includes('--unavailable')) {
      await page.getByRole('alert').getByText('The upcoming video is unavailable.', {
        exact: false
      }).waitFor({
        timeout: 20000
      });
      await page.getByRole('button', {
        name: 'Play',
        exact: true
      }).waitFor();
      const at = Number(await page.locator('.pro-editor').getAttribute('data-film-time'));
      assert(at >= 3.75 && at < 5);
      await page.waitForTimeout(300);
      assert.equal(Number(await page.locator('.pro-editor').getAttribute('data-film-time')), at);
      assert.match(await page.locator('.pro-video-front').getAttribute('src'), /v4/);
      await page.evaluate(() => window.collecting = false);
      const frames = await page.evaluate(() => window.framesProof);
      assert.equal(frames.filter(f => f.black).length, 0);
      fs.writeFileSync(path.join(out, 'playback-unavailable.json'), JSON.stringify({
        status: 'PASS',
        stoppedAt: at,
        blackFrames: 0,
        noFootageSkipped: true
      }, null, 2));
      console.log('PASS: unavailable standby source holds the last frame and pauses before missing footage without skipping.');
      return;
    }
    if (process.argv.includes('--debug')) {
      await page.waitForTimeout(3000);
      throw new Error('Playback diagnostic');
    }
    await page.waitForFunction(() => Number(document.querySelector('.pro-editor').dataset.filmTime) > 12.45, {}, {
      timeout: 50000
    });
    await page.getByRole('button', {
      name: 'Play',
      exact: true
    }).waitFor();
    await page.evaluate(() => window.collecting = false);
    const frames = await page.evaluate(() => window.framesProof),
      events = await page.evaluate(() => window.mediaEvents);
    const transitions = [];
    for (let i = 1; i < 10; i++) {
      const old = frames.filter(f => f.id === 'v' + i && !f.black).at(-1),
        next = frames.find(f => f.id === 'v' + (i + 1) && !f.black);
      if (old && next) transitions.push({
        from: 'v' + i,
        to: 'v' + (i + 1),
        gapMs: next.t - old.t
      });
    }
    const expectedColors=[[0,255,255],[255,0,0],[0,128,0],[0,0,255],[255,255,0],[255,0,255],[0,255,255],[255,0,0],[0,128,0],[0,0,255]];
    const wrongFrameColors=frames.filter(f=>f.rgb&&f.id&&!f.black&&f.rgb.some((value,index)=>Math.abs(value-expectedColors[Number(f.id.slice(1))-1][index])>35));
    const black = frames.filter(f => f.black),
      overlap = frames.filter(f => f.audible > 1);
    const buffers = frames.filter(f => f.buffering);
    let bufferDrift = 0;
    for (let i = 1; i < buffers.length; i++) if (buffers[i].t - buffers[i - 1].t < 60) bufferDrift = Math.max(bufferDrift, Math.abs(buffers[i].film - buffers[i - 1].film));
    const result = {
      mode: before ? 'before' : delayed ? 'delayed' : 'after',
      frames: frames.length,
      blackFrames: black.length,
      wrongFrameColors: wrongFrameColors.length,
      overlappingAudioFrames: overlap.length,
      transitions,
      maxTransitionMs: Math.max(...transitions.map(t => t.gapMs)),
      bufferedFrames: buffers.length,
      maxBufferClockDrift: bufferDrift,
      requests,
      errors
    };
    fs.writeFileSync(path.join(out, `playback-${result.mode}.json`), JSON.stringify({
      ...result,
      events,
      frameSamples: frames
    }, null, 2));
    console.log(JSON.stringify(result));
    if (before) return;
    assert.equal(black.length, 0, 'No black preview surfaces between decoded clips');
    assert(frames.every(f=>f.black||Array.isArray(f.rgb)),'Decoded color samples must be recorded');
    assert.equal(wrongFrameColors.length,0,'The displayed pixels must match the displayed source, not an old held frame');
    assert.equal(overlap.length, 0, 'No overlapping audio');
    assert.equal(transitions.length, 9);
    assert(bufferDrift < .05, 'Film clock pauses during buffering');
    if (!delayed) assert(result.maxTransitionMs < 150, 'Prepared transitions should be within a few rendered frames');else assert(buffers.length > 10, 'Delayed fixture must really buffer');
    assert(Math.abs(Number(await page.locator('.pro-editor').getAttribute('data-film-time')) - 12.5) < .0001, 'Stop exactly at effective film end');
    assert.deepEqual(await page.locator('.pro-library article strong').allTextContents(), Array.from({
      length: 10
    }, (_, i) => 'Scene 1 · Shot ' + (i + 1)));
    const seekTo = async t => page.getByLabel('Story position').evaluate((el, t) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(t));
      el.dispatchEvent(new Event('input', {
        bubbles: true
      }));
    }, t);
    await seekTo(2.5);
    await page.waitForFunction(() => document.querySelector('.pro-video-front')?.src.includes('v3'));
    await seekTo(.25);
    await page.waitForFunction(() => document.querySelector('.pro-video-front')?.src.includes('v1'));
    await page.getByRole('button', {
      name: 'Play',
      exact: true
    }).click();
    await page.waitForFunction(() => !document.querySelector('.pro-video-front').paused);
    await page.getByRole('button', {
      name: 'Pause',
      exact: true
    }).click();
    await page.evaluate(() => {
      const s = window.qaState,
        c = s.clips;
      const first = {
        ...c[1],
        id: 'split-a',
        sourceIn: .125,
        sourceOut: .75,
        texts: [{
          text: 'preserve',
          start: 0,
          end: .625,
          x: .4,
          y: .8,
          size: 30,
          color: '#ffffff'
        }],
        clipVolume: .7
      };
      const second = {
        ...c[1],
        id: 'split-b',
        sourceIn: .75,
        sourceOut: 1.375
      };
      window.qaSet({
        ...s,
        clips: [first, c[0], second, ...c.slice(2).filter(c => c.sourceTakeId !== 'v4')]
      });
    });
    const manual = await page.evaluate(() => window.qaState.clips);
    await page.reload();
    await boot();
    assert.deepEqual(await page.evaluate(() => window.qaState.clips), manual, 'Manual order persists on reload');
    await page.getByRole('button', {
      name: 'Restore Story Order',
      exact: true
    }).click();
    await page.waitForFunction(() => window.qaState.clips[0].sourceTakeId === 'v1');
    const restored = await page.evaluate(() => window.qaState.clips);
    assert.deepEqual(restored.map(c => c.id), [manual[1].id, manual[0].id, manual[2].id, ...manual.slice(3).map(c => c.id)]);
    assert.deepEqual(restored.find(c => c.id === 'split-a'), manual[0]);
    assert(!restored.some(c => c.sourceTakeId === 'v4'));
    await page.getByRole('button', {
      name: 'Undo',
      exact: true
    }).click();
    await page.waitForFunction(() => window.qaState.clips[0].id === 'split-a');
    await page.getByRole('button', {
      name: 'Redo',
      exact: true
    }).click();
    await page.waitForFunction(() => window.qaState.clips[0].sourceTakeId === 'v1');
    await seekTo(1.3);
    await page.getByRole('button', {
      name: 'Play',
      exact: true
    }).click();
    await page.waitForFunction(() => Number(document.querySelector('.pro-editor').dataset.filmTime) > 2.6);
    await page.getByRole('button', {
      name: 'Pause',
      exact: true
    }).click();
    assert.equal(await page.locator('.pro-preview video').count(), 2);
    fs.writeFileSync(path.join(out, 'browser-render-payload.json'), JSON.stringify(await page.evaluate(() => window.qaPayload()), null, 2));
    await page.screenshot({
      path: path.join(out, 'playback-editor.png'),
      fullPage: true
    });
    assert.deepEqual(errors, []);
    console.log('PASS: 10 clips, measured frame boundaries, buffering clock, audio isolation, trimmed/split playback, cross-source seeks, reverse-arrival assembly, numeric library order, persisted manual edits, restore order and undo/redo.');
  } catch (error) {
    console.log('DIAGNOSTICS', await page.evaluate(() => ({
      events: window.mediaEvents?.slice(-15),
      film: document.querySelector('.pro-editor')?.dataset.filmTime,
      buttons: Array.from(document.querySelectorAll('.pro-play')).map(e => e.getAttribute('aria-label')),
      buffers: Array.from(document.querySelectorAll('.pro-preview video')).map(v => ({
        src: v.getAttribute('src'),
        at: v.currentTime,
        ready: v.readyState,
        paused: v.paused,
        seeking: v.seeking,
        muted: v.muted,
        active: v.dataset.active
      })),
      buffering: !!document.querySelector('.pro-buffering')
    })).catch(() => ({
      unavailable: true
    })));
    await page.screenshot({
      path: path.join(out, 'playback-failure.png')
    }).catch(() => {});
    throw error;
  } finally {
    await browser.close();
    for (const t of timers) clearTimeout(t);
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
})().catch(e => {
  console.error(e);
  process.exitCode = 1;
});
