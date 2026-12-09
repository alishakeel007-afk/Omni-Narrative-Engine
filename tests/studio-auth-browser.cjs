const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const esbuild = require("esbuild");
const { chromium, expect } = require("@playwright/test");

(async () => {
  // Real AuthProvider, protected editor, field controls and recovery links;
  // replace only Supabase and Next routing. No accounts or provider calls.
  const mock = `
    const user={id:'owner',email:'owner@example.test',user_metadata:{full_name:'Owner'}};
    let listener; const initial=new URL(location.href).searchParams.get('initial');
    const claims=next=>next?{sub:next.id,email:next.email,user_metadata:next.user_metadata}:null;
    const state=window.__auth={user:initial==='missing'?null:user,getClaimsCalls:0,error:initial==='outage'?{status:503}:null,
      emit(event,next){state.user=next;listener?.(event,next?{user:next}:null)},
      originalUser:user,redirects:[],editorMounts:0};
    const client={auth:{async getClaims(){state.getClaimsCalls++;if(state.wait){await new Promise(resolve=>state.resolve=resolve);state.wait=false;return {data:{claims:claims(user)},error:null}}
      return {data:state.error?null:{claims:claims(state.user)},error:state.error}},
      async getUser(){throw new Error('Browser verification must not depend on a remote user lookup')},
      onAuthStateChange(callback){listener=callback;queueMicrotask(()=>callback('INITIAL_SESSION',{user}));return {data:{subscription:{unsubscribe(){listener=undefined}}}}}}};
    export function createClient(){return client}`;
  const bundle = await esbuild.build({
    stdin:{loader:"tsx",resolveDir:process.cwd(),contents:`
      import React,{useState,useEffect} from 'react';import{createRoot}from'./tests/confirmation-root';
      import{AuthProvider,useAuth}from'./context/AuthContext';import{ProtectedRoute}from'./components/protected-route';
      import{AssistedInput}from'./components/film/field-assist';
      function Controls(){const{currentUser,refreshUser}=useAuth();return <div><output data-testid="user">{currentUser?.id||'none'}</output><button onClick={()=>void refreshUser()}>Verify sign-in</button></div>}
      function Editor(){const[value,setValue]=useState('');const[saved,setSaved]=useState(false);
        useEffect(()=>{window.__auth.editorMounts++},[]);
        return <main style={{padding:16,maxWidth:650,margin:'auto'}}><h1>Your story</h1>
          <AssistedInput projectId="project" state={{title:'A story',premise:'An idea',characters:[],scenes:[]}} field="visualStyle" label="find the visual style" inputLabel="Visual style" value="" onDraftChange={setValue} onSave={async()=>{setSaved(true);return true}}/>
          <output data-testid="draft">{value}</output><p>{saved?'Draft saved':''}</p></main>}
      createRoot(document.getElementById('root')).render(<AuthProvider><Controls/><ProtectedRoute><Editor/></ProtectedRoute></AuthProvider>);`},
    plugins:[{name:"auth-fixture",setup(build){
      build.onResolve({filter:/^@\/lib\/supabase\/client$/},()=>({path:"client",namespace:"auth-fixture"}));
      build.onResolve({filter:/^next\/navigation$/},()=>({path:"navigation",namespace:"auth-fixture"}));
      build.onLoad({filter:/.*/,namespace:"auth-fixture"},args=>({contents:args.path==="client"?mock:`const router={replace:path=>window.__auth.redirects.push(path)};export function useRouter(){return router}export function usePathname(){return '/story/project'}`,loader:"js"}));
    }}],bundle:true,write:false,platform:"browser",format:"iife",jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'},
  });
  const compiled=await require("postcss")([require("tailwindcss")]).process(fs.readFileSync("app/globals.css","utf8"),{from:require("node:path").resolve("app/globals.css")});
  const css=compiled.css+fs.readFileSync("app/public.css","utf8")+'\n:root{--font-body:Arial}body{margin:0;font-family:Arial}';
  const server=http.createServer((req,res)=>{
    if(req.url==="/bundle.js"){res.setHeader("Content-Type","text/javascript");res.end(bundle.outputFiles[0].text);return}
    if(req.url==="/style.css"){res.setHeader("Content-Type","text/css");res.end(css);return}
    if(req.url==="/omni-mark.png"){res.setHeader("Content-Type","image/png");res.end(fs.readFileSync("public/omni-mark.png"));return}
    res.setHeader("Content-Type","text/html; charset=utf-8");res.end('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>');
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  let browser;
  try {
    browser=await chromium.launch({headless:true,channel:"chrome"});
    const page=await browser.newPage({viewport:{width:390,height:844}});
    const errors=[];page.on("pageerror",error=>errors.push(error.message));
    const url=`http://127.0.0.1:${server.address().port}`;
    await page.goto(url+'/story/project?part=style#visual');
    await expect(page.getByTestId("user")).toHaveText("owner");
    const input=page.getByRole("textbox",{name:"Visual style",exact:true});
    await input.fill("Natural light, warm colours, a grounded everyday feel.");
    const calls=await page.evaluate(()=>window.__auth.getClaimsCalls);
    await page.evaluate(()=>window.__auth.emit('TOKEN_REFRESHED',window.__auth.originalUser));
    assert.equal(await page.evaluate(()=>window.__auth.getClaimsCalls),calls,"Auth callbacks must not start nested verification");
    await page.evaluate(()=>{window.__auth.error={status:503}});
    await page.getByRole("button",{name:"Verify sign-in",exact:true}).click();
    await expect(page.getByRole("alert")).toContainText("couldn't check your sign-in");
    await expect(page.getByTestId("user")).toHaveText("owner");
    await expect(input).toHaveValue("Natural light, warm colours, a grounded everyday feel.");
    assert.deepEqual(await page.evaluate(()=>window.__auth.redirects),[]);
    await page.evaluate(()=>{window.__auth.error=null});
    await page.getByRole("button",{name:"Try again",exact:true}).click();
    await expect(page.getByRole("alert")).toHaveCount(0);

    // Presentation tab switching and brief connectivity interruptions must
    // preserve both the mounted editor and its unsaved field values.
    for (const status of [0, 429, 500, 503]) {
      const before = await page.evaluate(() => window.__auth.getClaimsCalls);
      await page.evaluate(status => {
        window.__auth.error = { status };
        window.dispatchEvent(new Event('focus'));
        window.dispatchEvent(new Event('online'));
      }, status);
      await expect.poll(() => page.evaluate(() => window.__auth.getClaimsCalls)).toBeGreaterThan(before);
      await expect(page.getByTestId("user")).toHaveText("owner");
      await expect(input).toHaveValue("Natural light, warm colours, a grounded everyday feel.");
      assert.deepEqual(await page.evaluate(() => window.__auth.redirects), []);
      assert.equal(await page.evaluate(() => window.__auth.editorMounts), 1);
      await page.evaluate(() => {
        window.__auth.error = null;
        window.__auth.emit('TOKEN_REFRESHED', window.__auth.originalUser);
      });
      await expect(page.getByRole("alert")).toHaveCount(0);
    }

    await page.evaluate(()=>window.__auth.emit('SIGNED_OUT',null));
    await expect(page.getByRole("alert")).toContainText("Keep this page open");
    await expect(input).toHaveValue("Natural light, warm colours, a grounded everyday feel.");
    const recovery=page.getByRole("link",{name:/Sign in again/});
    await expect(recovery).toHaveAttribute("target","_blank");
    assert.equal(new URL(await recovery.getAttribute("href"),url).searchParams.get("next"),'/story/project?part=style#visual');
    assert.deepEqual(await page.evaluate(()=>window.__auth.redirects),[]);
    assert.equal(await page.evaluate(()=>window.__auth.editorMounts),1,"Expiry must keep the editor mounted");
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,"Recovery and fields fit mobile width");
    fs.mkdirSync('.run-screenshots',{recursive:true});
    await page.screenshot({path:'.run-screenshots/session-recovery-mobile.png',fullPage:true});
    await page.evaluate(()=>window.__auth.emit('SIGNED_IN',window.__auth.originalUser));
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(input).toHaveValue("Natural light, warm colours, a grounded everyday feel.");

    // A delayed verification must not overwrite a newer sign-out event.
    await page.evaluate(()=>{window.__auth.wait=true});
    await page.getByRole("button",{name:"Verify sign-in",exact:true}).click();
    await expect.poll(()=>page.evaluate(()=>!!window.__auth.resolve)).toBe(true);
    await page.evaluate(()=>{window.__auth.emit('SIGNED_OUT',null);window.__auth.resolve()});
    await expect(page.getByTestId("user")).toHaveText("none");
    await expect(page.getByRole("alert")).toContainText("Sign in to continue");
    await expect(input).toHaveValue("Natural light, warm colours, a grounded everyday feel.");
    await page.evaluate(()=>window.__auth.emit('SIGNED_IN',window.__auth.originalUser));
    await expect(page.getByTestId("user")).toHaveText("owner");
    await expect.poll(()=>page.evaluate(()=>window.__auth.editorMounts)).toBe(1);

    await page.evaluate(()=>window.__auth.emit('SIGNED_IN',{id:'different-owner',email:'other@example.test',user_metadata:{}}));
    await expect(page).toHaveURL(url+'/dashboard');
    await expect(page.getByTestId("draft")).toHaveText("");

    await page.goto(url+'/story/project?initial=outage');
    await expect(page.getByRole("alert")).toContainText("couldn't check your sign-in");
    await expect(page.getByRole("textbox",{name:"Visual style",exact:true})).toHaveCount(0);
    assert.deepEqual(await page.evaluate(()=>window.__auth.redirects),[]);
    await page.evaluate(()=>{window.__auth.error=null});
    await page.getByRole("button",{name:"Try again",exact:true}).click();
    await expect(page.getByRole("textbox",{name:"Visual style",exact:true})).toBeVisible();

    await page.goto(url+'/story/project?initial=missing&part=style#visual');
    await expect.poll(()=>page.evaluate(()=>window.__auth.redirects.length)).toBe(1);
    const redirect=await page.evaluate(()=>window.__auth.redirects[0]);
    assert.equal(new URL(redirect,url).searchParams.get('next'),'/story/project?initial=missing&part=style#visual');
    assert.deepEqual(errors,[]);
    console.log("PASS: Signed-claims browser checks, tab-focus/online outage recovery (0/429/500/503), token-refresh events, retained field drafts, no forced editor redirects, new-tab sign-in, stale-response protection and account-switch isolation.");
  } finally {
    if(browser)await browser.close();
    await new Promise(resolve=>server.close(resolve));
  }
})().catch(error=>{console.error(error);process.exitCode=1});
