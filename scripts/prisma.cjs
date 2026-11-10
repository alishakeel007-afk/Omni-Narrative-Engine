// Match the web/scene worker's local environment without printing credentials.
require("dotenv").config({ path: ".env.local", quiet: true });
const path = require("node:path");
const { spawn } = require("node:child_process");
const child = spawn(process.execPath, [path.resolve(__dirname, "../node_modules/prisma/build/index.js"), ...process.argv.slice(2)], {
  stdio: "inherit", windowsHide: true,
});
child.on("error", () => { console.error("Prisma could not start. Install dependencies first."); process.exitCode = 1; });
child.on("exit", code => { process.exitCode = code ?? 1; });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
