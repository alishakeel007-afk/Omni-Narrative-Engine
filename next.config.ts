import type { NextConfig } from "next";
import path from "node:path";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";

const nextConfig: NextConfig = {
  outputFileTracingRoot: path.resolve(process.cwd()),
  outputFileTracingIncludes: {
    "/*": ["./certs/prod-ca-2021.crt"],
    "/api/studio/*": ["./assets/trained-characters/*.jpg"],
  },
};

export default (phase: string): NextConfig => ({
  ...nextConfig,
  ...(process.env.STUDIO_TSCONFIG_PATH ? { typescript: { tsconfigPath: process.env.STUDIO_TSCONFIG_PATH } } : {}),
  ...(process.env.STUDIO_LOW_MEMORY === "1" ? {
    experimental: { cpus: 1, webpackMemoryOptimizations: true, webpackBuildWorker: true },
    ...(phase === PHASE_DEVELOPMENT_SERVER ? { webpack: (config) => { config.cache = false; return config; } } : {}),
  } : {}),
  distDir: process.env.NEXT_DIST_DIR || (phase === PHASE_DEVELOPMENT_SERVER ? ".next-dev" : ".next"),
});
