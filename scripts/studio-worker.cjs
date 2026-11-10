const fs = require("node:fs");
const path = require("node:path");
require("dotenv").config({ path: ".env.local", quiet: true });
const output = path.resolve(".studio-worker/worker.cjs");
(async () => {
  if (process.argv.includes("--check")) {
    const checkOutput = path.resolve(".studio-worker/check.cjs");
    await require("esbuild").build({
      entryPoints: [path.resolve("scripts/check-database.ts")], bundle: true,
      platform: "node", target: "node22", format: "cjs", packages: "external", outfile: checkOutput,
    });
    require(checkOutput);
    return;
  }
  if (
    process.env.NODE_ENV !== "production" ||
    process.argv.includes("--build") ||
    !fs.existsSync(output)
  ) {
    await require("esbuild").build({
      stdin: {
        contents: `import {startSceneWorker} from './lib/studio/scene-worker'; startSceneWorker().catch(()=>{console.error('Scene worker stopped. Check database connectivity and configuration.');process.exitCode=1;});`,
        resolveDir: process.cwd(),
        loader: "ts",
      },
      bundle: true,
      platform: "node",
      target: "node22",
      format: "cjs",
      packages: "external",
      outfile: output,
    });
  }
  if (!process.argv.includes("--build")) require(output);
})().catch(() => {
  console.error(
    "Scene worker could not start. Run the worker build and database setup first.",
  );
  process.exitCode = 1;
});
