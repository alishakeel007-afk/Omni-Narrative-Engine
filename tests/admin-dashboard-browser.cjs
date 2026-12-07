const assert = require("node:assert/strict");
const fs = require("node:fs");
const esbuild = require("esbuild");
const { chromium } = require("playwright");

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
  usage: { recordedCostUsd: .2, jobsWithCost: 1, jobsWithCredits: 0, recordedCredits: 0, inputTokens: 100, outputTokens: 20, totalTokens: 120, jobsWithTokens: 1, unreportedCostJobs: 2, balance: null, balanceReason: "Provider balance is unavailable." },
  requests: [{ id: "request-1", workspaceId: "workspace", workspaceTitle: "Demo film", kind: "video", target: "shot-video", provider: "modal-ltx", status: "complete", phase: "done", createdAt: "2026-12-07T11:00:00.000Z", updatedAt: "2026-12-07T11:02:00.000Z", latencyMs: 120000, attempts: 1, error: null, costUsd: .2, credits: null, inputTokens: 100, outputTokens: 20, totalTokens: 120, executionSeconds: 80 }],
  workspaces: [{ id: "workspace", ownerId: "owner", title: "Demo film", revision: 8, updatedAt: "2026-12-07T12:00:00.000Z", scenes: 3, plannedShots: 5, storyboards: 4, videos: 2, selectedVideos: 1, evaluations: 1, exports: 1 }],
};

(async () => {
  const bundle = await esbuild.build({ stdin: { resolveDir: process.cwd(), sourcefile: "admin-test.tsx", loader: "tsx", contents: `import React from 'react';import{createRoot}from'react-dom/client';import{AdminDashboardScreen}from'./screens/AdminDashboardScreen';createRoot(document.getElementById('root')!).render(<AdminDashboardScreen initial={${JSON.stringify(initial)}}/>);` }, bundle: true, write: false, format: "iife", platform: "browser", jsx: "automatic", alias: { "@": process.cwd() } });
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.route("http://localhost:31982/**", route => route.fulfill({ contentType: "text/html", body: `<style>${fs.readFileSync("app/admin/admin.css", "utf8")}</style><div id="root"></div>` }));
    await page.goto("http://localhost:31982");
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.getByRole("heading", { name: "Admin command center" }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "mobile admin layout must not overflow");
    await page.getByRole("button", { name: "Consistency evidence" }).click();
    await page.getByText("Face identity verdicts").waitFor();
    await page.getByText(/not model accuracy/i).waitFor();
    await page.getByRole("button", { name: "Cost & usage" }).click();
    await page.getByText("Unavailable from the current provider contracts").waitFor();
    await page.getByRole("button", { name: "Workspaces" }).click();
    await page.getByText("Demo film").waitFor();
    console.log("PASS: responsive admin overview, evidence, cost and workspace views render at 390px.");
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });

