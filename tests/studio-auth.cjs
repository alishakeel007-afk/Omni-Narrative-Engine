const assert = require("node:assert/strict");
const { loadTs } = require("../scripts/test-studio.cjs");

class StudioError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }
const defer = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const required = () => Response.json({error:"Please sign in again to continue."}, {status:401});

(async () => {
  const { authFailureKind, AUTH_UNAVAILABLE_MESSAGE } = loadTs("lib/auth/session-errors.ts");
  for (const error of [null, {name:"AuthSessionMissingError"}, {code:"refresh_token_not_found",status:400}, {code:"bad_jwt"}, {status:401}]) assert.equal(authFailureKind(error), "expired");
  for (const error of [new TypeError("fetch failed"), {name:"AuthRetryableFetchError",status:0}, {status:503}, {status:429}, {status:401,message:"Invalid API key"}, new Error("Unknown failure")]) assert.equal(authFailureKind(error), "unavailable");

  let result = {data:{claims:{sub:"owner"}},error:null};
  const warnings = [];
  const auth = loadTs("lib/studio/auth.ts", {
    "@/lib/supabase/server": {createClient:async () => ({auth:{getClaims:async () => { if (result instanceof Error) throw result; return result; },getUser:async () => {throw new Error("Studio must not make a remote user lookup");}}})},
    "@/lib/studio/store": {StudioError},
    console: {warn:(...args) => warnings.push(args)},
  });
  assert.equal((await auth.requireStudioUser()).id,"owner");
  result = {data:null,error:{name:"AuthSessionMissingError"}};
  await assert.rejects(auth.requireStudioUser(), error => error.status === 401);
  result = {data:null,error:{status:503,code:"unexpected_failure",message:"private token abc https://auth.example"}};
  await assert.rejects(auth.requireStudioUser(), error => error.status === 503 && error.message === AUTH_UNAVAILABLE_MESSAGE);
  result = new TypeError("fetch failed private credential");
  await assert.rejects(auth.requireStudioUser(), error => error.status === 503);
  for (const invalid of [
    {data:null,error:null},
    {data:{claims:{}},error:null},
    {data:{claims:{sub:"owner"}},error:{name:"AuthInvalidJwtError"}},
    {data:null,error:{name:"AuthInvalidJwtError"}},
  ]) {
    result = invalid;
    await assert.rejects(auth.requireStudioUser(), error => error.status === 401, "Missing/invalid claims must never authorize work");
  }
  assert.doesNotMatch(JSON.stringify(warnings),/private|credential|https:/);

  // Real Supabase verification: a warm ES256 key cache must authorize valid
  // tokens during an Auth outage, but reject forged and expired tokens. The
  // untrusted user object in the cookie must never determine ownership.
  const crypto = require("node:crypto");
  const { createServerClient } = require("@supabase/ssr");
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const key = { ...publicKey.export({ format: "jwk" }), kid: "studio-test-key", alg: "ES256", use: "sig" };
  const sign = (claims, signer = privateKey) => {
    const body = [
      { alg: "ES256", kid: key.kid, typ: "JWT" },
      { sub: "verified-owner", exp: Math.floor(Date.now() / 1000) + 3600, ...claims },
    ].map(value => Buffer.from(JSON.stringify(value)).toString("base64url")).join(".");
    return body + "." + crypto.sign("sha256", Buffer.from(body), { key: signer, dsaEncoding: "ieee-p1363" }).toString("base64url");
  };
  let token = sign({}), online = true, keyRequests = 0;
  const verified = loadTs("lib/studio/auth.ts", {
    "@/lib/studio/store": { StudioError },
    "@/lib/supabase/server": { createClient: async () => createServerClient("https://studio-auth-fixture.supabase.co", "fixture-key", {
      global: { fetch: async url => {
        keyRequests++;
        assert.ok(online, "Cached signing keys must avoid Auth network calls");
        assert.ok(String(url).endsWith("/.well-known/jwks.json"), "No remote user lookup is allowed");
        return Response.json({ keys: [key] });
      } },
      cookies: {
        getAll: () => [{ name: "sb-studio-auth-fixture-auth-token", value: "base64-" + Buffer.from(JSON.stringify({
          access_token: token, refresh_token: "fixture-refresh", expires_at: Math.floor(Date.now()/1000)+3600,
          expires_in: 3600, token_type: "bearer", user: { id: "untrusted-cookie-owner" },
        })).toString("base64url") }],
        setAll: () => {},
      },
    }) },
  });
  assert.equal((await verified.requireStudioUser()).id, "verified-owner");
  online = false;
  assert.equal((await verified.requireStudioUser()).id, "verified-owner");
  assert.equal(keyRequests, 1, "Supabase must share the public key cache across server clients");
  token = sign({}, crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey);
  await assert.rejects(verified.requireStudioUser(), error => error.status === 401);
  token = sign({ exp: Math.floor(Date.now() / 1000) - 60 });
  await assert.rejects(verified.requireStudioUser(), error => error.status === 401);

  // Exercise real SDK refresh/cookie behavior across two presentation hours.
  // Advance the clock inside outage responses to exhaust the SDK's retry
  // budget immediately, rather than sleeping through exponential backoff.
  const realNow = Date.now;
  let clock = realNow(), mode = "online", rotations = 0;
  const events = [], sessionCookies = new Map();
  const expiry = () => Math.floor(clock / 1000) + 3600;
  const session = expiresAt => ({
    access_token: sign({ exp: expiresAt }), refresh_token: `fixture-refresh-${rotations}`,
    expires_at: expiresAt, expires_in: 3600, token_type: "bearer",
    user: { id: "verified-owner", email: "owner@example.test", user_metadata: {} },
  });
  try {
    Date.now = () => clock;
    sessionCookies.set("studio-lifecycle", "base64-" + Buffer.from(JSON.stringify(session(Math.floor(clock / 1000) + 120))).toString("base64url"));
    const sdk = createServerClient("https://studio-auth-fixture.supabase.co", "fixture-key", {
      cookieOptions: { name: "studio-lifecycle" },
      global: { fetch: async url => {
        if (String(url).endsWith("/.well-known/jwks.json")) return Response.json({ keys: [key] });
        assert.ok(String(url).includes("/token?grant_type=refresh_token"), "Refresh must not depend on /user");
        if (mode === "outage") {
          clock += 31_000;
          return Response.json({ message: "Temporary fixture outage" }, { status: 503 });
        }
        if (mode === "revoked") return Response.json({ code: "refresh_token_not_found", message: "Fixture session ended" }, {
          status: 400, headers: { "X-Supabase-Api-Version": "2024-01-01" },
        });
        rotations++;
        return Response.json(session(expiry()));
      } },
      cookies: {
        getAll: () => [...sessionCookies].map(([name, value]) => ({ name, value })),
        setAll: values => values.forEach(({ name, value, options }) => {
          if (options.maxAge === 0 || !value) sessionCookies.delete(name);
          else sessionCookies.set(name, value);
        }),
      },
    });
    const { data: { subscription } } = sdk.auth.onAuthStateChange(event => { events.push(event); });
    const lifecycle = loadTs("lib/studio/auth.ts", {
      "@/lib/supabase/server": { createClient: async () => sdk },
      "@/lib/studio/store": { StudioError }, console: { warn() {} },
    });
    assert.equal((await lifecycle.requireStudioUser()).id, "verified-owner");
    mode = "outage";
    clock += 40_000;
    assert.equal((await lifecycle.requireStudioUser()).id, "verified-owner", "A failed proactive refresh must preserve a still-valid access token");
    clock += 61_000;
    await assert.rejects(lifecycle.requireStudioUser(), error => error.status === 503, "Outage at expiry must be temporary unavailability, not a logout");
    assert.ok(sessionCookies.size, "Refresh credentials must survive an outage");
    assert.ok(!events.includes("SIGNED_OUT"));
    clock += 61_000;
    mode = "online";
    assert.equal((await lifecycle.requireStudioUser()).id, "verified-owner", "Restored Auth refreshes the existing session without another login");
    assert.equal(rotations, 1);
    for (let hour = 0; hour < 2; hour++) {
      clock += 3_601_000;
      assert.equal((await lifecycle.requireStudioUser()).id, "verified-owner");
    }
    assert.equal(rotations, 3, "Sessions must refresh across multiple access-token lifetimes");
    assert.ok(!events.includes("SIGNED_OUT"), "Successful refresh and transient outages must never emit a logout");
    assert.ok(events.includes("TOKEN_REFRESHED"));
    // Truly revoked credentials must still be rejected, never kept alive by UI.
    mode = "revoked";
    clock += 3_601_000;
    await assert.rejects(lifecycle.requireStudioUser(), error => error.status === 401);
    assert.ok(events.includes("SIGNED_OUT"));
    assert.equal(sessionCookies.size, 0);
    subscription.unsubscribe();
  } finally {
    Date.now = realNow;
  }

  // Exercise the real route: auth rejection must happen before any project work.
  let creates = 0;
  const route = loadTs("app/api/studio/route.ts", {
    "@/lib/supabase/server": {createClient:async () => ({auth:{getClaims:async () => result}})},
    "@/lib/studio/store": {StudioError,createStudio:async () => {creates++; return {}; }},
    "@/lib/prisma": {prisma:{}},
    console: {warn:() => {}},
  });
  result = {data:null,error:{status:503}};
  assert.equal((await route.POST()).status,503);
  result = {data:null,error:{name:"AuthSessionMissingError"}};
  assert.equal((await route.POST()).status,401);
  assert.equal(creates,0);

  function client(fetch, refresh) {
    return loadTs("lib/auth/studio-fetch.ts", {
      fetch,
      "@/lib/supabase/client": {createClient:() => ({auth:{refreshSession:refresh}})},
    }).studioFetch;
  }
  let calls = [], refreshes = 0;
  let run = client(async (url,init) => {calls.push({url,init}); return calls.length === 1 ? required() : Response.json({ok:true});}, async () => {refreshes++; return {data:{session:{}}};});
  const request = {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"assist",field:"visualStyle"})};
  assert.equal((await run("/api/studio/project",request)).status,200);
  assert.equal(refreshes,1); assert.equal(calls.length,2);
  assert.equal(calls[1].init.body,request.body); assert.equal(calls[1].init.credentials,"same-origin");

  // No automatic replay after ambiguous failures, including paid generation.
  for (const status of [400,403,409,429,500,502,503,504]) {
    calls=[];refreshes=0;
    run=client(async () => {calls.push(1);return new Response(null,{status});},async () => {refreshes++;});
    assert.equal((await run("/api/studio/project/jobs",request)).status,status);
    assert.equal(calls.length,1);assert.equal(refreshes,0);
  }
  run=client(async () => {throw new TypeError("Failed to fetch");},async () => {throw new Error("Must not refresh after an ambiguous network failure");});
  await assert.rejects(run("/api/studio/project/jobs",request),/Failed to fetch/);

  calls=[];refreshes=0;
  run=client(async () => {calls.push(1);return required();},async () => {refreshes++;return {data:{session:{}},error:null};});
  assert.equal((await run("/api/studio/project",request)).status,401);
  assert.equal(calls.length,2); assert.equal(refreshes,1,"Only one recovery attempt per request");

  run=client(async () => required(),async () => ({data:{session:null},error:{status:503}}));
  const unavailable=await run("/api/studio/project",request);
  assert.equal(unavailable.status,503);assert.equal((await unavailable.json()).error,AUTH_UNAVAILABLE_MESSAGE);
  run=client(async () => required(),async () => ({data:{session:null},error:{code:"refresh_token_not_found"}}));
  assert.equal((await run("/api/studio/project",request)).status,401);

  const gate=defer();refreshes=0;let attempts=0;
  run=client(async () => ++attempts <= 2 ? required() : Response.json({ok:true}),async () => {refreshes++;await gate.promise;return {data:{session:{}}};});
  const first=run("/api/studio/project",request),second=run("/api/studio/project/jobs");
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(refreshes,1,"Concurrent failures share the same token refresh");
  gate.resolve();
  assert.deepEqual((await Promise.all([first,second])).map(response=>response.status),[200,200]);

  // A late response from before the refresh must not rotate the token again.
  const late=defer();refreshes=0;attempts=0;
  run=client(async () => {const at=++attempts;return at===1 ? late.promise : at===2 ? required() : Response.json({ok:true});},async () => {refreshes++;return {data:{session:{}}};});
  const slow=run("/api/studio/project");
  assert.equal((await run("/api/studio/project/jobs")).status,200);
  late.resolve(required());
  assert.equal((await slow).status,200);assert.equal(refreshes,1);

  const aborted=new AbortController();aborted.abort();refreshes=0;
  run=client(async()=>required(),async()=>{refreshes++;});
  assert.equal((await run("/api/studio/project",{signal:aborted.signal})).status,401);
  assert.equal(refreshes,0);
  await assert.rejects(run("https://other.example/api/studio"),/local studio API path/);
  assert.equal((await run("/api/studio/guest")).status,401);assert.equal(refreshes,0,"Guest rejection must not refresh private sessions");

  // A temporary service error must not redirect a protected page to sign-in.
  const middleware=loadTs("lib/supabase/middleware.ts",{
    "@supabase/ssr":{createServerClient:()=>({auth:{getClaims:async()=>result}})},
    "next/server":{NextResponse:{next:()=>({kind:"next"}),redirect:()=>({kind:"redirect"})}},
  });
  const nextUrl=new URL("https://local.example/story/project?part=style");nextUrl.clone=()=>new URL(nextUrl);
  result={data:null,error:{status:503}};
  assert.equal((await middleware.updateSession({nextUrl,cookies:{getAll:()=>[]}})).kind,"next");
  console.log("PASS: Real ES256 verification, two-hour SDK refresh/cookie lifecycle, proactive-refresh outages, expired-token outage recovery without login, revoked-session rejection, private diagnostics, API auth gates, shared refresh, bounded retries and no ambiguous paid retries.");
})().catch(error=>{console.error(error);process.exitCode=1;});
