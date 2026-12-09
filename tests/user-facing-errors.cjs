const assert = require("node:assert/strict");
const { loadTs } = require("../scripts/test-studio.cjs");
const { userFacingError, authErrorMessage } = loadTs("lib/user-facing-error.ts");

const fallback = "Your changes could not be saved. Please try again.";
for (const error of [undefined, null, {}, new Error(""), "<!DOCTYPE html><html>Server error</html>", 'Unexpected token < in JSON', 'Invalid input: expected string, received undefined', 'TypeError: Cannot read properties of undefined', 'Internal Server Error', 'private failure https://service.example/token', 'x'.repeat(601)]) {
  assert.equal(userFacingError(error, fallback), fallback);
}
for (const error of [new Error("Failed to fetch"), { message: "NetworkError when attempting to fetch resource" }, "fetch failed"]) {
  assert.match(userFacingError(error), /Check your internet connection/);
}
assert.match(userFacingError("Unauthorized"), /Sign in again/);
assert.match(userFacingError("Forbidden"), /don't have access/);
assert.match(userFacingError("PrismaClientInitializationError: connection failed"), /saved projects/);
assert.doesNotMatch(userFacingError("Configure STUDIO_LTX_URL and STUDIO_LTX_TOKEN for video generation."), /STUDIO_|token/i);
assert.match(userFacingError("Cloudflare denied image generation. Check that the API token has Workers AI permission for this account."), /temporarily unavailable/);
for (const message of ["Choose an image smaller than 10 MB.", "Add a character before generating a portrait.", "Check this submission with the provider before requesting another paid render."]) {
  assert.equal(userFacingError(new Error(message)), message);
}
assert.match(userFacingError("The video worker did not confirm the submission within 120 seconds. Retry this scene to recover the same request."), /resume the same request/);
assert.match(authErrorMessage({ code: "invalid_credentials" }, fallback), /email or password doesn't match/);
assert.match(authErrorMessage(new Error("Invalid login credentials"), fallback), /reset your password/);
assert.match(authErrorMessage({ code: "email_not_confirmed" }, fallback), /verify your email/);
assert.match(authErrorMessage({ code: "user_already_exists" }, fallback), /already uses this email/);
assert.match(authErrorMessage({ code: "same_password" }, fallback), /haven't used before/);
assert.match(authErrorMessage({ code: "otp_expired" }, fallback), /Request a new link/);
assert.match(authErrorMessage({ status: 429 }, fallback), /Wait a minute/);
assert.match(authErrorMessage({ code: "session_not_found" }, fallback), /session has ended/);
assert.equal(authErrorMessage(new Error("Unexpected internal auth service detail"), fallback), fallback);
assert.equal(authErrorMessage({message:123}, fallback), fallback);
console.log("User-facing error translation checks passed.");

if (process.argv.includes("--browser")) browserChecks().catch(error => { console.error(error); process.exitCode = 1; });

async function browserChecks() {
  const fs = require("node:fs");
  const http = require("node:http");
  const esbuild = require("esbuild");
  const { chromium, expect } = require("@playwright/test");
  const bundle = await esbuild.build({ stdin: { loader: "tsx", resolveDir: process.cwd(), contents: `
    import React, {useState} from 'react'; import {createRoot} from 'react-dom/client';
    import {ErrorNotice} from './components/ui/error-notice';
    import {ActionErrorToast} from './components/ui/action-error-toast';
    import {DecisionFlow} from './components/film/decision-flow';
    function Fixture() { const [error,setError]=useState('Configure STUDIO_LTX_URL and STUDIO_LTX_TOKEN for video generation.');
      const [saved,setSaved]=useState(false);
      return <main style={{maxWidth:640,margin:'auto',padding:16}}><h1>Error feedback</h1>
        {!saved ? <ErrorNotice title="Your answer wasn't saved" message="Your answer is still here. Try saving it again."><button className="guest-pill" onClick={()=>setSaved(true)}>Retry saving</button></ErrorNotice> : <p role="status">Answer saved</p>}
        <ErrorNotice message={'Choose a smaller image. '+ 'A'.repeat(400)} />
        <ActionErrorToast message={error} onDismiss={()=>setError('')} />
        <DecisionFlow storageKey="error-navigation" pages={[{id:'first',title:'First answer',content:'First'},{id:'second',title:'Second answer',content:'Second',skipTo:'first'}]} onBeforeNext={async()=>{throw new Error('Private network detail')}} />
      </main>;
    } createRoot(document.getElementById('root')).render(<Fixture/>);` }, bundle: true, write: false, platform: "browser", format: "iife", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' } });
  const css = fs.readFileSync("app/public.css", "utf8") + '\n:root{--ink:#000;--bg:#fff;--accent:#c1f17b;--line:rgba(0,0,0,.12)}*{box-sizing:border-box}body{margin:0;font-family:Arial}';
  const server = http.createServer((req,res) => {
    if (req.url === "/bundle.js") { res.setHeader("Content-Type", "text/javascript"); res.end(bundle.outputFiles[0].text); return; }
    if (req.url === "/style.css") { res.setHeader("Content-Type", "text/css"); res.end(css); return; }
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end('<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/style.css"></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>');
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  let browser;
  try {
    browser = await chromium.launch({ headless: true, channel: "chrome" });
    const page = await browser.newPage();
    await page.addInitScript(() => localStorage.setItem("error-navigation", "second"));
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    for (const viewport of [{width:1280,height:800}, {width:390,height:844}, {width:320,height:568}]) {
      await page.setViewportSize(viewport);
      await page.goto(`http://127.0.0.1:${server.address().port}`);
      await expect(page.getByRole("alert")).toHaveCount(3);
      await expect(page.locator(".action-error-toast")).toContainText("temporarily unavailable");
      await expect(page.locator("body")).not.toContainText("STUDIO_LTX_TOKEN");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "No horizontal overflow");
      const box = await page.locator(".action-error-toast").boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= viewport.width);
      if (viewport.width === 390) {
        fs.mkdirSync(".run-screenshots", {recursive:true});
        await page.screenshot({path:".run-screenshots/error-feedback-mobile.png", fullPage:true});
      }
      await page.locator(".action-error-toast").getByRole("button", {name:"Dismiss error"}).focus();
      await page.keyboard.press("Enter");
      await expect(page.locator(".action-error-toast")).toHaveCount(0);
      await page.getByRole("button", {name:"Retry saving"}).click();
      await expect(page.getByRole("status")).toHaveText("Answer saved");
      for (const name of ["Back", "Skip these details"]) {
        await page.getByRole("button", {name, exact:true}).click();
        await expect(page.getByRole("alert").filter({hasText:"Your answer could not be saved"})).toBeVisible();
        await expect(page.getByRole("heading", {name:"Second answer"})).toBeVisible();
      }
      await page.locator(".decision-jump-trigger").click();
      await page.getByRole("option", {name:"1. First answer", exact:true}).click();
      await expect(page.getByRole("alert").filter({hasText:"Your answer could not be saved"})).toBeVisible();
      await expect(page.getByRole("heading", {name:"Second answer"})).toBeVisible();
      await expect(page.locator("body")).not.toContainText("Private network detail");
    }
    assert.deepEqual(errors, []);
    console.log("Error UI passed desktop, mobile, keyboard dismissal, retry, and overflow checks.");
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
}
