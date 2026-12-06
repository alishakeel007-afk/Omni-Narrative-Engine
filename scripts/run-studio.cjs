const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { studioChildEnv } = require("./studio-env.cjs");
const { acquireStudioInstance } = require("./studio-instance.cjs");

async function runStudio(args = process.argv.slice(2)) {
  const mode = args[0] || "dev";
  const webOnly = args.includes("--web-only");
  if (!["dev", "start"].includes(mode)) throw new Error("Use studio mode dev or start.");
  const childEnv = { ...studioChildEnv(process.env), NODE_ENV: mode === "dev" ? "development" : "production" };
  if (args.includes("--low-memory")) childEnv.STUDIO_LOW_MEMORY = "1";
  if (mode === "start") {
    const dist = childEnv.NEXT_DIST_DIR || ".next";
    const bundle = path.resolve(".studio-worker/worker.cjs");
    if (!fs.existsSync(path.resolve(dist, "BUILD_ID")) || (!webOnly && (!fs.existsSync(bundle) || !fs.readFileSync(bundle, "utf8").startsWith("// studio-worker-runtime: 2")))) {
      throw new Error("A complete web and worker build is required. Run npm run build when enough memory is available, then npm run start:local.");
    }
  }
  const release = await acquireStudioInstance("launcher");
  const children = new Set();
  let closing = false;
  const stop = (code = 0) => {
    if (closing) return;
    closing = true;
    process.exitCode = code;
    for (const child of children) {
      // Both children handle shutdown cooperatively, including on Windows.
      if (child.connected) child.send({ type: "studio:shutdown" }, () => {});
    }
  };
  const onInterrupt = () => stop();
  const onTerminate = () => stop();
  const launch = (argv) => {
    const child = spawn(process.execPath, argv, {
      stdio: ["inherit", "inherit", "inherit", "ipc"],
      windowsHide: true,
      env: childEnv,
    });
    children.add(child);
    child.once("error", error => { console.error(`Studio child could not start: ${error.message}`); stop(1); });
    child.once("close", (code, signal) => {
      children.delete(child);
      stop(code ?? (signal ? 1 : 0));
      if (!children.size) {
        process.off("SIGINT", onInterrupt);
        process.off("SIGTERM", onTerminate);
        release().catch(error => { console.error(error.message); process.exitCode = 1; });
      }
    });
    return child;
  };
  process.on("SIGINT", onInterrupt);
  process.on("SIGTERM", onTerminate);
  launch([path.resolve("scripts/studio-web.cjs"), mode, ...args.slice(1).filter(arg => !["--low-memory", "--web-only"].includes(arg))]);
  if (!webOnly) launch([path.resolve("scripts/studio-worker.cjs")]);
}

if (require.main === module) runStudio().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { runStudio };
