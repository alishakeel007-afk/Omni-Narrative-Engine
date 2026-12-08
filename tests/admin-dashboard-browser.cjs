const assert = require("node:assert/strict");
const fs = require("node:fs");
const esbuild = require("esbuild");
const { chromium } = require("playwright");
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const initial = {
  generatedAt: "2026-12-07T12:00:00.000Z",
  scope: { jobsLoaded: 3, jobsTotal: 3, jobsTruncated: false, workspacesLoaded: 1 },
  generation: {
    jobs: { total: 3, counts: { complete: 1, running: 1, needs_attention: 1 } },
    kinds: { total: 3, counts: { video: 2, image: 1 } }, targets: { total: 3, counts: { "shot-video": 2, storyboard: 1 } },
    phases: { total: 3, counts: { done: 1, poll: 1, submitting: 1 } }, providers: { total: 3, counts: { "modal-ltx": 1, unreported: 2 } },
    active: 1, terminal: 2, successful: 1, failed: 1, successRate: .5,
    latency: { count: 2, averageMs: 90000, p50Ms: 60000, p95Ms: 120000 }, latencyByKind: {},
  },
  media: { workspaces: 1, scenes: 3, plannedShots: 5, storyboards: 4, videos: 2, selectedVideos: 1, exports: 1 },
  evaluation: {
    evaluations: { total: 1, counts: { complete: 1 } }, face: { total: 1, counts: { match: 1 } }, wardrobe: { total: 1, counts: { unavailable: 1 } },
    faceSimilarity: { count: 1, average: .84, minimum: .84, maximum: .84 }, wardrobeEvidenceScore: { count: 0, average: null, minimum: null, maximum: null },
    duration: { count: 1, averageMs: 3000, p50Ms: 3000, p95Ms: 3000 }, evaluatedVideos: 1, totalVideos: 2, coverage: .5,
    policyVersions: { total: 1, counts: { "provisional-1": 1 } }, modelVersions: { total: 1, counts: { "identity-v1": 1 } },
  },
  usage: { recordedCostUsd: .2, jobsWithCost: 1, estimatedCostUsd: .0577, jobsWithEstimatedCost: 1, jobsWithLifecycleCost:1,jobsWithOtherCost:0, costEstimateNote: "Estimated allocated cost including recorded startup and attributed idle. Missing other charges need billing data. Not an invoice.", timingLookups: {attempted:1,recovered:1,unavailable:0,remaining:0}, jobsWithCredits: 0, recordedCredits: 0, inputTokens: 100, outputTokens: 20, totalTokens: 120, jobsWithTokens: 1, unreportedCostJobs: 1, balance: null, balanceReason: "Provider balance is unavailable." },
  requests: [{ id: "request-1", workspaceId: "workspace", workspaceTitle: "Demo film", kind: "video", target: "shot-video", provider: "modal-ltx", status: "complete", phase: "done", createdAt: "2026-12-07T11:00:00.000Z", updatedAt: "2026-12-07T11:02:00.000Z", latencyMs: 120000, attempts: 1, error: null, costUsd: .2, credits: null, inputTokens: 100, outputTokens: 20, totalTokens: 120, executionSeconds: 80 }],
  workspaces: [{ id: "workspace", ownerId: "owner", title: "Demo film", revision: 8, updatedAt: "2026-12-07T12:00:00.000Z", scenes: 3, plannedShots: 5, storyboards: 4, videos: 2, selectedVideos: 1, evaluations: 1, exports: 1 }],
};

(async () => {
  const {loadTs} = require('../scripts/test-studio.cjs');
  const {estimateModalCost} = loadTs('lib/admin/modal-cost.ts');
  const metrics = loadTs('lib/admin/metrics.ts',{'@/lib/prisma':{prisma:{}},'@/lib/studio/ltx':{}});
  initial.usage.costEstimateNote = metrics.buildAdminOverview([],[]).usage.costEstimateNote;
  initial.requests.push({...initial.requests[0],id:'estimated-request',costUsd:null,executionSeconds:30,costEstimate:estimateModalCost({provider:'modal-ltx',usage:{executionSeconds:30,lifecycle:{version:'modal-lifecycle-v1',containerId:'fixture-container',startupSeconds:0,idleSeconds:30,idleBasis:'configured-window',settled:false}}},'')});
  const output = path.join(process.cwd(), '.scratch-local', 'admin-layout');
  fs.mkdirSync(output, { recursive: true });
  execFileSync(process.execPath,['node_modules/tailwindcss/lib/cli.js','-i','app/globals.css','-o',path.join(output,'tailwind.css')],{stdio:'pipe'});
  const bundle = await esbuild.build({ stdin: { resolveDir: process.cwd(), sourcefile: "admin-test.tsx", loader: "tsx", contents: `import React from 'react';import{createRoot}from'react-dom/client';import{AdminDashboardScreen}from'./screens/AdminDashboardScreen';createRoot(document.getElementById('root')!).render(<AdminDashboardScreen initial={window.__ADMIN_EMPTY ? undefined : ${JSON.stringify(initial)}}/>);` }, bundle: true, write: false, format: "iife", platform: "browser", jsx: "automatic", alias: { "@": process.cwd() } });
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const regular = { id:'11111111-1111-4111-8111-111111111111', name:'A deliberately long user display name for checking narrow layouts', email:'long.account.name.for.layout.verification@example.test', createdAt:'2026-12-07T00:00:00Z', lastSignInAt:null, blocked:false, deleted:false, protected:false, version:0, dailyVideos:5, dailyImages:10, dailyStories:2, maxProjects:20, today:{videos:2,images:3,stories:1}, projects:4 };
    const users = [regular, {...regular,id:'22222222-2222-4222-8222-222222222222',email:'admin@example.test',name:'Administrator',protected:true}];
    const mutations=[];
    let paginated = false;
    let failGeneration = false;
    let generationCalls = 0;
    let detailCalls = 0;
    await page.route("http://localhost:31982/**", async route => {
      if(route.request().url().includes('/fonts/')) return route.fulfill({contentType:'font/ttf',body:fs.readFileSync('public/fonts/Manrope.ttf')});
      if(route.request().url().includes('/api/admin/overview')) {
        const section = new URL(route.request().url()).searchParams.get('section');
        if(section==='generation') { generationCalls++; if(failGeneration) return route.fulfill({status:503,json:{error:'Database timeout fixture'}}); }
        const fields=section==='generation'?['generation','scope']:section==='production'?['media','evaluation','workspaces']:['usage'];
        return route.fulfill({json:Object.fromEntries(['generatedAt',...fields].map(key=>[key,initial[key]]))});
      }
      if(route.request().url().includes('/api/admin/requests')) {
        const params=new URL(route.request().url()).searchParams;
        if(params.has('id')) {detailCalls++;return route.fulfill({json:{id:params.get('id'),status:'complete',text:'Full request detail fixture'}});}
        const current=Number(params.get('page')||1);
        const rows=paginated?Array.from({length:51},(_,index)=>({...initial.requests[0],id:`paged-${index}`,workspaceTitle:`Film ${index}`})):initial.requests;
        return route.fulfill({json:{rows:rows.slice((current-1)*25,current*25),page:current,hasMore:current*25<rows.length,generatedAt:initial.generatedAt}});
      }
      if(route.request().url().includes('/api/admin/users')) {
        if(route.request().method()==='POST') {
          const body=route.request().postDataJSON(); mutations.push(body);
          if(body.action==='update') Object.assign(users[0],body.policy,{name:body.name,version:1});
          return route.fulfill({json:body.action==='delete'?{message:'Accounts removed.',results:body.userIds.map(userId=>({userId,deleted:true}))}:{message:'Account updated.'}});
        }
        return route.fulfill({json:{users,page:1,hasMore:false,controlsEnabled:true}});
      }
      return route.fulfill({ contentType: "text/html", body: `<meta name="viewport" content="width=device-width,initial-scale=1"><style>@font-face{font-family:AdminFixture;src:url('/fonts/Manrope.ttf')}body{font-family:AdminFixture,Arial,sans-serif}${fs.readFileSync('.scratch-local/admin-layout/tailwind.css','utf8')}\n${fs.readFileSync('app/public.css','utf8')}\n${fs.readFileSync("app/admin/admin.css", "utf8")}</style><div id="root"></div>` });
    });
    await page.goto("http://localhost:31982");
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.getByRole("heading", { name: "Administration", exact:true }).waitFor();
    await page.evaluate(()=>document.fonts.ready);
    for(const width of [390,768,1024,1440]) {
      await page.setViewportSize({width,height:1000});
      for(const tab of ['Overview','Generation','Consistency','Errors','Usage','Stories','Users']) {
        await page.getByRole('button',{name:tab,exact:true}).click();
        if(tab==='Users') await page.getByRole('button',{name:'Edit account',exact:true}).first().waitFor();
        if(tab==='Usage') {
          await page.locator('details summary').click();
          await page.getByText(/Assumed deployment defaults/).waitFor();
          assert.equal(await page.getByText(/5.77 cents/).count(),1);
          await page.getByText(/provisional tail/).waitFor();
          await page.getByText('Other charges: unavailable',{exact:true}).waitFor();
        }
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,`${tab} has no horizontal page overflow at ${width}`);
        const overlaps=await page.locator('.admin-card').evaluateAll(cards=>cards.flatMap(card=>{
          const elements=[...card.children].map(child=>({name:child.tagName,rect:child.getBoundingClientRect()}));
          return elements.flatMap((a,i)=>elements.slice(i+1).filter(b=>a.rect.left<b.rect.right-.5&&a.rect.right>b.rect.left+.5&&a.rect.top<b.rect.bottom-.5&&a.rect.bottom>b.rect.top+.5).map(b=>a.name+' overlaps '+b.name));
        }));
        assert.deepEqual(overlaps,[],`${tab} card values and labels must not overlap at ${width}`);
        await page.screenshot({path:path.join(output,`${tab.toLowerCase()}-${width}.png`),fullPage:true});
      }
    }
    assert.equal(await page.getByRole('button',{name:'Edit account',exact:true}).nth(1).isDisabled(),true);
    await page.getByRole('button',{name:'Edit account',exact:true}).first().click();
    const dialog=page.getByRole('dialog');
    await dialog.getByLabel('Display name',{exact:true}).fill('Updated account');
    await dialog.getByLabel('Videos per day',{exact:true}).fill('0');
    await dialog.getByLabel('Block access to the studio').check();
    await page.screenshot({path:path.join(output,'account-editor-desktop.png'),fullPage:true});
    await page.setViewportSize({width:390,height:844});
    assert.equal(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth),true,'Account dialog has no horizontal overflow.');
    await page.screenshot({path:path.join(output,'account-editor-mobile.png'),fullPage:true});
    await dialog.getByRole('button',{name:'Save account',exact:true}).click();
    await page.getByText('Account updated.',{exact:true}).waitFor();
    assert.equal(mutations[0].policy.dailyVideos,0);
    assert.equal(mutations[0].policy.blocked,true);
    await page.getByRole('button',{name:'Select all users',exact:true}).click();
    await page.getByRole('button',{name:'Delete selected (1)',exact:true}).click();
    assert.equal(await dialog.getByRole('button',{name:'Delete accounts',exact:true}).isDisabled(),true);
    await dialog.getByLabel('Type DELETE SELECTED USERS to continue').fill('DELETE SELECTED USERS');
    await page.screenshot({path:path.join(output,'delete-confirmation-mobile.png'),fullPage:true});
    await dialog.getByRole('button',{name:'Keep accounts',exact:true}).click();
    assert.equal(mutations.length,1,'Cancelling bulk deletion sends no mutation.');
    await page.getByRole('button',{name:'Delete selected (1)',exact:true}).click();
    await dialog.getByLabel('Type DELETE SELECTED USERS to continue').fill('DELETE SELECTED USERS');
    await dialog.getByRole('button',{name:'Delete accounts',exact:true}).click();
    await page.getByText(/1 accounts removed/).waitFor();
    assert.deepEqual(mutations[1].userIds,[regular.id]);
    paginated = true;
    await page.getByRole('button',{name:'Generation',exact:true}).click();
    await page.getByRole('button',{name:'Next requests',exact:true}).click();
    await page.getByText(/Page 2/).waitFor();
    assert.equal(await page.locator('tbody tr').count(),25);
    assert.equal(detailCalls,0,'Details are not fetched before explicitly opening a request.');
    await page.getByRole('button',{name:/View details: Film 25/}).click();
    await page.getByText('Full request detail fixture',{exact:true}).waitFor();
    assert.equal(detailCalls,1);
    await page.getByRole('button',{name:'Previous requests',exact:true}).click();
    await page.getByText(/Page 1/).waitFor();
    await page.reload();
    await page.evaluate(()=>{window.__ADMIN_EMPTY=true;});
    failGeneration=true;
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    await page.getByRole('button',{name:'Retry generation',exact:true}).waitFor();
    assert.equal(await page.getByText('$0.2577',{exact:true}).count(),1,'Usage loads despite failed generation query.');
    await page.getByRole('button',{name:'Consistency',exact:true}).click();
    await page.getByText('Face evidence average',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Users',exact:true}).click();
    await page.getByRole('button',{name:'Edit account',exact:true}).first().waitFor();
    failGeneration=false;
    await page.getByRole('button',{name:'Overview',exact:true}).click();
    const beforeRetry=generationCalls;
    await page.getByRole('button',{name:'Retry generation',exact:true}).click();
    await page.getByRole('button',{name:'Retry generation',exact:true}).waitFor({state:'hidden'});
    assert.equal(generationCalls,beforeRetry+1);
    console.log('PASS: server-paged history, lazy details, independent section failure, working users/consistency, explicit retry.');
    console.log("PASS: seven admin views at 390, 768, 1024 and 1440px, card overlap checks, user editing, zero allowance, blocking, protected administrators and confirmed bulk deletion. Isolated fixtures only.");
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
