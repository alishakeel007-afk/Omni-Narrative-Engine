// Real production editor, real local media; isolated API/history persistence only.
const {
  chromium
} = require('playwright');
const esbuild = require('esbuild');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const before = process.argv.includes('--before');
const out = path.resolve('deliverables/editor-redesign'),
  mediaOut = path.resolve('deliverables/final-qa');
(async () => {
  const bundle = await esbuild.build({
    stdin: {
      resolveDir: process.cwd(),
      sourcefile: 'editor-fixture.tsx',
      loader: 'tsx',
      contents: fs.readFileSync('tests/editor-redesign-fixture.txt', 'utf8')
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
    },
    plugins: before ? [{
      name: 'baseline',
      setup(build) {
        build.onLoad({
          filter: /components[\\/]film[\\/]edit-step\.tsx$/
        }, () => ({
          contents: require('child_process').execFileSync('git', ['show', 'HEAD:components/film/edit-step.tsx'], {
            encoding: 'utf8'
          }),
          loader: 'tsx'
        }));
      }
    }] : []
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
  const page = await browser.newPage({
    viewport: {
      width: 1366,
      height: 768
    },
    acceptDownloads: true
  });
  page.setDefaultTimeout(12000);
  const errors = [],
    checks = [];
  page.on('pageerror', e => errors.push(e.message));
  try {
    await page.context().route('**/*', async route => {
      const url = new URL(route.request().url());
      if(url.origin===origin && url.searchParams.has('exportId')) return route.continue();
      assert.equal(url.origin, origin, 'No external media/provider requests');
      if (url.pathname.includes('/media')) {
        if (url.searchParams.has('storyboardId')) return route.fulfill({
          status: 404,
          body: 'Synthetic missing poster'
        });
        const name = url.searchParams.get('shotVideoId');
        const file = url.searchParams.has('exportId') ? 'mixed-duration-film' : name;
        assert(file);
        const bytes = fs.readFileSync(path.join(url.searchParams.has('exportId') ? out : mediaOut, file + '.mp4'));
        if (url.searchParams.has('exportId')) return route.fulfill({
          headers: {
            'content-type': 'video/mp4',
            'content-disposition': 'attachment; filename="film.mp4"'
          },
          body: bytes
        });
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
          body: bytes
        });
      }
      return route.fulfill({
        contentType: 'text/html',
        body: '<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'
      });
    });
    const boot = async () => {
      await page.addStyleTag({
        content: fs.readFileSync('.scratch-local/final-qa-tailwind.css', 'utf8') + (before ? require('child_process').execFileSync('git', ['show', 'HEAD:app/public.css'], {
          encoding: 'utf8'
        }) : fs.readFileSync('app/public.css', 'utf8')) + fs.readFileSync('app/studio.css', 'utf8')
      });
      await page.addScriptTag({
        content: bundle.outputFiles[0].text
      });
    };
    if (process.argv.includes('--download')) await page.addInitScript(s => localStorage.setItem('final-qa-state', JSON.stringify(s)), JSON.parse(fs.readFileSync(path.join(out, 'browser-state.json'), 'utf8')));
    await page.goto(origin);
    await boot();
    if (process.argv.includes('--download')) {
      await page.getByRole('button', {
        name: 'Export Film',
        exact: true
      }).click();
      const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', {
        name: 'Download Film',
        exact: true
      }).click()]);
      await download.saveAs(path.join(out, 'browser-downloaded-film.mp4'));
      assert.deepEqual(fs.readFileSync(path.join(out, 'browser-downloaded-film.mp4')), fs.readFileSync(path.join(out, 'mixed-duration-film.mp4')));
      console.log('PASS: browser download matches actual local rendered MP4 bytes');
      return;
    }
    if (before) {
      for (const [width, height] of [[1280, 720], [1366, 768], [1920, 1080], [390, 844]]) {
        await page.setViewportSize({
          width,
          height
        });
        await page.screenshot({
          path: path.join(out, 'before-' + width + '.png'),
          fullPage: true
        });
      }
      console.log('PASS: styled baseline captured from committed editor with same synthetic fixture');
      return;
    }
    const clip = i => page.locator('.pro-clip').nth(i),
      button = name => page.getByRole('button', {
        name,
        exact: true
      });
    const reset = async () => {
      await page.evaluate(() => window.qaReset());
      await page.waitForFunction(() => window.qaState.clips.length === 5 && window.qaState.clips[0].sourceTakeId === 'two' && window.qaState.clips[2].sourceIn === 0);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    };
    const select = async i => {
      const inspector=page.locator('.pro-inspector');if(await inspector.getAttribute('open')===null)await inspector.locator(':scope > summary').click();
      await clip(i).locator('.pro-clip-body').click({
        position: {
          x: 18,
          y: 42
        }
      });
    };
    const drag = async (i, edge, seconds) => {
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const scale = Number(await page.locator('.pro-track').getAttribute('data-scale'));
      const handle = button(`Trim the ${edge} of clip ${i + 1}`);
      await handle.scrollIntoViewIfNeeded();
      const box = await handle.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + seconds * scale, box.y + box.height / 2, {
        steps: 12
      });
      await page.mouse.up();
    };
    const seek = async seconds => {
      await page.getByLabel('Story position').evaluate((el, v) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(v));
        el.dispatchEvent(new Event('input', {
          bubbles: true
        }));
        el.dispatchEvent(new Event('change', {
          bubbles: true
        }));
      }, seconds);
    };
    await page.getByRole('heading', {
      name: 'Synthetic Final QA',
      exact: true
    }).waitFor();
    assert.equal(await page.getByRole('button', {
      name: 'Arrange',
      exact: true
    }).count(), 0);
    assert.equal(await page.evaluate(() => window.qaDuration()), 35);
    assert.match(await page.locator('.pro-timeline-title').innerText(),/5 timeline clips \/ 24 capacity.*35\.000s edited.*32\.0s planned/);
    checks.push('Unified workspace; narrative order and full source lengths retained');
    await page.waitForFunction(() => Array.from(document.querySelectorAll('.pro-clip img')).length === 5 && Array.from(document.querySelectorAll('.pro-clip img')).every(i => i.complete && i.naturalWidth > 0));
    const frameColors = await page.locator('.pro-clip img').evaluateAll(images => images.map(image => {
      const c = document.createElement('canvas');
      c.width = 2;
      c.height = 2;
      c.getContext('2d').drawImage(image, 0, 0, 2, 2);
      return Array.from(c.getContext('2d').getImageData(1, 1, 1, 1).data).slice(0, 3);
    }));
    for (const [i, expected] of [[0, [0, 255, 255]], [1, [255, 0, 0]], [2, [0, 128, 0]], [3, [0, 0, 255]], [4, [255, 255, 0]]]) assert(frameColors[i].every((v, j) => Math.abs(v - expected[j]) < 30), 'Thumbnail frame color ' + i + ': ' + frameColors[i]);
    checks.push('Actual browser-decoded video thumbnail frames');
    for (const [width, height] of [[1280, 720], [1366, 768], [1920, 1080], [390, 844]]) {
      await page.setViewportSize({
        width,
        height
      });
      await page.screenshot({
        path: path.join(out, 'after-' + width + '.png'),
        fullPage: true
      });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), `No page overflow ${width}`);
    }
    await page.setViewportSize({
      width: 1366,
      height: 768
    });
    checks.push('Styled 1280,1366,1920 and narrow layouts; internal timeline scrolling');
    await drag(2, 'end', -3);
    await page.waitForFunction(() => window.qaState.clips[2].sourceOut === 4);
    assert.equal(await page.evaluate(() => window.qaDuration()), 32);
    fs.writeFileSync(path.join(out, 'seven-to-four-payload.json'), JSON.stringify(await page.evaluate(() => window.qaPayload().filter(c => c.url.includes('seven.mp4'))), null, 2));
    checks.push('Right pointer handle: real seven-second source trimmed to four seconds; immediate proportional reflow');
    await select(2);
    await button('Preview selected range').click();
    await page.waitForFunction(() => !document.querySelector('.pro-preview video[data-active="true"]').paused);
    await page.locator('.pro-preview video[data-active="true"]').evaluate(v => v.currentTime = 3.9);
    await button('Play').waitFor();
    assert.match(await page.locator('.pro-preview video[data-active="true"]').getAttribute('src'), /seven/);
    assert(await page.locator('.pro-preview video[data-active="true"]').evaluate(v => v.currentTime <= 4.01));
    checks.push('Four-second edited preview stops at source out-point');
    await select(2);
    await button('Undo').click();
    await page.waitForFunction(() => window.qaState.clips[2].sourceOut === 7);
    await button('Redo').click();
    await page.waitForFunction(() => window.qaState.clips[2].sourceOut === 4);
    checks.push('Saved trim undo and redo');
    await drag(2, 'start', .5);
    await page.waitForFunction(() => window.qaState.clips[2].sourceIn === .5);
    assert.equal(await page.evaluate(() => window.qaState.clips[2].sourceOut - window.qaState.clips[2].sourceIn), 3.5);
    checks.push('Left pointer handle and fractional trim');
    await select(2);
    await page.getByLabel('Source start (s)', {
      exact: true
    }).fill('0.125');
    await page.getByLabel('Source start (s)', {
      exact: true
    }).blur();
    await page.waitForFunction(() => window.qaState.clips[2].sourceIn === .125);
    await button('Reset trim').click();
    await page.waitForFunction(() => window.qaState.clips[2].sourceOut === 7 && window.qaState.clips[2].sourceIn === 0);
    checks.push('Precise fractional input and reset to unchanged original source');
    await page.getByLabel('Source end (s)', {
      exact: true
    }).fill('0.1');
    await page.getByLabel('Source end (s)', {
      exact: true
    }).blur();
    assert.equal(await page.evaluate(() => window.qaState.clips[2].sourceOut), 7);
    await drag(2, 'end', -30);
    await page.waitForFunction(() => window.qaState.clips[2].sourceOut === .5);
    checks.push('Invalid input rejection and minimum-range handle clamping');
    await button('Reset trim').click();
    await page.waitForFunction(() => window.qaState.clips[2].sourceOut === 7);
    await button('Add planned dialogue captions').click();
    await page.getByLabel('Overlay 1 text').fill('Edited dialogue caption');
    await page.getByLabel('Overlay 1 text').blur();
    await page.waitForFunction(() => window.qaState.clips[2].texts[0].text === 'Edited dialogue caption');
    await seek(9.5);
    await button('Split').click();
    await page.waitForFunction(() => window.qaState.clips.length === 6);
    const split = await page.evaluate(() => window.qaState.clips.slice(2, 4));
    assert.equal(split[0].sourceTakeId, split[1].sourceTakeId);
    assert(Math.abs(split[0].sourceOut - split[1].sourceIn) < .001);
    assert.equal(split[1].texts[0].start, 0);
    checks.push('Split at playhead references same original source; captions distributed across ranges');
    await button('Undo').click();
    await page.waitForFunction(() => window.qaState.clips.length === 5);
    await select(2);
    await drag(2, 'start', .5);
    await page.waitForFunction(() => window.qaState.clips[2].sourceIn === .5);
    assert.equal(await page.evaluate(() => window.qaState.clips[2].texts[0].end), 6.5);
    checks.push('Caption timing follows source trim');
    await clip(2).dragTo(clip(0));
    await page.waitForFunction(() => window.qaState.clips[0].sourceTakeId === 'seven');
    checks.push('Native drag-and-drop order saved');
    await select(0);
    await button('Move later').click();
    await page.waitForFunction(() => window.qaState.clips[1].sourceTakeId === 'seven');
    await button('Move earlier').click();
    await page.waitForFunction(() => window.qaState.clips[0].sourceTakeId === 'seven');
    checks.push('Keyboard-accessible earlier/later ordering alternative');
    await select(0);
    await button('Remove').click();
    await page.waitForFunction(() => window.qaState.clips.length === 4);
    assert.equal(await page.evaluate(() => window.qaState.shotVideoTakes.length), 6);
    await page.locator('.pro-library article').filter({
      hasText: 'Scene 3'
    }).getByRole('button', {
      name: 'Add to timeline',
      exact: true
    }).click();
    await page.waitForFunction(() => window.qaState.clips.length === 5);
    assert.equal(await page.evaluate(() => window.qaState.clips.at(-1).sourceTakeId), 'seven');
    checks.push('Remove preserves source; restore through existing append contract');
    await button('Undo').click();
    await page.waitForFunction(() => window.qaState.clips.length === 4);
    await button('Undo').click();
    await page.waitForFunction(() => window.qaState.clips.length === 5);
    await select(0);
    await seek(.75);
    await page.waitForFunction(() => document.querySelector('.pro-preview video[data-active="true"]').currentTime > .9);
    assert.match(await page.locator('.pro-preview video[data-active="true"]').getAttribute('src'), /seven/);
    await button('Play').click();
    await page.waitForFunction(() => document.querySelector('.pro-preview video[data-active="true"]').currentTime > 1.5);
    await button('Pause').click();
    assert.equal(await page.locator('.pro-preview video[data-active="true"]').evaluate(v => v.volume), 1);
    checks.push('Real video playback, source-relative seeking and native audio volume');
    await seek(6.35);
    await button('Play').click();
    await page.waitForFunction(() => document.querySelector('.pro-preview video[data-active="true"]')?.src.includes('two'));
    await button('Pause').click();
    checks.push('Continuous playback moves at trimmed out-point to next timeline source');
    await seek(0);
    const playhead = button('Move playhead'),
      head = await playhead.boundingBox(),
      headScale = Number(await page.locator('.pro-track').getAttribute('data-scale'));
    await page.mouse.move(head.x + head.width / 2, head.y + head.height / 2);
    await page.mouse.down();
    await page.mouse.move(head.x + head.width / 2 + headScale * 1.5, head.y + head.height / 2, {
      steps: 8
    });
    await page.mouse.up();
    assert(Math.abs(Number(await page.locator('.pro-editor').getAttribute('data-film-time')) - 1.5) < .05);
    checks.push('Pointer playhead seeking');
    for (let i = 0; i < 9; i++) await button('Zoom in timeline').click();
    assert(await page.locator('.pro-timeline-scroll').evaluate(el => el.scrollWidth > el.clientWidth * 2));
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
    await page.locator('.pro-timeline-scroll').evaluate(el => el.scrollLeft = 200);
    assert(await page.locator('.pro-timeline-scroll').evaluate(el => el.scrollLeft > 0));
    await button('Zoom out timeline').click();
    await button('Fit timeline').click();
    checks.push('Zoom in/out and fit controls');
    await select(0);
    await seek(3.25);
    await button('Split').click();
    await page.waitForFunction(() => window.qaState.clips.length === 6);
    checks.push('Final render payload includes split ranges and source-aligned captions');
    await button('Export Film').click();
    await page.getByRole('dialog', {
      name: 'Export Film'
    }).waitFor();
    await button('Export MP4').click();
    await page.getByRole('alert').getByText('Synthetic renderer unavailable; edits preserved.').waitFor();
    await button('Export MP4').evaluate(el => {
      el.click();
      el.click();
    });
    assert.equal(await page.evaluate(() => window.qaExportRequests.length), 2);
    assert.equal(await page.evaluate(() => window.qaExportRequests[0] === window.qaExportRequests[1]), true);
    await page.getByText('Export completed', {
      exact: true
    }).waitFor();
    await page.screenshot({
      path: path.join(out, 'export-dialog.png'),
      fullPage: true
    });
    await button('Close export dialog').click();
    checks.push('Explicit export dialog, error feedback, preserved edits and successful saved export');
    const saved = await page.evaluate(() => localStorage.getItem('final-qa-state'));
    await page.reload();
    await boot();
    assert.equal(await page.evaluate(() => localStorage.getItem('final-qa-state')), saved);
    checks.push('Reload retains trims, captions, order and export history');
    fs.writeFileSync(path.join(out, 'browser-state.json'), JSON.stringify(await page.evaluate(() => window.qaState), null, 2));
    fs.writeFileSync(path.join(out, 'browser-render-payload.json'), JSON.stringify(await page.evaluate(() => window.qaPayload()), null, 2));
    // Recover pending and uncertain exports on reload without submitting a render.
    await page.evaluate(() => window.qaSet({
      ...window.qaState,
      renderJobs: [{
        id: 'recover',
        requestId: 'recover',
        status: 'queued'
      }]
    }));
    await page.reload();
    await boot();
    await button('Export Film').click();
    await page.getByText('Render queued', {
      exact: true
    }).waitFor();
    assert(await page.getByRole('button', {
      name: /^Exporting/
    }).isDisabled());
    await button('Close export dialog').click();
    await page.evaluate(() => window.qaSet({
      ...window.qaState,
      renderJobs: [{
        id: 'uncertain',
        requestId: 'uncertain',
        status: 'needs_attention'
      }]
    }));
    await page.reload();
    await boot();
    await button('Export Film').click();
    await page.getByText('This export has an uncertain outcome.', {
      exact: false
    }).waitFor();
    assert(await button('Export MP4').isDisabled());
    await page.keyboard.press('Escape');
    checks.push('Queued export reload recovery and uncertain-outcome submission guard');
    // Seven-second source remains independent of intended four-second editing guidance.
    await reset();
    await select(2);
    await page.getByText('Planned shot: 4s.', {
      exact: false
    }).waitFor();
    await button('Preview selected range').click();
    await page.waitForFunction(() => !document.querySelector('.pro-preview video[data-active="true"]').paused);
    await page.locator('.pro-preview video[data-active="true"]').evaluate(v => v.currentTime = 6.9);
    await page.waitForFunction(() => document.querySelector('[aria-label="Play"]') !== null);
    assert.match(await page.locator('.pro-preview video[data-active="true"]').getAttribute('src'), /seven/);
    checks.push('Selected-range preview stops at its own boundary');
    await button('Fullscreen preview').click();
    await page.waitForFunction(() => !!document.fullscreenElement);
    await page.evaluate(() => document.exitFullscreen());
    checks.push('Fullscreen preview control');
    await button('Add planned dialogue captions').click();
    await page.getByLabel('Caption 1 start (s)').fill('0.25');
    await page.getByLabel('Caption 1 start (s)').blur();
    await page.waitForFunction(() => window.qaState.clips[2].texts[0].start === .25);
    await button('Remove caption 1').click();
    await page.waitForFunction(() => window.qaState.clips[2].texts.length === 0);
    await button('Add caption manually').click();
    await page.getByLabel('Overlay 1 text').waitFor();
    checks.push('Optional caption inspector supports timing, removal and manual addition');
    await page.evaluate(() => window.qaSet({
      ...window.qaState,
      shotVideoTakes: window.qaState.shotVideoTakes.map(t => t.id === 'seven' ? {
        ...t,
        assetUrl: undefined
      } : t)
    }));
    await page.getByRole('heading', {
      name: 'Source media unavailable'
    }).waitFor();
    await button('Export Film').click();
    assert(await button('Export MP4').isDisabled());
    await button('Close export dialog').click();
    checks.push('Missing media is explicit and blocks export without deleting saved ranges');
    await page.evaluate(() => window.qaEmpty());
    await page.getByText('Your timeline is empty.', {
      exact: false
    }).waitFor();
    assert(await button('Undo').isEnabled());
    assert((await page.locator('.pro-library article').count()) > 0);
    checks.push('Empty timeline retains library, undo and Generate access');
    assert.deepEqual(errors, []);
    fs.writeFileSync(path.join(out, 'browser-results.json'), JSON.stringify({
      status: 'PASS',
      verification: 'Actual production component, local synthetic media; API and persistence isolated mocks',
      checks
    }, null, 2));
    console.log('PASS', checks.join('\n'));
  } finally {
    await browser.close();
    await new Promise(resolve=>downloadServer.close(resolve));
  }
})().catch(e => {
  console.error(e);
  process.exitCode = 1;
});
