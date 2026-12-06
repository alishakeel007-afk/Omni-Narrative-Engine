const assert = require("node:assert/strict");
const fs = require("node:fs");
const esbuild = require("esbuild");
const originalMode = process.env.NODE_ENV;
const originalKey = process.env.GROQ_API_KEY;
try {
  process.env.GROQ_API_KEY = "inherited-test-value";
  process.env.NODE_ENV = "development";
  const source = fs.readFileSync("lib/env.ts", "utf8");
  const code = esbuild.transformSync(source, { loader: "ts", format: "cjs" }).code;
  const module = { exports: {} };
  new Function("exports", "require", "module", code)(module.exports, name => name === "node:fs" ? { readFileSync: filename => filename.endsWith(".env.local") ? "GROQ_API_KEY=local-test-value\n" : "" } : require(name), module);
  const env = module.exports;
  assert.equal(env.getEnvValue(["GROQ_API_KEY", "GROQ_FALLBACK_API"]), "local-test-value");
  process.env.NODE_ENV = "production";
  assert.equal(env.getEnvValue(["GROQ_API_KEY"]), "inherited-test-value");
  console.log("PASS: local Groq key wins in development; production retains inherited precedence.");
} finally {
  if (originalMode === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = originalMode;
  if (originalKey === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = originalKey;
}
