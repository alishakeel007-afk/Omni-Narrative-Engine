import type { LatencyMetric, MetricDistribution } from "./types";

/**
 * Evaluation Lab: a per-video review of generated shot videos.
 *
 * Everything here is derived from records the application already stores (takes,
 * evaluations, queue jobs). Nothing is estimated or invented: a value that was not
 * recorded is null and is shown as unavailable. Similarity scores are evidence under
 * the recorded policy, not model accuracy.
 */

export type VideoLabTakeSource = {
  id: string; sceneId: string; shotId: string; createdAt?: string; duration?: number | null; durationSource?: string | null;
  intendedSeconds?: number | null; providerSeconds?: number | null; requiresTrimReview?: boolean | null; stale?: boolean | null;
  corrected?: boolean; edited?: boolean; workflow?: string | null; recipeVersion?: string | null;
};
export type VideoLabEvaluationSource = {
  takeId: string; status: string; createdAt?: string; completedAt?: string | null; durationMs?: number | null;
  modelVersion?: string | null; policyVersion?: string | null; evidenceFrames?: number | null; error?: string | null;
  results: { face?: { status?: string; score?: number | null }; clothing?: { status?: string; score?: number | null } }[];
};
export type VideoLabWorkspaceSource = {
  id: string; title: string;
  scenes: { id: string; title?: string; shots: { id: string; characterIds: string[]; expectedSeconds?: number }[] }[];
  characters: { id: string; trained: boolean }[];
  takes: VideoLabTakeSource[]; evaluations: VideoLabEvaluationSource[]; selected: Record<string, string>;
};
export type VideoLabJobSource = {
  requestId: string; workspaceId: string; status: string; attempts: number; createdAt: Date; updatedAt: Date;
  costUsd?: number | null; estimatedCostUsd?: number | null;
};

export type Verdict = "match" | "mismatch" | "uncertain" | "unavailable" | "not_evaluated";
export type VideoLabOrigin = "original" | "correction" | "edit";
export type VideoLabRow = {
  id: string; workspaceId: string; workspaceTitle: string; scene: string; shot: string; createdAt: string | null;
  origin: VideoLabOrigin; selected: boolean; current: boolean;
  cast: { total: number; trained: number; kind: "none" | "trained" | "generated" | "mixed" };
  duration: { intended: number | null; provider: number | null; returned: number | null; delta: number | null; source: string | null; trimReview: boolean; shorter: boolean };
  generation: { status: string | null; attempts: number | null; latencyMs: number | null; costUsd: number | null; estimatedCostUsd: number | null };
  evaluation: null | { status: string; modelVersion: string | null; policyVersion: string | null; evaluatedAt: string | null; evidenceFrames: number; characters: number; face: Verdict; wardrobe: Verdict; faceAverage: number | null; error: string | null };
  flags: string[];
  state: "attention" | "clear" | "unreviewed";
};
export type VideoLabGroup = { label: string; videos: number; evaluated: number; faceMatchRate: number | null; wardrobeMatchRate: number | null; shorterRate: number | null; medianLatencyMs: number | null };
export type VideoLabReport = {
  generatedAt: string;
  scope: { workspaces: number; videos: number; rowsShown: number; truncated: boolean };
  totals: { videos: number; selected: number; evaluated: number; edited: number; corrected: number; outdated: number; needsAttention: number };
  rates: { coverage: number | null; faceMatch: number | null; wardrobeMatch: number | null; shorterThanPlanned: number | null; trimReview: number | null; selection: number | null; edit: number | null; correction: number | null };
  duration: { compared: number; meanAbsoluteErrorSeconds: number | null; withinToleranceRate: number | null; toleranceSeconds: number };
  generation: { attemptsAverage: number | null; latency: LatencyMetric; recordedCostUsd: number; estimatedCostUsd: number };
  verdicts: { face: MetricDistribution; wardrobe: MetricDistribution };
  distributions: { origin: MetricDistribution; flags: MetricDistribution; cast: MetricDistribution; models: MetricDistribution };
  groups: VideoLabGroup[];
  rows: VideoLabRow[];
};

export const DURATION_TOLERANCE_SECONDS = 0.25;
export const MAX_LAB_ROWS = 300;

const distribution = (values: string[]): MetricDistribution => ({ total: values.length, counts: values.reduce<Record<string, number>>((all, value) => { all[value] = (all[value] ?? 0) + 1; return all; }, {}) });
const percentile = (sorted: number[], ratio: number) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * ratio) - 1))] : null;
const latency = (values: number[]): LatencyMetric => {
  const clean = values.filter(value => Number.isFinite(value) && value >= 0).sort((a, b) => a - b);
  return { count: clean.length, averageMs: clean.length ? Math.round(clean.reduce((a, b) => a + b, 0) / clean.length) : null, p50Ms: percentile(clean, .5), p95Ms: percentile(clean, .95) };
};
const rate = (part: number, whole: number) => whole ? part / whole : null;
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** One verdict for a check across the characters in a take; explicit mismatch always wins. */
export function rollUpVerdict(statuses: (string | undefined)[]): Verdict {
  const known = statuses.filter((status): status is string => Boolean(status) && status !== "not_applicable");
  if (!known.length) return "unavailable";
  if (known.includes("mismatch")) return "mismatch";
  if (known.every(status => status === "match")) return "match";
  if (known.includes("uncertain")) return "uncertain";
  return "unavailable";
}

function latestEvaluation(evaluations: VideoLabEvaluationSource[], takeId: string) {
  const own = evaluations.filter(item => item.takeId === takeId);
  const stamp = (item: VideoLabEvaluationSource) => Date.parse(item.completedAt ?? item.createdAt ?? "") || 0;
  const completed = own.filter(item => item.status === "complete").sort((a, b) => stamp(a) - stamp(b));
  return completed.at(-1) ?? own.sort((a, b) => stamp(a) - stamp(b)).at(-1);
}

export function buildVideoLab(workspaces: VideoLabWorkspaceSource[], jobs: VideoLabJobSource[], now = new Date()): VideoLabReport {
  const jobByTake = new Map(jobs.map(job => [`${job.workspaceId}:${job.requestId}`, job]));
  const rows: VideoLabRow[] = [];
  for (const workspace of workspaces) {
    const trained = new Set(workspace.characters.filter(item => item.trained).map(item => item.id));
    for (const take of workspace.takes) {
      const sceneIndex = workspace.scenes.findIndex(item => item.id === take.sceneId);
      const scene = workspace.scenes[sceneIndex];
      const shotIndex = scene?.shots.findIndex(item => item.id === take.shotId) ?? -1;
      const shot = shotIndex >= 0 ? scene!.shots[shotIndex] : undefined;
      const castIds = shot?.characterIds ?? [];
      const trainedCount = castIds.filter(id => trained.has(id)).length;
      const job = jobByTake.get(`${workspace.id}:${take.id}`);
      const intended = finite(take.intendedSeconds) ? take.intendedSeconds : finite(shot?.expectedSeconds) ? shot!.expectedSeconds! : null;
      const returned = finite(take.duration) ? take.duration : null;
      const delta = intended !== null && returned !== null ? returned - intended : null;
      const evaluation = latestEvaluation(workspace.evaluations, take.id);
      const complete = evaluation?.status === "complete";
      const face = complete ? rollUpVerdict(evaluation!.results.map(item => item.face?.status)) : "not_evaluated";
      const wardrobe = complete ? rollUpVerdict(evaluation!.results.map(item => item.clothing?.status)) : "not_evaluated";
      const faceScores = complete ? evaluation!.results.map(item => item.face?.score).filter(finite) : [];
      const current = take.stale !== true;
      const shorter = delta !== null && delta < -DURATION_TOLERANCE_SECONDS;
      const flags = [
        face === "mismatch" ? "Face mismatch" : "", wardrobe === "mismatch" ? "Wardrobe mismatch" : "",
        shorter ? "Shorter than planned" : "", take.requiresTrimReview ? "Trim review needed" : "",
        evaluation?.status === "failed" ? "Evaluation failed" : "", !current ? "Outdated" : "",
      ].filter(Boolean);
      const needsAttention = flags.some(flag => flag !== "Trim review needed" && flag !== "Outdated");
      rows.push({
        id: take.id, workspaceId: workspace.id, workspaceTitle: workspace.title,
        scene: sceneIndex >= 0 ? `Scene ${sceneIndex + 1}` : "Unknown scene", shot: shotIndex >= 0 ? `Shot ${shotIndex + 1}` : "Unknown shot",
        createdAt: take.createdAt ?? job?.createdAt.toISOString() ?? null,
        origin: take.corrected ? "correction" : take.edited ? "edit" : "original",
        selected: workspace.selected[JSON.stringify([take.sceneId, take.shotId])] === take.id, current,
        cast: { total: castIds.length, trained: trainedCount, kind: !castIds.length ? "none" : trainedCount === castIds.length ? "trained" : trainedCount ? "mixed" : "generated" },
        duration: { intended, provider: finite(take.providerSeconds) ? take.providerSeconds : null, returned, delta, source: take.durationSource ?? null, trimReview: take.requiresTrimReview === true, shorter },
        generation: {
          status: job?.status ?? null, attempts: job?.attempts ?? null,
          latencyMs: job && ["complete", "failed", "blocked", "needs_attention"].includes(job.status) ? Math.max(0, job.updatedAt.getTime() - job.createdAt.getTime()) : null,
          costUsd: job?.costUsd ?? null, estimatedCostUsd: job?.costUsd == null ? job?.estimatedCostUsd ?? null : null,
        },
        evaluation: evaluation ? {
          status: evaluation.status, modelVersion: evaluation.modelVersion || null, policyVersion: evaluation.policyVersion || null,
          evaluatedAt: evaluation.completedAt ?? evaluation.createdAt ?? null, evidenceFrames: evaluation.evidenceFrames ?? 0, characters: evaluation.results.length,
          face, wardrobe, faceAverage: faceScores.length ? faceScores.reduce((a, b) => a + b, 0) / faceScores.length : null, error: evaluation.error ?? null,
        } : null,
        flags, state: needsAttention ? "attention" : complete ? "clear" : "unreviewed",
      });
    }
  }
  rows.sort((a, b) => (Date.parse(b.createdAt ?? "") || 0) - (Date.parse(a.createdAt ?? "") || 0) || b.id.localeCompare(a.id));

  const evaluated = rows.filter(row => row.evaluation?.status === "complete");
  const decided = (values: Verdict[]) => values.filter(value => value === "match" || value === "mismatch");
  const faceDecided = decided(evaluated.map(row => row.evaluation!.face)), wardrobeDecided = decided(evaluated.map(row => row.evaluation!.wardrobe));
  const matchRate = (values: Verdict[]) => rate(values.filter(value => value === "match").length, values.length);
  const compared = rows.filter(row => row.duration.delta !== null);
  const latencies = rows.map(row => row.generation.latencyMs).filter(finite);
  const attempts = rows.map(row => row.generation.attempts).filter(finite);
  const group = (label: string, items: VideoLabRow[]): VideoLabGroup => {
    const done = items.filter(row => row.evaluation?.status === "complete");
    const withDuration = items.filter(row => row.duration.delta !== null);
    return {
      label, videos: items.length, evaluated: done.length,
      faceMatchRate: matchRate(decided(done.map(row => row.evaluation!.face))), wardrobeMatchRate: matchRate(decided(done.map(row => row.evaluation!.wardrobe))),
      shorterRate: rate(withDuration.filter(row => row.duration.shorter).length, withDuration.length),
      medianLatencyMs: latency(items.map(row => row.generation.latencyMs).filter(finite)).p50Ms,
    };
  };
  const castLabel = { none: "No visible character", trained: "Trained characters only", generated: "Generated characters only", mixed: "Trained and generated together" } as const;
  const originLabel = { original: "First attempt", correction: "Correction", edit: "Edited by description" } as const;
  const groups = [
    ...(["trained", "generated", "mixed", "none"] as const).map(kind => group(castLabel[kind], rows.filter(row => row.cast.kind === kind))),
    ...(["original", "correction", "edit"] as const).map(kind => group(originLabel[kind], rows.filter(row => row.origin === kind))),
  ].filter(item => item.videos > 0);

  return {
    generatedAt: now.toISOString(),
    scope: { workspaces: workspaces.length, videos: rows.length, rowsShown: Math.min(rows.length, MAX_LAB_ROWS), truncated: rows.length > MAX_LAB_ROWS },
    totals: {
      videos: rows.length, selected: rows.filter(row => row.selected).length, evaluated: evaluated.length,
      edited: rows.filter(row => row.origin === "edit").length, corrected: rows.filter(row => row.origin === "correction").length,
      outdated: rows.filter(row => !row.current).length, needsAttention: rows.filter(row => row.state === "attention").length,
    },
    rates: {
      coverage: rate(evaluated.length, rows.length), faceMatch: matchRate(faceDecided), wardrobeMatch: matchRate(wardrobeDecided),
      shorterThanPlanned: rate(compared.filter(row => row.duration.shorter).length, compared.length),
      trimReview: rate(rows.filter(row => row.duration.trimReview).length, rows.length),
      selection: rate(rows.filter(row => row.selected).length, rows.length),
      edit: rate(rows.filter(row => row.origin === "edit").length, rows.length), correction: rate(rows.filter(row => row.origin === "correction").length, rows.length),
    },
    duration: {
      compared: compared.length, toleranceSeconds: DURATION_TOLERANCE_SECONDS,
      meanAbsoluteErrorSeconds: compared.length ? compared.reduce((sum, row) => sum + Math.abs(row.duration.delta!), 0) / compared.length : null,
      withinToleranceRate: rate(compared.filter(row => Math.abs(row.duration.delta!) <= DURATION_TOLERANCE_SECONDS).length, compared.length),
    },
    generation: {
      attemptsAverage: attempts.length ? attempts.reduce((a, b) => a + b, 0) / attempts.length : null, latency: latency(latencies),
      recordedCostUsd: rows.reduce((sum, row) => sum + (row.generation.costUsd ?? 0), 0), estimatedCostUsd: rows.reduce((sum, row) => sum + (row.generation.estimatedCostUsd ?? 0), 0),
    },
    verdicts: { face: distribution(rows.map(row => row.evaluation?.face ?? "not_evaluated")), wardrobe: distribution(rows.map(row => row.evaluation?.wardrobe ?? "not_evaluated")) },
    distributions: {
      origin: distribution(rows.map(row => originLabel[row.origin])), flags: distribution(rows.flatMap(row => row.flags)),
      cast: distribution(rows.map(row => castLabel[row.cast.kind])), models: distribution(evaluated.map(row => row.evaluation!.modelVersion ?? "unreported")),
    },
    groups,
    rows: rows.slice(0, MAX_LAB_ROWS),
  };
}
