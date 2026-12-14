const assert = require("node:assert/strict");
const { loadTs } = require("../scripts/test-studio.cjs");
const { databaseFailure, createDatabaseRecovery, isDatabaseUnavailable, DATABASE_UNAVAILABLE_MESSAGE } = loadTs("lib/studio/database-recovery.ts");

(async () => {
  const secret = "postgresql://private-user:private-password@private-host/database";
  const nested = code => ({ code: "P2010", meta: { driverAdapterError: { cause: { originalCode: code, originalMessage: secret } } } });
  assert.equal(databaseFailure(nested("ENOTFOUND")).kind, "dns");
  assert.equal(databaseFailure(nested("EAI_AGAIN")).code, "EAI_AGAIN");
  assert.equal(databaseFailure(new AggregateError([{ cause: { code: "ECONNRESET" } }], secret)).kind, "connection");
  assert.equal(databaseFailure(nested("42P01")).kind, "schema");
  assert.equal(databaseFailure(nested("42703")).kind, "schema");
  assert.equal(databaseFailure(nested("28P01")).kind, "authentication");
  assert.equal(databaseFailure(nested("CERT_HAS_EXPIRED")).kind, "tls");
  const pooler = { code: "P2010", meta: { driverAdapterError: { cause: { originalCode: "XX000", originalMessage: `Tenant or user not found: ${secret}` } } } };
  assert.equal(databaseFailure(pooler).kind, "configuration", "Pooler tenant errors must not be reported as DNS failures");
  assert.equal(databaseFailure(new Error("Connection terminated due to connection timeout")).kind, "timeout");
  assert.equal(databaseFailure(new Error("Connection terminated unexpectedly")).code, "CONNECTION_CLOSED");
  for (const message of ["Query read timeout", "Query inactivity timeout", "timeout expired"]) {
    assert.equal(databaseFailure(new Error(message)).kind, "timeout");
    assert.equal(isDatabaseUnavailable(new Error(message)), true);
  }
  assert.equal(isDatabaseUnavailable(new Error("Unknown application failure")), false);
  assert.equal(isDatabaseUnavailable(nested("42P01")), false);

  // Connectivity errors from the actual edit endpoint are service outages;
  // they must not masquerade as expired sessions or replay a mutation.
  const route = loadTs("app/api/studio/[id]/route.ts", {
    "@/lib/studio/auth": { requireStudioUser: async () => ({ id: "owner" }) },
    "@/lib/prisma": {},
    "@/lib/studio/store": { StudioError: class extends Error {}, loadStudio: async () => { throw nested("ETIMEDOUT"); } },
    console: { warn() {} },
  });
  const response = await route.POST({ json: async () => ({ action: "workflow", patch: { title: "Unsaved title" } }) }, { params: Promise.resolve({ id: "project" }) });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, DATABASE_UNAVAILABLE_MESSAGE);
  const cycle = { code: "P1001" }; cycle.cause = cycle;
  assert.equal(databaseFailure(cycle).kind, "connection");
  for (const error of [nested("ENOTFOUND"), pooler, new Error(secret), null, "unexpected"]) {
    assert.ok(!JSON.stringify(databaseFailure(error)).includes("private-"), "Diagnostics must never disclose the raw connection URL");
  }

  let time = 0, logs = [];
  const recovery = createDatabaseRecovery({ now: () => time, random: () => 0, log: message => logs.push(message) });
  const beforeFailure = recovery.version;
  for (let lane = 0; lane < 3; lane++) recovery.failed(nested("ENOTFOUND"));
  assert.equal(logs.length, 1, "Concurrent queue lanes share one outage message");
  assert.equal(recovery.remainingMs(), 5000, "Concurrent failures do not multiply the initial backoff");
  recovery.succeeded(beforeFailure);
  assert.equal(recovery.remainingMs(), 5000, "A late successful request cannot clear a newer failure");
  for (const expected of [10000, 20000, 40000, 60000, 60000]) {
    time += recovery.remainingMs();
    recovery.failed(nested("ENOTFOUND"));
    assert.equal(recovery.remainingMs(), expected);
  }
  assert.ok(logs.length < 6, "A sustained outage must not log on every poll");
  recovery.succeeded(recovery.version);
  assert.equal(recovery.remainingMs(), 0);
  assert.match(logs.at(-1), /connection recovered/);
  const recoveredCount = logs.length;
  recovery.succeeded(recovery.version);
  assert.equal(logs.length, recoveredCount, "Recovery is announced once");
  recovery.failed(nested("ENOTFOUND"));
  assert.equal(recovery.remainingMs(), 5000, "A later outage starts with the initial delay again");
  const configuration = createDatabaseRecovery({ now: () => 0, random: () => 0, log() {} });
  configuration.failed(pooler);
  assert.equal(configuration.remainingMs(), 60000, "Invalid configuration is not hammered every few seconds");

  // Exercise the real three-lane worker loop under a failed database, then a
  // restored connection. No jobs, transactions, or providers are executed.
  let clock = 0, finished = false, disconnects = 0;
  const timers = [], signals = new Map(), attempts = [], workerLogs = [];
  class Clock extends Date { static now() { return clock; } }
  const worker = loadTs("lib/studio/scene-worker.ts", {
    "@/lib/prisma": { prisma: {
      filmSceneSlot: { createMany: async () => ({ count: 0 }) },
      filmSceneJob: { findFirst: async () => {
        attempts.push(clock);
        if (attempts.length <= 3) throw nested("ENOTFOUND");
        signals.get("SIGTERM")();
        return null;
      } },
      $disconnect: async () => { disconnects++; },
    } },
    Date: Clock,
    clearTimeout: () => {},
    setTimeout: (run, delay) => { timers.push({ run, at: clock + delay }); return timers.length; },
    process: { env: process.env, cwd: () => process.cwd(), on: (name, handler) => signals.set(name, handler), off: name => signals.delete(name) },
    console: { log: message => workerLogs.push(message), error: message => workerLogs.push(message) },
  });
  const running = worker.startSceneWorker().then(() => { finished = true; });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  await flush();
  for (let step = 0; step < 100 && !finished; step++) {
    assert.ok(timers.length, "The worker must schedule a recovery wait");
    timers.sort((a, b) => a.at - b.at);
    const next = timers.shift(); clock = next.at; next.run();
    await flush();
  }
  assert.equal(finished, true, "The queue recovers and can stop normally");
  await running;
  assert.ok(attempts.length >= 3 && attempts.length <= 4);
  assert.ok(attempts.at(-1) >= 5000, "No lane queries the database during the shared cooldown");
  assert.equal(workerLogs.filter(message => message.includes("database unavailable")).length, 1);
  assert.equal(workerLogs.filter(message => message.includes("connection recovered")).length, 1);
  assert.equal(disconnects, 1);

  let idleHandler, poolOptions, idleTime = 0;
  const idleLogs = [];
  class IdleClock extends Date { static now() { return idleTime; } }
  loadTs("lib/prisma.ts", {
    "pg": { Pool: class { constructor(options) { poolOptions = options; } on(_event, handler) { idleHandler = handler; } } },
    "@prisma/client": { PrismaClient: class {} },
    "@prisma/adapter-pg": { PrismaPg: class {} },
    global: {}, Date: IdleClock,
    process: { env: { DATABASE_URL: secret, NODE_ENV: "test" }, cwd: () => process.cwd() },
    console: { error: message => idleLogs.push(message) },
  });
  assert.equal(poolOptions.ssl.rejectUnauthorized, true, "Recovery must retain TLS verification");
  for (let connection = 0; connection < 5; connection++) idleHandler(nested("ENOTFOUND"));
  assert.equal(idleLogs.length, 1);
  idleTime = 60000; idleHandler(nested("ENOTFOUND"));
  assert.equal(idleLogs.length, 2);
  assert.ok(!idleLogs.join(" ").includes("private-"));
  console.log("PASS: nested DNS/driver classification, pooler/auth/schema/TLS distinctions, credential-safe diagnostics, shared bounded backoff, coalesced three-lane failures, stale-success protection, recovery/reset, graceful stop and throttled idle-pool errors. No provider or database calls.");
})().catch(error => { console.error(error); process.exitCode = 1; });
