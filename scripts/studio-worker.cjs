const fs = require("node:fs");
const path = require("node:path");
const { studioChildEnv } = require("./studio-env.cjs");
const { acquireStudioInstance } = require("./studio-instance.cjs");

// Remember shutdown even if it arrives while the development bundle is building.
const shutdown = new AbortController();
const onMessage = message => { if (message?.type === "studio:shutdown") shutdown.abort(); };
const onDisconnect = () => shutdown.abort();
process.on("message", onMessage);
process.on("disconnect", onDisconnect);
if (!Object.hasOwn(studioChildEnv(process.env), "SUPABASE_SERVICE_ROLE_KEY")) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
// Use the same environment-file precedence and expansion as the Next.js process.
require("@next/env").loadEnvConfig(process.cwd(), process.env.NODE_ENV !== "production");
const output = path.resolve(".studio-worker/worker.cjs");

(async () => {
  const buildOnly = process.argv.includes("--build");
  const checkOnly = process.argv.includes("--check");
  const release = !buildOnly && !checkOnly ? await acquireStudioInstance("worker") : undefined;
  try {
    if (process.env.NODE_ENV === "production" && !buildOnly && !checkOnly &&
        (!fs.existsSync(output) || !fs.readFileSync(output, "utf8").startsWith("// studio-worker-runtime: 2"))) {
      throw new Error("A current prebuilt scene worker is required. Run npm run build before starting the local production runtime.");
    }
    if (process.env.NODE_ENV !== "production" || buildOnly || checkOnly) {
      const esbuild = require("esbuild");
      try {
        await esbuild.build({
          stdin: {
            contents: `import {startSceneWorker,checkSceneWorker} from './lib/studio/scene-worker'; import {databaseErrorDetails} from './lib/studio/database-error'; export const run = (signal) => (process.argv.includes('--check') ? checkSceneWorker() : startSceneWorker(signal)).catch(error=>{console.error('Scene worker stopped.',databaseErrorDetails(error));process.exitCode=1;});`,
            resolveDir: process.cwd(),
            loader: "ts",
          },
          bundle: true,
          platform: "node",
          target: "node22",
          format: "cjs",
          packages: "external",
          outfile: output,
          banner: { js: "// studio-worker-runtime: 2" },
        });
      } finally { esbuild.stop(); }
    }
    if (!buildOnly) await require(output).run(shutdown.signal);
  } finally {
    if (release) await release();
    process.off("message", onMessage);
    process.off("disconnect", onDisconnect);
    if (process.connected) process.disconnect();
  }
})().catch(error => {
  console.error("Scene worker could not start:", error.message);
  process.exitCode = 1;
  if (process.connected) process.disconnect();
});
