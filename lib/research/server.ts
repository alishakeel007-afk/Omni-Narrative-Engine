import "server-only";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { parseBenchmark, publicResearchArtifactSchema, type PublicResearchArtifact } from "./artifacts";
import { identityModelConfiguration } from "@/lib/studio/identity-model-config";

type ArtifactStatus = { status: "available"; artifact: PublicResearchArtifact } | { status: "pending" | "incomplete" | "invalid" };
const root = process.cwd();
const FILES = {
  fixture: "tests/fixtures/story-quality-deterministic-benchmark.json",
  cases: "docs/research/story-quality-pilot/results/case-level-results.json",
  benchmark: "docs/research/story-quality-pilot/results/benchmark-metrics.json",
  mockPilot: "docs/research/story-quality-pilot/results/live-pilot-mock.json",
  human: "docs/research/story-quality-pilot/results/human-analysis.json",
  identity: "docs/research/public-artifacts/identity-model.json",
  story: "docs/research/public-artifacts/story-comparison.json",
  humanPublic: "docs/research/public-artifacts/human-review.json",
} as const;

/** Fixed allowlist only. Never return raw errors or accept a path from a request. */
async function readArtifact(key: keyof typeof FILES): Promise<{ state: "ok"; value: unknown } | { state: "missing" | "invalid" }> {
  try {
    const file = path.resolve(root, FILES[key]);
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 2 * 1024 * 1024) return { state: "invalid" };
    const [resolvedRoot, resolvedFile] = await Promise.all([realpath(root), realpath(file)]);
    if (!resolvedFile.startsWith(resolvedRoot + path.sep)) return { state: "invalid" };
    return { state: "ok", value: JSON.parse(await readFile(file, "utf8")) };
  } catch (error) { return { state: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "invalid" }; }
}

async function publicArtifact(key: "identity" | "story" | "humanPublic", kind: PublicResearchArtifact["kind"]): Promise<ArtifactStatus> {
  const read = await readArtifact(key);
  if (read.state !== "ok") return { status: read.state === "missing" ? "pending" : "invalid" };
  const parsed = publicResearchArtifactSchema.safeParse(read.value);
  if (!parsed.success || parsed.data.kind !== kind) return { status: "invalid" };
  if (parsed.data.status !== "complete") return { status: "incomplete" };
  if (parsed.data.examples.length) {
    try {
      const [resolvedRoot, publicRoot, exampleRoot] = await Promise.all([realpath(root), realpath(path.join(root, "public")), realpath(path.join(root, "public", "research", "identity-examples"))]);
      if (!publicRoot.startsWith(resolvedRoot + path.sep) || !exampleRoot.startsWith(publicRoot + path.sep)) return { status: "invalid" };
      for (const example of parsed.data.examples) for (const asset of [example.reference, example.candidate]) {
        const file = path.join(root, "public", asset.slice(1));
        const [info, resolved] = await Promise.all([lstat(file), realpath(file)]);
        if (!info.isFile() || info.isSymbolicLink() || info.size > 10 * 1024 * 1024 || !resolved.startsWith(exampleRoot + path.sep)) return { status: "invalid" };
      }
    } catch { return { status: "invalid" }; }
  }
  return { status: "available", artifact: parsed.data };
}

export async function loadResearchData() {
  const [fixture, cases, report, mock, human, identity, story, humanPublic] = await Promise.all([
    readArtifact("fixture"), readArtifact("cases"), readArtifact("benchmark"), readArtifact("mockPilot"), readArtifact("human"),
    publicArtifact("identity", "identity-model"), publicArtifact("story", "story-comparison"), publicArtifact("humanPublic", "human-review"),
  ]);
  const benchmark = fixture.state === "ok" && cases.state === "ok" && report.state === "ok" ? parseBenchmark(fixture.value, cases.value, report.value) : null;
  const model = identityModelConfiguration();
  const publicVersion = (value: string, token: string) => /^[a-zA-Z0-9._:@-]{1,80}$/.test(value) && !value.includes(token) ? value : "Configured (identifier not public)";
  return {
    benchmark,
    benchmarkStatus: benchmark ? "available" as const : [fixture, cases, report].some(item => item.state === "invalid") || [fixture, cases, report].every(item => item.state === "ok") ? "invalid" as const : "pending" as const,
    mockPilotPresent: mock.state === "ok" && typeof mock.value === "object" && mock.value !== null && "mode" in mock.value && mock.value.mode === "mock",
    humanPending: human.state !== "ok" || typeof human.value !== "object" || human.value === null || !("status" in human.value) || human.value.status !== "complete",
    identity, story, humanPublic,
    model: model.config ? { status: "configured but unverified" as const, version: publicVersion(model.config.modelVersion, model.config.token), preprocessing: publicVersion(model.config.preprocessingVersion, model.config.token), contract: "identity-inference-v1" } : { status: "not configured" as const, contract: "identity-inference-v1" },
  };
}
