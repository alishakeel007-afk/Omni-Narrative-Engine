const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const { acquireStudioInstance } = require("../scripts/studio-instance.cjs");
const { loadTs } = require("../scripts/test-studio.cjs");

const tick = () => new Promise(resolve => setImmediate(resolve));
function loadScript(file, mocks, fakeProcess) {
  const module = { exports: {} };
  const requireMock = name => Object.hasOwn(mocks, name) ? mocks[name] : require(name);
  vm.runInNewContext(fs.readFileSync(path.resolve(file), "utf8"), {
    require: requireMock, module, exports: module.exports, process: fakeProcess, console, AbortController,
  }, { filename: file });
  return module.exports;
}
function makeProcess(env = {}) {
  return Object.assign(new EventEmitter(), {
    env, argv: ["node", "worker"], execPath: process.execPath, cwd: () => process.cwd(),
    connected: true, disconnect() { this.connected = false; },
  });
}

(async () => {
  // Real Windows named-pipe exclusion; never starts application processes.
  const role = `test-${process.pid}`;
  const release = await acquireStudioInstance(role);
  try { await assert.rejects(() => acquireStudioInstance(role), /already owns/); }
  finally { await release(); }
  await (await acquireStudioInstance(role))();

  const children = [], p = makeProcess();
  let releases = 0;
  const launcher = loadScript("scripts/run-studio.cjs", {
    "./studio-env.cjs": { studioChildEnv: env => ({ ...env }) },
    "./studio-instance.cjs": { acquireStudioInstance: async () => async () => { releases++; } },
    "node:child_process": { spawn: (_exe, argv, options) => {
      const child = Object.assign(new EventEmitter(), {
        argv, options, exitCode: null, connected: Array.isArray(options.stdio), kills: [], messages: [],
        kill(signal) { this.kills.push(signal); },
        send(message, callback) { this.messages.push(message); callback(); },
      });
      children.push(child); return child;
    } },
    "node:fs": { existsSync: () => true, readFileSync: () => "// studio-worker-runtime: 2" },
  }, p);
  await launcher.runStudio(["start", "--port", "3099"]);
  assert.equal(children.length, 2);
  assert.deepEqual(Array.from(children[0].argv).slice(-3), ["start", "--port", "3099"]);
  assert(children.every(child => child.options.env.NODE_ENV === "production"));
  p.emit("SIGINT");
  assert.equal(children[0].kills.length, 0);
  assert.equal(children[0].messages[0].type, "studio:shutdown");
  assert.equal(children[1].kills.length, 0, "Worker must drain cooperatively on Windows");
  assert.equal(children[1].messages[0].type, "studio:shutdown");
  children[0].emit("close", 0, null);
  assert.equal(releases, 0, "Guard remains held while worker drains");
  children[1].emit("close", 0, null);
  await tick(); assert.equal(releases, 1);
  await launcher.runStudio(["dev", "--low-memory", "--web-only"]);
  assert.equal(children.length, 3, "Web-only mode must not start a worker");
  assert.equal(children[2].options.env.STUDIO_LOW_MEMORY, "1");
  assert.equal(children[2].options.env.NODE_ENV, "development");
  assert.deepEqual(Array.from(children[2].argv).slice(1), ["dev"]);
  children[2].emit("close", 0, null);
  await tick(); assert.equal(releases, 2);

  const missingBuild = loadScript("scripts/run-studio.cjs", {
    "./studio-env.cjs": { studioChildEnv: env => env },
    "./studio-instance.cjs": { acquireStudioInstance: () => { throw Error("Must fail before guard/spawn"); } },
    "node:fs": { existsSync: () => false },
  }, makeProcess());
  await assert.rejects(() => missingBuild.runStudio(["start"]), /complete web and worker build/);

  const webProcess = makeProcess();
  webProcess.listenerCount = EventEmitter.prototype.listenerCount;
  webProcess.nextTick = process.nextTick;
  let webShutdowns = 0;
  loadScript("scripts/studio-web.cjs", {
    [path.resolve("node_modules/next/dist/bin/next")]: {},
  }, webProcess);
  webProcess.emit("message", { type: "studio:shutdown" });
  webProcess.on("SIGTERM", () => { webShutdowns++; });
  await tick();
  webProcess.emit("disconnect");
  assert.equal(webShutdowns, 1, "Early web shutdown reaches Next's handler exactly once");

  // Worker compiler is released before execution; early shutdown is remembered.
  let compiled = 0, compilerStops = 0, ran = 0, drained = 0;
  const workerProcess = makeProcess({ NODE_ENV: "development" });
  loadScript("scripts/studio-worker.cjs", {
    "./studio-env.cjs": { studioChildEnv: env => env },
    "@next/env": { loadEnvConfig() {} },
    "./studio-instance.cjs": { acquireStudioInstance: async () => async () => { drained++; } },
    esbuild: { build: async () => { compiled++; workerProcess.emit("message", { type: "studio:shutdown" }); }, stop: () => { compilerStops++; } },
    [path.resolve(".studio-worker/worker.cjs")]: { run: async signal => { assert.equal(compilerStops, 1); assert(signal.aborted); ran++; } },
  }, workerProcess);
  await tick();
  assert.equal(compiled, 1); assert.equal(ran, 1); assert.equal(drained, 1); assert.equal(workerProcess.connected, false);

  const prod = makeProcess({ NODE_ENV: "production" });
  loadScript("scripts/studio-worker.cjs", {
    "./studio-env.cjs": { studioChildEnv: env => env }, "@next/env": { loadEnvConfig() {} },
    "./studio-instance.cjs": { acquireStudioInstance: async () => async () => {} },
    "node:fs": { existsSync: () => true, readFileSync: () => "// studio-worker-runtime: 2" },
    esbuild: { build: () => { throw Error("Production must not compile"); } },
    [path.resolve(".studio-worker/worker.cjs")]: { run: async () => { ran++; } },
  }, prod);
  await tick(); assert.equal(ran, 2); assert.equal(prod.connected, false);

  // Actual worker loops: three parallel render lanes (default) plus the director lane and finish in-flight work.
  const abort = new AbortController();
  let finish, polls = 0, disconnected = 0;
  const work = new Promise(resolve => { finish = resolve; });
  const worker = loadTs("lib/studio/scene-worker.ts", {
    "@/lib/prisma": { prisma: { $disconnect: async () => { disconnected++; } } },
    "./worker-polling": { singleFlight: operation => operation, createWorkerPoller: () => async () => { polls++; await work; } },
  });
  const running = worker.startSceneWorker(abort.signal);
  assert.equal(polls, 4);
  abort.abort(); await tick(); assert.equal(disconnected, 0);
  finish(); await running; assert.equal(polls, 4);
  assert.deepEqual(worker.renderSlotIds(undefined), [1, 2, 4]);
  assert.deepEqual(worker.renderSlotIds("5"), [1, 2, 4, 5, 6]);
  assert.deepEqual(worker.renderSlotIds("0"), [1, 2, 4]);
  assert.deepEqual(worker.renderSlotIds("1"), [1]); assert.equal(disconnected, 1);

  const config = loadTs("next.config.ts", { process: { env: { STUDIO_LOW_MEMORY: "1" }, cwd: () => process.cwd() } }).default;
  const lean = config(require("next/constants").PHASE_DEVELOPMENT_SERVER);
  assert.equal(lean.experimental.cpus, 1);
  assert.equal(lean.experimental.webpackBuildWorker, true);
  assert.equal(lean.webpack({ cache: {} }).cache, false);
  assert.equal(config("phase-production-build").webpack, undefined, "Production cache remains unchanged");
  const normal = loadTs("next.config.ts", { process: { env: {}, cwd: () => process.cwd() } }).default("phase-development-server");
  assert.equal(normal.webpack, undefined);
  assert.equal(normal.experimental, undefined);
  console.log("PASS: local guards, production dispatch, compiler release, cooperative worker draining and lean config.");
})().catch(error => { console.error(error); process.exitCode = 1; });
