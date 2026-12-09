const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const esbuild = require("esbuild");
const { chromium } = require("@playwright/test");
const { loadTs } = require("../scripts/test-studio.cjs");

const root = path.resolve(__dirname, "..");
const snapshot = loadTs("lib/film/story-snapshot.ts").storySnapshot;
const criteria = loadTs("lib/film/story-quality-policy.ts").STORY_QUALITY_CRITERIA;
const state = {
  version: 2,
  revision: 0,
  step: "script",
  language: "en",
  title: "The Lighthouse Key",
  premise: "A keeper finds a key and opens the lighthouse.",
  world: "A stormy coast.",
  sourceScript: "A keeper finds a brass key. The key opens the lighthouse in a storm.",
  characters: [{ id: "character-1", name: "Rowan", appearance: "A yellow raincoat.", locked: true, motivation: "Protect the coast." }],
  scenes: [
    { id: "scene-1", title: "The discovery", description: "Rowan finds a brass key.", visualAction: "Rowan finds a brass key.", characterIds: ["character-1"], dialogues: [], takes: [] },
    { id: "scene-2", title: "The beacon", description: "Rowan opens the lighthouse.", visualAction: "Rowan opens the lighthouse.", characterIds: ["character-1"], dialogues: [{ id: "line-1", character: "Rowan", text: "The light can guide them home." }], takes: [] },
  ],
  messages: [],
  timeline: [],
  clips: [],
  edits: {},
};

const findingId = "223e4567-e89b-12d3-a456-426614174001";
const correctionId = "323e4567-e89b-12d3-a456-426614174002";
const evaluationId = "123e4567-e89b-12d3-a456-426614174000";
const validationId = "523e4567-e89b-12d3-a456-426614174004";
const calls = [];
let current = structuredClone(state);
let validationFinished = false;
let forceRateLimit = false;
let forceNoFindings = false;
let refineFailure = "";

function makeRecord(type, status, semantic) {
  const record = {
    id: type === "validation" ? validationId : evaluationId,
    evaluationType: type,
    fingerprint: "mock-fingerprint",
    requirementsFingerprint: "mock-requirements",
    createdAt: new Date().toISOString(),
    sourceRevision: current.revision,
    status,
    structural: [],
    semantic: semantic ?? { status: "not-requested", model: "configured-test/model", criteria: [], findings: [] },
    recommendations: [],
    storySnapshot: snapshot(current),
    requestCount: 0,
    policyVersion: "story-quality-policy-v2",
    rubricVersion: "story-quality-rubric-v1",
    reviewThreshold: 80,
  };
  if (semantic?.status === "complete" && !forceNoFindings) {
    record.semantic.findings = [{
      id: findingId, source: "semantic", code: "semantic.characterConsistency", criterionId: "characterConsistency",
      severity: "medium", message: "Show why Rowan takes this risk.", sceneIds: ["scene-2"],
      evidence: "Rowan opens the lighthouse.", suggestion: "Connect the choice to Rowan's motivation.",
    }];
    record.recommendations = [{
      id: correctionId, sourceFindingIds: [findingId], sourceCodes: ["semantic.characterConsistency"],
      category: "motivation", issue: "Show why Rowan takes this risk.", evidence: "Rowan opens the lighthouse.",
      sceneIds: ["scene-2"], dependentSceneIds: [], proposedCorrection: "Connect the action to the established motivation.",
      constraints: ["Keep all stable identifiers."],
    }];
  }
  return record;
}

function json(response, value, status = 200) {
  response.writeHead(status, { "content-type": "application/json" });
  // jsonb can reorder object keys independently at every nesting level.
  response.end(JSON.stringify(value, (_key, item) => item && typeof item === "object" && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).reverse()) : item));
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, "http://127.0.0.1");
  if (url.pathname === "/") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<div id="root"></div><script src="/app.js"></script>`);
    return;
  }
  if (url.pathname === "/app.js") {
    response.writeHead(200, { "content-type": "text/javascript" });
    response.end(bundle);
    return;
  }
  if (url.pathname === "/fixture") return json(response, current);
  if (url.pathname !== "/api/studio/workspace-1/story-quality" || request.method !== "POST") {
    json(response, { error: "Not found" }, 404);
    return;
  }
  let text = "";
  for await (const chunk of request) text += chunk;
  const input = JSON.parse(text);
  calls.push(input.action);

  if (input.action === "validate") {
    validationFinished = false;
    await new Promise((resolve) => setTimeout(resolve, 1500));
    current.revision++;
    const record = makeRecord("validation", "complete");
    current.storyQuality = [...(current.storyQuality ?? []), record];
    validationFinished = true;
    return json(response, { state: structuredClone(current), record, cached: false });
  }
  if (input.action === "reserve") {
    current.revision++;
    const record = makeRecord("hybrid", "processing", { status: "processing", model: "configured-test/model", criteria: [], findings: [] });
    current.storyQuality = [...(current.storyQuality ?? []), record];
    return json(response, { state: structuredClone(current), record, reserved: true });
  }
  if (input.action === "claim") {
    current.revision++;
    const record = current.storyQuality.find((item) => item.id === input.evaluationId);
    record.status = "running";
    record.semantic.status = "running";
    return json(response, { state: structuredClone(current), record });
  }
  if (input.action === "run") {
    await new Promise((resolve) => setTimeout(resolve, 800));
    current.revision++;
    const record = current.storyQuality.find((item) => item.id === input.evaluationId);
    if (forceRateLimit) { record.status = "failed"; record.semantic = { status:"rate-limited", model:"configured-test/model", criteria:[], findings:[], error:"Groq is rate-limited." }; return json(response, {state:structuredClone(current),record,error:"Groq is rate-limited."}); }
    record.status = "complete";
    record.semantic = {
      status: "complete", model: "configured-test/model",
      criteria: criteria.map((criterion) => ({ id: criterion.id, rating: 85, explanation: `${criterion.label} is supported.`, weaknesses: [] })),
      findings: [], score: 85,
    };
    const withFinding = makeRecord("hybrid", "complete", record.semantic);
    Object.assign(record, withFinding);
    return json(response, { state: structuredClone(current), record });
  }
  if (input.action === "refine") {
    if (input.expectedRevision !== current.revision) return json(response, { error: "Workspace conflict" }, 409);
    if (refineFailure === "missing") return json(response, { state: structuredClone(current) });
    if (refineFailure === "error") return json(response, { state: structuredClone(current), error: "The proposal could not be saved." });
    if (refineFailure === "invalid") return json(response, { error: "Gemini returned an invalid targeted revision. Your story was not changed." }, 502);
    const original = snapshot(current);
    const proposed = structuredClone(current);
    proposed.scenes.find((scene) => scene.id === "scene-2").visualAction = "Rowan remembers the promise to protect the coast and opens the lighthouse.";
    proposed.scenes.find((scene) => scene.id === "scene-2").description = proposed.scenes.find((scene) => scene.id === "scene-2").visualAction;
    const revised = snapshot(proposed);
    current.revision++;
    current.pendingStoryRevision = { baseRevision: current.revision, authorizedSceneIds: ["scene-2"], revision: {
      id: "423e4567-e89b-12d3-a456-426614174003",
      createdAt: new Date().toISOString(),
      evaluationId,
      findingIds: [correctionId],
      sceneIds: ["scene-2"],
      original,
      revised,
      before: original.scenes.filter((scene) => scene.id === "scene-2"),
      after: revised.scenes.filter((scene) => scene.id === "scene-2"),
    } };
    return json(response, { state: structuredClone(current), proposal: current.pendingStoryRevision });
  }
  if (input.action === "accept-revision" || input.action === "reject-revision") {
    if (input.expectedRevision !== current.revision || current.pendingStoryRevision?.revision.id !== input.proposalId) return json(response, { error: "Workspace conflict" }, 409);
    const proposal = current.pendingStoryRevision;
    if (input.action === "accept-revision") {
      current.scenes.find(scene => scene.id === "scene-2").visualAction = proposal.revision.revised.scenes[1].visualAction;
      current.scenes.find(scene => scene.id === "scene-2").description = proposal.revision.revised.scenes[1].visualAction;
      current.storyRevisions = [proposal.revision];
    }
    delete current.pendingStoryRevision; current.revision++;
    return json(response, { state: structuredClone(current) });
  }
  return json(response, { error: "Unsupported action" }, 400);
});

let bundle;

async function main() {
  const built = await esbuild.build({
    stdin: {
      contents: `import React,{useState} from 'react'; import {createRoot} from 'react-dom/client'; import {StoryQualityReview} from '@/components/film/story-quality-review'; import {ConfirmationProvider} from '@/components/ui/confirmation'; fetch('/fixture').then(r=>r.json()).then(initial=>{ function App(){const [value,setValue]=useState(initial);const [tab,setTab]=useState(true);return <main><button onClick={()=>setTab(v=>!v)}>Switch tab</button>{tab && <StoryQualityReview projectId="workspace-1" state={value} onState={setValue}/>}</main>} createRoot(document.getElementById('root')).render(<ConfirmationProvider><App/></ConfirmationProvider>); });`,
      resolveDir: root,
      loader: "tsx",
    },
    bundle: true,
    write: false,
    jsx: "automatic",
    platform: "browser",
    format: "iife",
    define: { "process.env.NODE_ENV": '"development"', "process.env": "{}" },
    alias: { "@": root },
  });
  bundle = built.outputFiles[0].text;
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage(); let nativeDialogs = 0; page.on("dialog", dialog => { nativeDialogs++; void dialog.dismiss(); });
    await page.goto(`http://127.0.0.1:${address.port}`);
    assert.equal(calls.length, 0, "loading or rendering the page does not trigger an evaluation request");
    const start = Date.now();
    await page.getByRole("button", { name: "Quick Check" }).click();
    await page.getByText(/These quick-check findings remain visible/).waitFor();
    const localMs = Date.now() - start;
    assert.equal(validationFinished, false, "local findings appear before the delayed save completes");
    await page.getByText("Structural validation", { exact: true }).waitFor();
    assert.deepEqual(calls, ["validate"]);
    await page.getByRole("button", { name: "Quick Check" }).click();
    await page.getByText(/Reused the saved structural validation/).waitFor();
    assert.deepEqual(calls, ["validate"], "unchanged local validation does not save again");

    await page.getByRole("button", { name: "Deep Story Review" }).click();
    let confirmation = page.getByRole("alertdialog");
    await confirmation.waitFor();
    assert.equal(await confirmation.getAttribute("aria-modal"), "true");
    assert.equal(await confirmation.getAttribute("aria-describedby") !== null, true);
    assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), "Cancel");
    await page.keyboard.press("Shift+Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), "Run review");
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), "Cancel");
    await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), "Deep Story Review");
    assert.deepEqual(calls, ["validate"], "declining deep review sends no provider request");
    await page.getByRole("button", { name: "Deep Story Review" }).click();
    confirmation = page.getByRole("alertdialog");
    await confirmation.getByRole("button", { name: "Cancel" }).click();
    assert.deepEqual(calls, ["validate"], "canceling the app dialog sends no provider request");
    await page.getByRole("button", { name: "Deep Story Review" }).click();
    confirmation = page.getByRole("alertdialog");
    await confirmation.getByRole("button", { name: "Run review" }).click();
    await page.getByText(/Reviewing narrative quality/).waitFor();
    assert.equal(await page.getByRole("button", { name: "Quick Check" }).isEnabled(), true);
    await page.getByRole("button", { name: "Quick Check" }).click();
    await page.getByText(/These quick-check findings remain visible/).waitFor();
    await page.getByText("Your creative story review is complete").waitFor();
    assert.match(await page.locator('.quality-overview-counts').innerText(), /2\/2\s+reviews completed/);
    const beforeReviewReload = calls.length;
    await page.reload();
    await page.getByText("Your creative story review is complete").waitFor();
    assert.match(await page.locator('.quality-overview-counts').innerText(), /2\/2\s+reviews completed/);
    assert.equal(calls.length, beforeReviewReload, "reload uses saved review without another request");
    assert.equal(await page.getByText("Rubric score 85/100").count(), 0);
    assert.deepEqual(calls.slice(1), ["reserve", "run"]);
    assert.equal(nativeDialogs, 0, "paid review confirmation never opens a browser-native dialog");
    console.log(`Local structural findings appeared in ${localMs}ms while the mocked save took 1500ms.`);
    assert.equal(await page.getByRole("checkbox").count(), 1);
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "Preview improvement scope" }).click();
    await page.getByText(/Scenes that may change: Scene 2: The beacon/).waitFor();
    refineFailure = "missing";
    await page.getByRole("button", { name: "Confirm paid improvement request" }).click();
    await page.getByRole("alert").getByText(/did not confirm a saved revision proposal/).waitFor();
    assert.equal(await page.getByRole("checkbox").isChecked(), true);
    refineFailure = "error";
    await page.getByRole("button", { name: "Confirm paid improvement request" }).click();
    await page.getByRole("alert").getByText("The proposal could not be saved.").waitFor();
    assert.equal(await page.getByRole("checkbox").isChecked(), true);
    refineFailure = "invalid";
    await page.getByRole("button", { name: "Confirm paid improvement request" }).click();
    await page.getByRole("alert").getByText(/invalid targeted revision/).waitFor();
    refineFailure = "";
    await page.getByRole("button", { name: "Confirm paid improvement request" }).click();
    await page.getByText("Review your proposed revision").waitFor();
    await page.getByRole("button", { name: "Switch tab" }).click();
    await page.getByRole("button", { name: "Switch tab" }).click();
    await page.getByText("Review your proposed revision").waitFor();
    await page.reload();
    await page.getByText("Review your proposed revision").waitFor();
    assert.equal(current.scenes[1].visualAction, state.scenes[1].visualAction, "preview does not change the saved story");
    await page.getByText("After: Rowan remembers the promise to protect the coast and opens the lighthouse.", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Reject Revision" }).click();
    await page.getByText("Proposal rejected. Your story was not changed.").waitFor();
    assert.equal(current.scenes[1].visualAction, state.scenes[1].visualAction);
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "Preview improvement scope" }).click();
    await page.getByRole("button", { name: "Confirm paid improvement request" }).click();
    await page.getByText("Review your proposed revision").waitFor();
    await page.getByRole("button", { name: "Accept Revision" }).click();
    await page.getByText("Previous reviews (2)").waitFor();
    await page.getByRole("button", { name: /Review revision/ }).click();
    await page.getByText("See full story context").click();
    await page.getByText("Original story", { exact: true }).waitFor();
    await page.getByText("Revised story", { exact: true }).waitFor();
    assert.deepEqual(calls.slice(-2), ["refine", "accept-revision"]);
    assert.equal(current.scenes[0].visualAction, state.scenes[0].visualAction);
    const callsBeforeReload = calls.length;
    await page.reload();
    assert.equal(calls.length, callsBeforeReload, "reloading the review panel does not trigger a provider request");
    await page.evaluate(() => { const timeout = AbortSignal.timeout.bind(AbortSignal); AbortSignal.timeout = ms => timeout(ms === 120000 ? 100 : ms); });
    await page.getByRole("button", { name: "Deep Story Review" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Run review" }).click();
    await page.getByRole("alert").getByText(/timed out and may still be processing/).waitFor();
    assert.equal(await page.getByRole("button", { name: "Deep Story Review" }).isEnabled(), true);
    assert.deepEqual(calls.slice(callsBeforeReload), ["reserve", "run"], "timeout must not automatically retry");
    // Let the intentionally timed-out mock request finish before resetting its fixture.
    await page.waitForTimeout(900);
    forceRateLimit = true; current = structuredClone(state);
    const limited = await browser.newPage(); let limitedNativeDialogs = 0; limited.on("dialog", dialog => { limitedNativeDialogs++; void dialog.dismiss(); }); await limited.goto(`http://127.0.0.1:${address.port}`);
    await limited.getByRole("button", { name: "Deep Story Review" }).click();
    await limited.getByRole("alertdialog").getByRole("button", { name: "Run review" }).click();
    await limited.getByText("Groq is rate-limited.").first().waitFor();
    assert(await limited.getByText("Quick Check findings").isVisible());
    assert.equal(await limited.getByText("Story review findings").count(),0);
    assert.equal(limitedNativeDialogs, 0);
    await limited.close();
    forceRateLimit = false; forceNoFindings = true; current = structuredClone(state);
    const noFindings = await browser.newPage({ viewport: { width: 390, height: 844 } }); let noFindingsNativeDialogs = 0; noFindings.on("dialog", dialog => { noFindingsNativeDialogs++; void dialog.dismiss(); });
    await noFindings.goto(`http://127.0.0.1:${address.port}`);
    await noFindings.getByRole("button", { name: "Deep Story Review" }).click();
    await noFindings.getByRole("alertdialog").getByRole("button", { name: "Run review" }).click();
    await noFindings.getByText("Your creative story review is complete").waitFor();
    assert.equal(await noFindings.getByRole("checkbox").count(), 0);
    assert(await noFindings.getByText("Story review findings").isVisible());
    assert.equal(noFindingsNativeDialogs, 0);
    await noFindings.close();
    current = structuredClone(state);
    const errors = await browser.newPage();
    let failureStatus = 401, attempted = 0;
    await errors.route('**/api/studio/workspace-1/story-quality', async route => {
      if (failureStatus) { attempted++; return route.fulfill({status:failureStatus,contentType:'application/json',body:JSON.stringify({error: failureStatus === 401 ? 'Unauthorized' : 'Database unavailable'})}); }
      return route.continue();
    });
    await errors.goto(`http://127.0.0.1:${address.port}`);
    await errors.getByRole('button',{name:'Quick Check'}).click();
    await errors.getByRole('alert').getByText(/sign in again.*Local checks have not been saved/i).waitFor();
    assert(await errors.getByText(/These quick-check findings remain visible/).isVisible());
    failureStatus = 503;
    await errors.getByRole('button',{name:'Quick Check'}).click();
    await errors.getByRole('alert').getByText(/assessment was not saved.*Database unavailable/i).waitFor();
    assert.equal(attempted,2, 'failed saves must not be automatically retried');
    failureStatus = 0;
    await errors.getByRole('button',{name:'Quick Check'}).click();
    await errors.getByText('Structural validation',{exact:true}).waitFor();
    assert.equal(await errors.getByRole('alert').count(),0, 'successful save clears the earlier error');
    await errors.close();
    console.log("PASS: isolated Playwright Story Quality Review validates, evaluates, previews, authorizes, and compares a stored revision; reload makes no provider request.");
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
