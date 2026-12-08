import type { StudioState } from "@/types/studio";
import type { AdminOverview, AdminRequestRow, AdminWorkspaceRow, LatencyMetric, MetricDistribution, ScoreMetric } from "./types";
import { prisma } from "@/lib/prisma";
import { estimateModalCost } from "./modal-cost";
import { recoverModalTimings } from "./modal-timings";

export type AdminJobSource = {
  id: string; workspaceId: string; kind: string; status: string; phase: string; snapshot: unknown;
  providerTake: unknown; result: unknown; error: string | null; attempts: number;
  createdAt: Date; updatedAt: Date;
};
export type AdminWorkspaceSource = { id: string; userId: string; title: string; revision: number; state: unknown; updatedAt: Date };

const terminalStatuses = new Set(["complete", "failed", "blocked", "cancelled", "stale", "needs_attention"]);
const successfulStatuses = new Set(["complete"]);
const failedStatuses = new Set(["failed", "blocked", "needs_attention"]);
const activeStatuses = new Set(["queued", "waiting", "running"]);

const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const finite = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;
const text = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : null;

function firstNumber(sources: Record<string, unknown>[], keys: string[]) {
  for (const source of sources) for (const key of keys) {
    const direct = finite(source[key]);
    if (direct !== null) return direct;
  }
  return null;
}

function usageFor(job: AdminJobSource) {
  const take = object(job.providerTake), result = object(job.result);
  const usage = object(take.usage ?? result.usage);
  const billing = object(take.billing ?? result.billing);
  const sources = [usage, billing, take, result];
  return {
    provider: text(take.provider) ?? text(result.provider),
    costUsd: firstNumber(sources, ["costUsd", "cost_usd", "usd", "cost"]),
    costEstimate: estimateModalCost(take),
    credits: firstNumber(sources, ["credits", "creditsUsed", "credits_used"]),
    inputTokens: firstNumber(sources, ["inputTokens", "input_tokens", "promptTokens", "prompt_tokens"]),
    outputTokens: firstNumber(sources, ["outputTokens", "output_tokens", "completionTokens", "completion_tokens"]),
    totalTokens: firstNumber(sources, ["totalTokens", "total_tokens"]),
    executionSeconds: firstNumber(sources, ["executionSeconds", "execution_seconds", "executionTime", "execution_time"]),
  };
}

const distribution = (values: string[]): MetricDistribution => ({ total: values.length, counts: values.reduce<Record<string, number>>((all, value) => { all[value || "unknown"] = (all[value || "unknown"] ?? 0) + 1; return all; }, {}) });
const percentile = (values: number[], ratio: number) => values.length ? values[Math.min(values.length - 1, Math.max(0, Math.ceil(values.length * ratio) - 1))] : null;
const latency = (values: number[]): LatencyMetric => {
  const clean = values.filter(value => Number.isFinite(value) && value >= 0).sort((a, b) => a - b);
  return { count: clean.length, averageMs: clean.length ? Math.round(clean.reduce((a, b) => a + b, 0) / clean.length) : null, p50Ms: percentile(clean, .5), p95Ms: percentile(clean, .95) };
};
const scores = (values: number[]): ScoreMetric => {
  const clean = values.filter(value => Number.isFinite(value) && value >= 0 && value <= 1);
  return { count: clean.length, average: clean.length ? clean.reduce((a, b) => a + b, 0) / clean.length : null, minimum: clean.length ? Math.min(...clean) : null, maximum: clean.length ? Math.max(...clean) : null };
};

function targetFor(snapshot: unknown, kind: string): AdminRequestRow["target"] {
  const value = object(snapshot);
  if (value.storyboard) return "storyboard";
  if (value.shotVideo) return "shot-video";
  return kind === "chat" ? "chat" : "legacy";
}

function stateFor(value: unknown): StudioState {
  const state = object(value);
  return { ...state, characters: Array.isArray(state.characters) ? state.characters : [], scenes: Array.isArray(state.scenes) ? state.scenes : [], messages: Array.isArray(state.messages) ? state.messages : [], timeline: Array.isArray(state.timeline) ? state.timeline : [], edits: object(state.edits), title: typeof state.title === "string" ? state.title : "Untitled story", premise: typeof state.premise === "string" ? state.premise : "", world: typeof state.world === "string" ? state.world : "", version: state.version === 2 ? 2 : 1, revision: typeof state.revision === "number" ? state.revision : 0 } as StudioState;
}

function workspaceRow(workspace: AdminWorkspaceSource): AdminWorkspaceRow {
  const state = stateFor(workspace.state);
  return {
    id: workspace.id, ownerId: workspace.userId, title: workspace.title, revision: workspace.revision, updatedAt: workspace.updatedAt.toISOString(),
    scenes: state.scenes.length,
    plannedShots: state.scenes.reduce((count, scene) => count + (scene.plannedShots?.length ?? 0), 0),
    storyboards: state.storyboards?.length ?? 0,
    videos: state.shotVideoTakes?.length ?? 0,
    selectedVideos: Object.keys(state.selectedShotVideos ?? {}).length,
    evaluations: state.shotEvaluations?.length ?? 0,
    exports: state.exports?.length ?? 0,
  };
}

export function buildAdminOverview(jobs: AdminJobSource[], workspaces: AdminWorkspaceSource[], jobsTotal = jobs.length, now = new Date()): AdminOverview {
  const workspaceTitles = new Map(workspaces.map(item => [item.id, item.title]));
  const jobRequests = jobs.map<AdminRequestRow>(job => {
    const usage = usageFor(job);
    const { provider, ...reportedUsage } = usage;
    const isTerminal = terminalStatuses.has(job.status);
    return {
      id: job.id, workspaceId: job.workspaceId, workspaceTitle: workspaceTitles.get(job.workspaceId) ?? "Unknown workspace",
      kind: job.kind, target: targetFor(job.snapshot, job.kind), provider, status: job.status, phase: job.phase,
      createdAt: job.createdAt.toISOString(), updatedAt: job.updatedAt.toISOString(), latencyMs: isTerminal ? Math.max(0, job.updatedAt.getTime() - job.createdAt.getTime()) : null,
      attempts: job.attempts, error: job.error, ...reportedUsage,
    };
  });
  const workspaceRows = workspaces.map(workspaceRow).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const evaluations = workspaces.flatMap(workspace => stateFor(workspace.state).shotEvaluations ?? []);
  const supplementalRequests = workspaces.flatMap<AdminRequestRow>(workspace => {
    const state = stateFor(workspace.state);
    const base = { workspaceId: workspace.id, workspaceTitle: workspace.title, attempts: 1, costUsd: null, costEstimate: null, credits: null, inputTokens: null, outputTokens: null, totalTokens: null, executionSeconds: null } as const;
    const evaluationRows = (state.shotEvaluations ?? []).map<AdminRequestRow>(item => ({
      ...base, id: item.id, kind: "evaluation", target: "shot-evaluation", provider: item.modelVersion || null, status: item.status, phase: item.status,
      createdAt: item.createdAt, updatedAt: item.completedAt ?? item.createdAt, latencyMs: item.durationMs ?? null, error: item.error?.message ?? null,
    }));
    const storyRows = (state.storyQuality ?? []).map<AdminRequestRow>(item => ({
      ...base, id: item.id, kind: "evaluation", target: "story-review", provider: item.semantic?.model ?? null, status: item.status, phase: item.semantic?.status ?? item.status,
      createdAt: item.createdAt, updatedAt: item.createdAt, latencyMs: item.durationMs ?? null, attempts: Math.max(1, item.requestCount), error: item.error ?? item.semantic?.error ?? null,
    }));
    const renderRows = (state.renderJobs ?? []).map<AdminRequestRow>(item => ({
      ...base, id: item.id, kind: "export", target: "export", provider: item.providerId ? "configured-renderer" : null, status: item.status, phase: item.status,
      createdAt: item.createdAt, updatedAt: item.createdAt, latencyMs: null, error: item.error ?? null,
    }));
    return [...evaluationRows, ...storyRows, ...renderRows];
  });
  const requests = [...jobRequests, ...supplementalRequests];
  const videos = workspaceRows.reduce((sum, item) => sum + item.videos, 0);
  const latestEvaluatedTakes = new Set(evaluations.filter(item => item.status === "complete").map(item => item.takeId));
  const faceChecks = evaluations.flatMap(item => item.results.map(result => result.face));
  const wardrobeChecks = evaluations.flatMap(item => item.results.map(result => result.clothing));
  const endToEnd = jobRequests.map(item => item.latencyMs).filter((value): value is number => value !== null);
  const latencyByKind = Object.fromEntries([...new Set(jobRequests.map(item => item.kind))].map(kind => [kind, latency(jobRequests.filter(item => item.kind === kind).map(item => item.latencyMs).filter((value): value is number => value !== null))]));
  const tokenJobs = requests.filter(item => item.inputTokens !== null || item.outputTokens !== null || item.totalTokens !== null);
  const costJobs = requests.filter(item => item.costUsd !== null);
  const estimatedJobs = requests.filter(item => item.costUsd === null && item.costEstimate !== null);
  const creditJobs = requests.filter(item => item.credits !== null);
  const terminal = jobRequests.filter(item => terminalStatuses.has(item.status)).length;
  const successful = jobRequests.filter(item => successfulStatuses.has(item.status)).length;
  const failed = jobRequests.filter(item => failedStatuses.has(item.status)).length;
  const metric = (items: number[]) => items.reduce((sum, item) => sum + item, 0);
  return {
    generatedAt: now.toISOString(),
    scope: { jobsLoaded: jobs.length, jobsTotal, jobsTruncated: jobs.length < jobsTotal, workspacesLoaded: workspaces.length },
    generation: {
      jobs: distribution(jobRequests.map(item => item.status)), kinds: distribution(jobRequests.map(item => item.kind)), targets: distribution(jobRequests.map(item => item.target)),
      phases: distribution(jobRequests.map(item => item.phase)), providers: distribution(jobRequests.map(item => item.provider ?? "unreported")),
      active: jobRequests.filter(item => activeStatuses.has(item.status)).length, terminal, successful, failed,
      successRate: successful + failed ? successful / (successful + failed) : null, latency: latency(endToEnd), latencyByKind,
    },
    media: {
      workspaces: workspaceRows.length, scenes: metric(workspaceRows.map(item => item.scenes)), plannedShots: metric(workspaceRows.map(item => item.plannedShots)),
      storyboards: metric(workspaceRows.map(item => item.storyboards)), videos, selectedVideos: metric(workspaceRows.map(item => item.selectedVideos)), exports: metric(workspaceRows.map(item => item.exports)),
    },
    evaluation: {
      evaluations: distribution(evaluations.map(item => item.status)), face: distribution(faceChecks.map(item => item.status || "unknown")), wardrobe: distribution(wardrobeChecks.map(item => item.status || "unknown")),
      faceSimilarity: scores(faceChecks.map(item => item.score).filter((value): value is number => typeof value === "number")),
      wardrobeEvidenceScore: scores(wardrobeChecks.map(item => item.score).filter((value): value is number => typeof value === "number")),
      duration: latency(evaluations.map(item => item.durationMs).filter((value): value is number => typeof value === "number")),
      evaluatedVideos: latestEvaluatedTakes.size, totalVideos: videos, coverage: videos ? latestEvaluatedTakes.size / videos : null,
      policyVersions: distribution(evaluations.map(item => item.policy?.version ?? item.policyVersion ?? "unreported")),
      modelVersions: distribution(evaluations.map(item => item.modelVersion || "unreported")),
    },
    usage: {
      recordedCostUsd: metric(costJobs.map(item => item.costUsd!)), jobsWithCost: costJobs.length,
      estimatedCostUsd: metric(estimatedJobs.map(item => item.costEstimate!.costUsd)), jobsWithEstimatedCost: estimatedJobs.length,
      jobsWithLifecycleCost: estimatedJobs.filter(item => item.costEstimate!.startupSeconds !== null).length,
      jobsWithOtherCost: estimatedJobs.filter(item => item.costEstimate!.otherUsd !== null).length,
      costEstimateNote: "Estimated allocated cost at Modal Functions list rates checked 8 Dec 2026: (execution + recorded startup + attributed idle) × (GPU + requested CPU + requested RAM rates), plus configured other charges when supplied. Startup is charged once to the first video; idle gaps to the preceding video. The final idle tail uses the 30-second deployment window until reuse or shutdown settles it. Missing overhead is unknown, not zero. Older jobs assume A100-80GB, 96 GiB RAM, and 0.125 CPU cores standard or 4 trained. Pre-hook platform startup, resource bursting, API services, storage, network and shared costs need billing reconciliation or an explicit other-cost allocation. Discounts and credits are not applied. Not an invoice or complete account spend.",
      timingLookups: { attempted: 0, recovered: 0, unavailable: 0, remaining: 0 },
      jobsWithCredits: creditJobs.length, recordedCredits: metric(creditJobs.map(item => item.credits!)),
      inputTokens: metric(tokenJobs.map(item => item.inputTokens ?? 0)), outputTokens: metric(tokenJobs.map(item => item.outputTokens ?? 0)), totalTokens: metric(tokenJobs.map(item => item.totalTokens ?? ((item.inputTokens ?? 0) + (item.outputTokens ?? 0)))),
      jobsWithTokens: tokenJobs.length, unreportedCostJobs: requests.length - costJobs.length - estimatedJobs.length, balance: null,
      balanceReason: "The configured providers do not expose a balance through the stored job contract. Compute estimates do not reveal remaining credits or the final invoice.",
    },
    requests: requests.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)), workspaces: workspaceRows,
  };
}

const MAX_ADMIN_JOBS = 2000;

export async function loadAdminOverview() {
  const [jobsTotal, jobs, workspaces] = await Promise.all([
    prisma.filmSceneJob.count(),
    prisma.filmSceneJob.findMany({
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: MAX_ADMIN_JOBS,
      select: { id: true, workspaceId: true, kind: true, status: true, phase: true, snapshot: true, providerTake: true, result: true, error: true, attempts: true, createdAt: true, updatedAt: true },
    }),
    prisma.filmWorkspace.findMany({
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      select: { id: true, userId: true, title: true, revision: true, state: true, updatedAt: true },
    }),
  ]);
  const timingLookups = await recoverModalTimings(jobs);
  const overview = buildAdminOverview(jobs, workspaces, jobsTotal);
  overview.usage.timingLookups = timingLookups;
  return overview;
}

