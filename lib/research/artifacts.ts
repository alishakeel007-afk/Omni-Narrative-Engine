import { z } from "zod";

const caseSchema = z.object({ id: z.string().min(1), narrative: z.string(), labelStatus: z.enum(["actionable", "valid", "insufficient"]), labelCategory: z.string(), expectedIssueCode: z.string().nullable(), expectedPositive: z.boolean(), explanation: z.string(), actualPositive: z.boolean(), actualIssueCodes: z.array(z.string()), actionableIssueCodes: z.array(z.string()), insufficientIssueCodes: z.array(z.string()), expectedLabelSeparation: z.literal("developer-authored-synthetic") }).passthrough();
const fixtureSchema = z.object({ datasetId: z.string(), cases: z.array(z.object({ id: z.string(), narrative: z.string(), explanation: z.string(), scenes: z.array(z.object({ title: z.string(), action: z.string() }).passthrough()), label: z.object({ status: z.enum(["actionable", "valid", "insufficient"]), positive: z.boolean(), category: z.string(), issueCode: z.string().optional() }) }).passthrough()) }).passthrough();
const reportSchema = z.object({ benchmarkId: z.string(), datasetSize: z.number().int().nonnegative(), binaryMetricCaseCount: z.number().int().nonnegative(), insufficientCaseCount: z.number().int().nonnegative(), metrics: z.object({ tp: z.number().int().nonnegative(), tn: z.number().int().nonnegative(), fp: z.number().int().nonnegative(), fn: z.number().int().nonnegative(), accuracy: z.number().min(0).max(1), precision: z.number().min(0).max(1), recall: z.number().min(0).max(1), f1: z.number().min(0).max(1), specificity: z.number().min(0).max(1) }), confusionMatrix: z.object({ actualPositive: z.object({ predictedPositive: z.number().int().nonnegative(), predictedNegative: z.number().int().nonnegative() }), actualNegative: z.object({ predictedPositive: z.number().int().nonnegative(), predictedNegative: z.number().int().nonnegative() }) }) }).passthrough();
export type BenchmarkCase = z.infer<typeof caseSchema>;
export type Benchmark = NonNullable<ReturnType<typeof parseBenchmark>>;

/** Recompute metrics from case records and verify them against the frozen source labels and report. */
export function parseBenchmark(fixture: unknown, rows: unknown, report: unknown) {
  const f = fixtureSchema.safeParse(fixture), r = z.array(caseSchema).safeParse(rows), m = reportSchema.safeParse(report);
  if (!f.success || !r.success || !m.success || f.data.datasetId !== m.data.benchmarkId || f.data.cases.length !== r.data.length || m.data.datasetSize !== r.data.length) return null;
  const source = new Map(f.data.cases.map(item => [item.id, item]));
  if (source.size !== f.data.cases.length || new Set(r.data.map(item => item.id)).size !== r.data.length) return null;
  if (r.data.some(row => { const item = source.get(row.id); return !item || item.narrative !== row.narrative || item.explanation !== row.explanation || item.label.status !== row.labelStatus || item.label.positive !== row.expectedPositive || (row.labelStatus === "actionable") !== row.expectedPositive || item.label.category !== row.labelCategory || (item.label.issueCode ?? null) !== row.expectedIssueCode || row.actualPositive !== (row.actionableIssueCodes.length > 0); })) return null;
  const binary = r.data.filter(row => row.labelStatus !== "insufficient");
  const excluded = r.data.length - binary.length;
  const tp = binary.filter(row => row.expectedPositive && row.actualPositive).length;
  const tn = binary.filter(row => !row.expectedPositive && !row.actualPositive).length;
  const fp = binary.filter(row => !row.expectedPositive && row.actualPositive).length;
  const fn = binary.filter(row => row.expectedPositive && !row.actualPositive).length;
  if (binary.length !== m.data.binaryMetricCaseCount || excluded !== m.data.insufficientCaseCount || ["tp", "tn", "fp", "fn"].some(key => ({ tp, tn, fp, fn }[key as "tp" | "tn" | "fp" | "fn"] !== m.data.metrics[key as "tp" | "tn" | "fp" | "fn"]))) return null;
  const ratio = (numerator: number, denominator: number) => denominator ? numerator / denominator : null;
  const matrix = m.data.confusionMatrix;
  if (matrix.actualPositive.predictedPositive !== tp || matrix.actualPositive.predictedNegative !== fn || matrix.actualNegative.predictedPositive !== fp || matrix.actualNegative.predictedNegative !== tn) return null;
  const calculated = { accuracy: ratio(tp + tn, binary.length), precision: ratio(tp, tp + fp), recall: ratio(tp, tp + fn), f1: ratio(2 * tp, 2 * tp + fp + fn), specificity: ratio(tn, tn + fp) };
  if (Object.entries(calculated).some(([key, value]) => value !== null && Math.abs(value - m.data.metrics[key as keyof typeof calculated]) > 1e-9)) return null;
  return { id: f.data.datasetId, rows: r.data.map(({ id, narrative, labelStatus, labelCategory, expectedIssueCode, expectedPositive, explanation, actualPositive, actualIssueCodes, actionableIssueCodes, insufficientIssueCodes }) => ({ id, narrative, labelStatus, labelCategory, expectedIssueCode, expectedPositive, explanation, actualPositive, actualIssueCodes, actionableIssueCodes, insufficientIssueCodes, scenes: source.get(id)!.scenes.map(({ title, action }) => ({ title, action })) })), total: r.data.length, excluded, evaluated: binary.length, tp, tn, fp, fn, accuracy: ratio(tp + tn, binary.length), precision: ratio(tp, tp + fp), recall: ratio(tp, tp + fn), f1: ratio(2 * tp, 2 * tp + fp + fn), specificity: ratio(tn, tn + fp) };
}

const metricSchema = z.object({ id: z.string().regex(/^[a-z][a-zA-Z0-9_]{0,60}$/), label: z.string().min(1).max(80), value: z.number().finite(), scale: z.enum(["fraction", "score100", "correlation"]), definition: z.string().min(1).max(500) }).strict().superRefine((metric, context) => { const [min, max] = metric.scale === "score100" ? [0, 100] : metric.scale === "correlation" ? [-1, 1] : [0, 1]; if (metric.value < min || metric.value > max) context.addIssue({ code: "custom", message: "Metric is outside its declared scale." }); });
const localImage = z.string().regex(/^\/research\/identity-examples\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,80}\.(?:png|jpg|jpeg|webp)$/);
export const publicResearchArtifactSchema = z.object({
  schemaVersion: z.literal("research-artifact-v1"), approvedForPublic: z.literal(true),
  kind: z.enum(["identity-model", "story-comparison", "human-review"]), status: z.enum(["pending", "complete"]), evidenceType: z.enum(["empirical", "mock"]),
  experimentId: z.string().regex(/^[a-zA-Z0-9._-]{1,100}$/), title: z.string().min(1).max(150), dataset: z.string().min(1).max(150), protocol: z.string().min(1).max(150), evaluatedAt: z.iso.date().optional(), source: z.string().min(1).max(500), limitations: z.array(z.string().min(1).max(500)).min(1).max(12),
  groups: z.array(z.object({ label: z.string().min(1).max(100), model: z.string().min(1).max(120), split: z.enum(["train", "validation", "test", "pilot"]), sampleCount: z.number().int().positive().max(10000000), comparisonSet: z.string().regex(/^[a-zA-Z0-9._-]{1,100}$/).optional(), metrics: z.array(metricSchema).min(1).max(30) }).strict()).max(8).default([]),
  charts: z.array(z.object({ title: z.string().min(1).max(120), xLabel: z.string().min(1).max(80), yLabel: z.string().min(1).max(80), note: z.string().min(1).max(500), series: z.array(z.object({ label: z.string().min(1).max(80), points: z.array(z.tuple([z.number().min(-1e9).max(1e9), z.number().min(-1e9).max(1e9)])).min(2).max(300) }).strict()).min(1).max(4) }).strict()).max(8).default([]),
  matrices: z.array(z.object({ title: z.string().min(1).max(120), group: z.string().min(1).max(100), split: z.enum(["train", "validation", "test", "pilot"]), expectedPositive: z.string().min(1).max(80), expectedNegative: z.string().min(1).max(80), detectedPositive: z.string().min(1).max(80), detectedNegative: z.string().min(1).max(80), tp: z.number().int().nonnegative(), fn: z.number().int().nonnegative(), fp: z.number().int().nonnegative(), tn: z.number().int().nonnegative(), excluded: z.number().int().nonnegative().default(0) }).strict()).max(8).default([]),
  examples: z.array(z.object({ reference: localImage, candidate: localImage, expected: z.string().min(1).max(100), predicted: z.string().min(1).max(100), score: z.number().finite().optional(), scoreSemantics: z.string().min(1).max(120).optional(), model: z.string().min(1).max(120), evidence: z.string().min(1).max(300) }).strict().refine(item => (item.score === undefined) === (item.scoreSemantics === undefined), "Example scores require explicit semantics.")).max(20).default([]),
}).strict().superRefine((artifact, context) => {
  const containsSensitiveLocation = (value: unknown): boolean => typeof value === "string" ? /https?:\/\/|file:\/\/|data:[^\s;,]+;base64|(?:api[_-]?key|authorization|bearer|password|secret|token)\s*[:=]\s*\S+|(?:^|\s)[a-z]:[\\/]/i.test(value) : Array.isArray(value) ? value.some(containsSensitiveLocation) : Boolean(value && typeof value === "object" && Object.values(value).some(containsSensitiveLocation));
  if (containsSensitiveLocation(artifact)) context.addIssue({ code: "custom", message: "Public artifacts must not contain URLs, credentials or private paths." });
  if (artifact.status === "complete" && (!artifact.evaluatedAt || !artifact.groups.length)) context.addIssue({ code: "custom", message: "A completed artifact requires a date and measured groups." });
  for (const group of artifact.groups) if (new Set(group.metrics.map(metric => metric.id)).size !== group.metrics.length) context.addIssue({ code: "custom", message: "Metric IDs must be unique within each group." });
  if (new Set(artifact.groups.map(group => `${group.label}:${group.split}`)).size !== artifact.groups.length) context.addIssue({ code: "custom", message: "Research group and split pairs must be unique." });
  for (const chart of artifact.charts) if (new Set(chart.series.map(series => series.label)).size !== chart.series.length) context.addIssue({ code: "custom", message: "Chart series labels must be unique." });
  for (const matrix of artifact.matrices) { const group = artifact.groups.find(item => item.label === matrix.group && item.split === matrix.split); if (!group || matrix.tp + matrix.fn + matrix.fp + matrix.tn + matrix.excluded !== group.sampleCount) context.addIssue({ code: "custom", message: "Matrix counts and exclusions must match their group sample size." }); }
});
export type PublicResearchArtifact = z.infer<typeof publicResearchArtifactSchema>;

export function comparableGroups(a: PublicResearchArtifact["groups"][number], b: PublicResearchArtifact["groups"][number]) {
  return Boolean(a.comparisonSet && a.comparisonSet === b.comparisonSet && a.split === b.split && a.sampleCount === b.sampleCount);
}
