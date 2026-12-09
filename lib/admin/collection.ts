import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { buildAdminOverview, type AdminJobSource, type AdminWorkspaceSource } from "./metrics";
import { recoverModalTimings } from "./modal-timings";
import type { AdminOverview, AdminRequestRow } from "./types";
import { buildVideoLab, type VideoLabJobSource, type VideoLabReport, type VideoLabWorkspaceSource } from "./video-lab";
import { databaseErrorDetails } from "@/lib/studio/database-error";

export type AdminSection = "generation" | "production" | "usage";
export type AdminSectionData = Partial<AdminOverview> & { generatedAt: string };
const TTL = 30_000;
const MAX_JOBS = 2000;

/** Process-local, bounded single-flight cache. Authentication must precede every read. */
export function createAdminCache(clock = Date.now) {
  const values = new Map<string, { until: number; value: unknown }>();
  const pending = new Map<string, Promise<unknown>>();
  return async function cached<T>(key: string, collect: () => Promise<T>): Promise<T> {
    const previous = values.get(key);
    if (previous && previous.until > clock()) return previous.value as T;
    const active = pending.get(key);
    if (active) return active as Promise<T>;
    const task = collect().then(value => {
      if (values.size >= 12) values.delete(values.keys().next().value!);
      values.set(key, { until: clock() + TTL, value });
      return value;
    }).finally(() => pending.delete(key));
    pending.set(key, task);
    return task;
  };
}
const cached = createAdminCache();

export async function timedAdminQuery<T>(operation: string, run: () => Promise<T>): Promise<T> {
  const start = Date.now();
  try {
    const value = await run();
    console.info("[admin-query]", { operation, durationMs: Date.now() - start, rows: Array.isArray(value) ? value.length : undefined });
    return value;
  } catch (error) {
    // Never log SQL, query arguments, credentials, project content or provider messages.
    console.error("[admin-query]", { operation, durationMs: Date.now() - start, ...databaseErrorDetails(error) });
    throw error;
  }
}

function array(expression: Prisma.Sql) {
  return Prisma.sql`CASE WHEN jsonb_typeof(${expression}) = 'array' THEN ${expression} ELSE '[]'::jsonb END`;
}
function compactTake(expression: Prisma.Sql) {
  return Prisma.sql`(SELECT COALESCE(jsonb_object_agg(key, value), '{}'::jsonb) FROM jsonb_each(
    CASE WHEN jsonb_typeof(${expression}) = 'object' THEN ${expression} ELSE '{}'::jsonb END)
    WHERE key IN ('provider', 'providerId', 'generationRoute', 'usage', 'billing', 'costUsd', 'cost_usd', 'usd', 'cost',
      'credits', 'creditsUsed', 'credits_used', 'inputTokens', 'input_tokens', 'promptTokens', 'prompt_tokens',
      'outputTokens', 'output_tokens', 'completionTokens', 'completion_tokens', 'totalTokens', 'total_tokens',
      'executionSeconds', 'execution_seconds', 'executionTime', 'execution_time'))`;
}
const jobProjection = Prisma.sql`j."id", j."workspaceId", w."title" AS "workspaceTitle", j."kind", j."status", j."phase",
  jsonb_build_object('storyboard', j."snapshot"->'storyboard' IS NOT NULL AND j."snapshot"->'storyboard' <> 'null'::jsonb,
    'shotVideo', j."snapshot"->'shotVideo' IS NOT NULL AND j."snapshot"->'shotVideo' <> 'null'::jsonb) AS "snapshot",
  ${compactTake(Prisma.sql`j."providerTake"`)} AS "providerTake", ${compactTake(Prisma.sql`j."result"`)} AS "result",
  j."error", j."attempts", j."createdAt", j."updatedAt"`;

async function jobs() {
  return cached("jobs", async () => {
    const [rows, total] = await Promise.all([
      timedAdminQuery("generation-summary", () => prisma.$queryRaw<AdminJobSource[]>`SELECT ${jobProjection}
        FROM "FilmSceneJob" j JOIN "FilmWorkspace" w ON w.id = j."workspaceId"
        ORDER BY j."createdAt" DESC, j.id DESC LIMIT ${MAX_JOBS}`),
      timedAdminQuery("job-count", () => prisma.filmSceneJob.count()),
    ]);
    return { rows, total, generatedAt: new Date().toISOString() };
  });
}

async function workspaces() {
  return cached("workspaces", async () => {
    const rows = await timedAdminQuery("production-summary", () => prisma.$queryRaw<AdminWorkspaceSource[]>`SELECT w.id, w."userId", w.title, w.revision, w."updatedAt",
      jsonb_build_object(
        'scenes', jsonb_array_length(${array(Prisma.sql`w.state->'scenes'`)}),
        'plannedShots', (SELECT COALESCE(sum(jsonb_array_length(${array(Prisma.sql`s->'plannedShots'`)})), 0) FROM jsonb_array_elements(${array(Prisma.sql`w.state->'scenes'`)}) s),
        'storyboards', jsonb_array_length(${array(Prisma.sql`w.state->'storyboards'`)}),
        'videos', jsonb_array_length(${array(Prisma.sql`w.state->'shotVideoTakes'`)}),
        'selectedVideos', (SELECT count(*) FROM jsonb_object_keys(CASE WHEN jsonb_typeof(w.state->'selectedShotVideos') = 'object' THEN w.state->'selectedShotVideos' ELSE '{}'::jsonb END)),
        'evaluations', jsonb_array_length(${array(Prisma.sql`w.state->'shotEvaluations'`)}),
        'exports', jsonb_array_length(${array(Prisma.sql`w.state->'exports'`)})
      ) AS counts,
      jsonb_build_object(
        'shotEvaluations', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', e->'id', 'takeId', e->'takeId', 'status', e->'status',
          'createdAt', e->'createdAt', 'completedAt', e->'completedAt', 'durationMs', e->'durationMs', 'error', e->'error',
          'modelVersion', e->'modelVersion', 'policyVersion', e->'policyVersion', 'policy', jsonb_build_object('version', COALESCE(e->'policy'->'version', e->'policyVersion')),
          'results', (SELECT COALESCE(jsonb_agg(jsonb_build_object('face', jsonb_build_object('status', r->'face'->'status', 'score', r->'face'->'score'),
            'clothing', jsonb_build_object('status', r->'clothing'->'status', 'score', r->'clothing'->'score'))), '[]'::jsonb)
            FROM jsonb_array_elements(${array(Prisma.sql`e->'results'`)}) r))), '[]'::jsonb)
          FROM jsonb_array_elements(${array(Prisma.sql`w.state->'shotEvaluations'`)}) e),
        'storyQuality', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', q->'id', 'createdAt', q->'createdAt', 'status', q->'status',
          'durationMs', q->'durationMs', 'requestCount', q->'requestCount', 'error', q->'error', 'semantic', jsonb_build_object('model', q->'semantic'->'model', 'status', q->'semantic'->'status', 'error', q->'semantic'->'error'))), '[]'::jsonb)
          FROM jsonb_array_elements(${array(Prisma.sql`w.state->'storyQuality'`)}) q),
        'renderJobs', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', r->'id', 'createdAt', r->'createdAt', 'status', r->'status', 'providerId', r->'providerId', 'error', r->'error')), '[]'::jsonb)
          FROM jsonb_array_elements(${array(Prisma.sql`w.state->'renderJobs'`)}) r)
      ) AS state
      FROM "FilmWorkspace" w ORDER BY w."updatedAt" DESC, w.id DESC`);
    return { rows, generatedAt: new Date().toISOString() };
  });
}

export async function loadAdminSection(section: AdminSection): Promise<AdminSectionData> {
  if (section === "production") {
    const source = await workspaces();
    const report = buildAdminOverview([], source.rows);
    return { generatedAt: source.generatedAt, media: report.media, evaluation: report.evaluation, workspaces: report.workspaces };
  }
  const source = await jobs();
  if (section === "generation") {
    const report = buildAdminOverview(source.rows, [], source.total);
    return { generatedAt: source.generatedAt, generation: report.generation, scope: report.scope };
  }
  const production = await workspaces();
  return cached(`usage:${source.generatedAt}:${production.generatedAt}`, async () => {
    // Recovery mutates its input. Do not alter the shared cached generation data.
    const copies = source.rows.map(job => ({ ...job }));
    const timingLookups = await recoverModalTimings(copies);
    const report = buildAdminOverview(copies, production.rows, source.total);
    report.usage.timingLookups = timingLookups;
    return { generatedAt: source.generatedAt < production.generatedAt ? source.generatedAt : production.generatedAt, usage: report.usage };
  });
}

export type AdminRequestPage = { rows: AdminRequestRow[]; page: number; hasMore: boolean; generatedAt: string };
export async function loadAdminRequests(page: number, query: string, filter: "all" | "generation" | "failures"): Promise<AdminRequestPage> {
  // History is paginated in SQL independently of the 2,000-job headline window.
  const condition = filter === "failures" ? Prisma.sql`AND op.status IN ('failed','blocked','needs_attention')`
    : filter === "generation" ? Prisma.sql`AND op.kind NOT IN ('evaluation','export')` : Prisma.empty;
  const search = `%${query.replace(/[\\%_]/g, "\\$&")}%`;
  const rows = await timedAdminQuery("request-history", () => prisma.$queryRaw<(AdminJobSource & { target?: AdminRequestRow["target"] })[]>`
    WITH operations AS (
      SELECT ${jobProjection}, CASE WHEN j."snapshot"->'storyboard' IS NOT NULL AND j."snapshot"->'storyboard' <> 'null'::jsonb THEN 'storyboard'
        WHEN j."snapshot"->'shotVideo' IS NOT NULL AND j."snapshot"->'shotVideo' <> 'null'::jsonb THEN 'shot-video'
        WHEN j.kind = 'chat' THEN 'chat' ELSE 'legacy' END AS target, NULL::double precision AS "latencyMs"
      FROM "FilmSceneJob" j JOIN "FilmWorkspace" w ON w.id = j."workspaceId"
      UNION ALL
      SELECT e->>'id', w.id, w.title, CASE WHEN source.key = 'renderJobs' THEN 'export' ELSE 'evaluation' END,
        e->>'status', COALESCE(e->'semantic'->>'status', e->>'status'), '{}'::jsonb,
        jsonb_build_object('provider', CASE source.key WHEN 'shotEvaluations' THEN e->>'modelVersion' WHEN 'storyQuality' THEN e->'semantic'->>'model' ELSE CASE WHEN e->>'providerId' IS NOT NULL THEN 'configured-renderer' END END),
        '{}'::jsonb, COALESCE(e->'error'->>'message', e->>'error', e->'semantic'->>'error'),
        GREATEST(1, COALESCE((e->>'requestCount')::int,1)), (e->>'createdAt')::timestamp,
        COALESCE(e->>'completedAt',e->>'createdAt')::timestamp,
        CASE source.key WHEN 'shotEvaluations' THEN 'shot-evaluation' WHEN 'storyQuality' THEN 'story-review' ELSE 'export' END,
        (e->>'durationMs')::double precision
      FROM "FilmWorkspace" w CROSS JOIN (VALUES ('shotEvaluations'),('storyQuality'),('renderJobs')) source(key)
      CROSS JOIN LATERAL jsonb_array_elements(${array(Prisma.sql`w.state->source.key`)}) e
    ) SELECT * FROM operations op WHERE ("workspaceTitle" ILIKE ${search} OR status ILIKE ${search} OR kind ILIKE ${search}
      OR phase ILIKE ${search} OR COALESCE(target,'') ILIKE ${search} OR COALESCE("providerTake"->>'provider','') ILIKE ${search} OR COALESCE(error,'') ILIKE ${search})
      ${condition} ORDER BY "createdAt" DESC NULLS LAST, id DESC, "workspaceId" DESC, kind DESC LIMIT 26 OFFSET ${(page - 1) * 25}`);
  const visible = rows.slice(0, 25);
  await recoverModalTimings(visible);
  const mapped = visible.map(row => {
    const { latencyMs, target, ...job } = row;
    const supplemental = target === "shot-evaluation" || target === "story-review" || target === "export";
    return buildAdminOverview([{ ...job, ...(target ? { target } : {}), ...(supplemental ? { latencyMs } : {}) }], []).requests[0];
  });
  return { rows: mapped, page, hasMore: rows.length > 25, generatedAt: new Date().toISOString() };
}

export async function loadAdminRequestDetail(id: string) {
  const job = await timedAdminQuery("request-detail", () => prisma.filmSceneJob.findUnique({ where: { id }, select: {
    id: true, workspaceId: true, sceneId: true, requestId: true, threadId: true, sceneRevisionId: true,
    kind: true, status: true, phase: true, attempts: true, error: true, cancelRequested: true, dependsOnId: true,
    sequence: true, createdAt: true, updatedAt: true, text: true,
  } }));
  if (job) return job;
  const supplemental = await timedAdminQuery("operation-detail", () => prisma.$queryRaw<{ detail: Record<string, unknown> }[]>`
    SELECT jsonb_build_object('id', e->'id', 'workspaceId', w.id, 'type', source.key, 'status', e->'status',
      'createdAt', e->'createdAt', 'completedAt', e->'completedAt', 'durationMs', e->'durationMs', 'error', e->'error',
      'modelVersion', e->'modelVersion', 'policyVersion', e->'policyVersion', 'requestCount', e->'requestCount',
      'semanticStatus', e->'semantic'->'status', 'semanticError', e->'semantic'->'error') AS detail
    FROM "FilmWorkspace" w CROSS JOIN (VALUES ('shotEvaluations'),('storyQuality'),('renderJobs')) source(key)
    CROSS JOIN LATERAL jsonb_array_elements(${array(Prisma.sql`w.state->source.key`)}) e WHERE e->>'id' = ${id} LIMIT 1`);
  return supplemental[0]?.detail ?? null;
}

type VideoLabWorkspaceRow = { id: string; title: string; scenes: VideoLabWorkspaceSource["scenes"]; characters: VideoLabWorkspaceSource["characters"]; takes: VideoLabWorkspaceSource["takes"]; evaluations: VideoLabWorkspaceSource["evaluations"]; selected: Record<string, string> | null };

/** Compact, content-free projection: no prompts, dialogue, names or media addresses leave the database. */
async function videoLabSource() {
  return cached("video-lab", async () => {
    const [workspaceRows, jobRows] = await Promise.all([
      timedAdminQuery("video-lab-workspaces", () => prisma.$queryRaw<VideoLabWorkspaceRow[]>`SELECT w.id, w.title,
        (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', s->'id', 'title', s->'title', 'shots',
          (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', p->'id', 'characterIds', ${array(Prisma.sql`p->'characterIds'`)}, 'expectedSeconds', p->'expectedSeconds')), '[]'::jsonb)
            FROM jsonb_array_elements(${array(Prisma.sql`s->'plannedShots'`)}) p))), '[]'::jsonb)
          FROM jsonb_array_elements(${array(Prisma.sql`w.state->'scenes'`)}) s) AS scenes,
        (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', c->'id', 'trained', c->'generation'->>'source' = 'trained')), '[]'::jsonb)
          FROM jsonb_array_elements(${array(Prisma.sql`w.state->'characters'`)}) c) AS characters,
        (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', t->'id', 'sceneId', t->'sceneId', 'shotId', t->'shotId', 'createdAt', t->'createdAt',
          'duration', t->'duration', 'durationSource', t->'durationSource', 'intendedSeconds', t->'intendedSeconds', 'providerSeconds', t->'providerSeconds',
          'requiresTrimReview', t->'requiresTrimReview', 'stale', t->'stale', 'corrected', t->'correction' IS NOT NULL AND t->'correction' <> 'null'::jsonb,
          'edited', COALESCE(t->>'prompt', '') LIKE '%Requested revision (change only this%', 'recipeVersion', t->'recipeVersion')), '[]'::jsonb)
          FROM jsonb_array_elements(${array(Prisma.sql`w.state->'shotVideoTakes'`)}) t) AS takes,
        (SELECT COALESCE(jsonb_agg(jsonb_build_object('takeId', e->'takeId', 'status', e->'status', 'createdAt', e->'createdAt', 'completedAt', e->'completedAt',
          'durationMs', e->'durationMs', 'modelVersion', e->'modelVersion', 'policyVersion', e->'policyVersion',
          'evidenceFrames', jsonb_array_length(${array(Prisma.sql`e->'evidence'`)}), 'error', e->'error'->'message',
          'results', (SELECT COALESCE(jsonb_agg(jsonb_build_object('face', jsonb_build_object('status', r->'face'->'status', 'score', r->'face'->'score'),
            'clothing', jsonb_build_object('status', r->'clothing'->'status', 'score', r->'clothing'->'score'))), '[]'::jsonb)
            FROM jsonb_array_elements(${array(Prisma.sql`e->'results'`)}) r))), '[]'::jsonb)
          FROM jsonb_array_elements(${array(Prisma.sql`w.state->'shotEvaluations'`)}) e) AS evaluations,
        CASE WHEN jsonb_typeof(w.state->'selectedShotVideos') = 'object' THEN w.state->'selectedShotVideos' ELSE '{}'::jsonb END AS selected
        FROM "FilmWorkspace" w WHERE jsonb_array_length(${array(Prisma.sql`w.state->'shotVideoTakes'`)}) > 0
        ORDER BY w."updatedAt" DESC, w.id DESC LIMIT 500`),
      timedAdminQuery("video-lab-jobs", () => prisma.$queryRaw<(AdminJobSource & { requestId: string })[]>`SELECT ${jobProjection}, j."requestId"
        FROM "FilmSceneJob" j JOIN "FilmWorkspace" w ON w.id = j."workspaceId"
        WHERE j.kind = 'video' AND j."snapshot"->'shotVideo' IS NOT NULL AND j."snapshot"->'shotVideo' <> 'null'::jsonb
        ORDER BY j."createdAt" DESC, j.id DESC LIMIT ${MAX_JOBS}`),
    ]);
    const workspaces: VideoLabWorkspaceSource[] = workspaceRows.map(row => ({ ...row, selected: row.selected ?? {} }));
    const jobs: VideoLabJobSource[] = jobRows.map(job => {
      const request = buildAdminOverview([job], []).requests[0];
      return { requestId: job.requestId, workspaceId: job.workspaceId, status: job.status, attempts: job.attempts, createdAt: job.createdAt, updatedAt: job.updatedAt, costUsd: request.costUsd, estimatedCostUsd: request.costEstimate?.costUsd ?? null };
    });
    return { report: buildVideoLab(workspaces, jobs), generatedAt: new Date().toISOString() };
  });
}

export async function loadVideoLab(): Promise<VideoLabReport> {
  return (await videoLabSource()).report;
}
