import { createClient, type User } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { StudioError } from "@/lib/studio/store";
import { adminClaimAllowed } from "./auth";
import { accountControlsEnabled, assertAccountActive, defaultAccountPolicy, lockAccount, readAccountPolicy, usageDay } from "./account-policy";
import { accountMutationSchema, type AccountPolicy, type AdminUserList } from "./account-contract";

function authAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key || key === "your_supabase_service_role_key") throw new StudioError("User management needs the server's Supabase service key.", 503);
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: (url, options) => fetch(url, { ...options, signal: AbortSignal.timeout(15000) }) } }).auth.admin;
}

function protectedUser(user: User, actorId: string) {
  return user.id === actorId || adminClaimAllowed({ sub: user.id, email: user.email, app_metadata: user.app_metadata });
}

export async function listAdminUsers(actorId: string, page: number): Promise<AdminUserList> {
  const { data, error } = await authAdmin().listUsers({ page, perPage: 50 });
  if (error) throw new StudioError("The user directory could not be loaded. Check Supabase Auth availability.", 503);
  const enabled = accountControlsEnabled();
  const ids = data.users.map(user => user.id);
  const day = usageDay();
  const [policies, projects, usage] = await Promise.all([
    enabled && ids.length ? prisma.$queryRaw<AccountPolicy[]>`SELECT * FROM "FilmAccountPolicy" WHERE "userId" = ANY(${ids}::text[])` : Promise.resolve([]),
    prisma.filmWorkspace.groupBy({ by: ["userId"], where: { userId: { in: ids } }, _count: { _all: true } }),
    enabled && ids.length ? prisma.$queryRaw<{ userId: string; kind: string; count: bigint }[]>`
      SELECT "userId", "kind", count(*) AS count FROM (
        SELECT "userId", "kind" FROM "FilmAccountUsage" WHERE "userId" = ANY(${ids}::text[]) AND "createdAt" >= ${day}
        UNION ALL
        SELECT j."userId", j."kind" FROM "FilmSceneJob" j WHERE j."userId" = ANY(${ids}::text[]) AND j."createdAt" >= ${day}
          AND NOT EXISTS (SELECT 1 FROM "FilmAccountUsage" u WHERE u."userId" = j."userId" AND u."kind" = j."kind" AND u."requestKey" = 'job:' || j."workspaceId" || ':' || j."requestId")
      ) events GROUP BY "userId", "kind"` : Promise.resolve([]),
  ]);
  return { page, hasMore: !!data.nextPage, controlsEnabled: enabled, users: data.users.map(user => {
    const policy = policies.find(item => item.userId === user.id) ?? defaultAccountPolicy(user.id);
    const count = (kind: string) => Number(usage.find(item => item.userId === user.id && item.kind === kind)?.count ?? 0);
    return { id: user.id, email: user.email ?? "No email", name: typeof user.user_metadata?.full_name === "string" ? user.user_metadata.full_name : "Unnamed user",
      createdAt: user.created_at, lastSignInAt: user.last_sign_in_at ?? null, blocked: policy.blocked, deleted: !!policy.deletedAt,
      protected: protectedUser(user, actorId), version: policy.version, dailyVideos: policy.dailyVideos, dailyImages: policy.dailyImages, dailyStories: policy.dailyStories, maxProjects: policy.maxProjects,
      today: { videos: count("video"), images: count("image"), stories: count("story") }, projects: projects.find(item => item.userId === user.id)?._count._all ?? 0 };
  }) };
}

export async function mutateAdminUsers(actorId: string, input: unknown) {
  const body = accountMutationSchema.parse(input);
  if (!accountControlsEnabled()) throw new StudioError("Apply the account-controls migration and enable STUDIO_ACCOUNT_CONTROLS_ENABLED before editing users.", 503);
  await assertAccountActive(actorId);
  const admin = authAdmin();
  if (body.action === "update") {
    const { data, error } = await admin.getUserById(body.userId);
    if (error || !data.user) throw new StudioError("This user could not be found.", 404);
    if (protectedUser(data.user, actorId)) throw new StudioError("Administrator accounts are protected from these controls.", 403);
    await prisma.$transaction(async tx => {
      await lockAccount(body.userId, tx);
      const previous = await readAccountPolicy(body.userId, tx);
      if (previous.version !== body.version || previous.deletedAt) throw new StudioError("This account changed. Refresh the user list before saving.", 409);
      const p = body.policy;
      await tx.$executeRaw`INSERT INTO "FilmAccountPolicy" ("userId", "blocked", "dailyVideos", "dailyImages", "dailyStories", "maxProjects", "version", "updatedAt")
        VALUES (${body.userId}, ${p.blocked}, ${p.dailyVideos}, ${p.dailyImages}, ${p.dailyStories}, ${p.maxProjects}, 1, CURRENT_TIMESTAMP)
        ON CONFLICT ("userId") DO UPDATE SET "blocked" = EXCLUDED."blocked", "dailyVideos" = EXCLUDED."dailyVideos", "dailyImages" = EXCLUDED."dailyImages", "dailyStories" = EXCLUDED."dailyStories", "maxProjects" = EXCLUDED."maxProjects", "version" = "FilmAccountPolicy"."version" + 1, "updatedAt" = CURRENT_TIMESTAMP`;
      await tx.$executeRaw`INSERT INTO "FilmAdminAudit" ("id", "actorId", "userId", "action", "details") VALUES (${randomUUID()}, ${actorId}, ${body.userId}, 'policy_updated', ${JSON.stringify({ before: previous, after: p })}::jsonb)`;
    });
    const result = await admin.updateUserById(body.userId, { user_metadata: { full_name: body.name }, ban_duration: body.policy.blocked ? "876000h" : "none" });
    if (result.error) return { message: "Studio access and limits were saved. The Auth profile update was not confirmed. Refresh before trying again.", partial: true };
    return { message: "Account updated.", partial: false };
  }
  // Each account is checked again on the server. A partial failure stays visible.
  const results: { userId: string; deleted: boolean; error?: string }[] = [];
  for (const userId of body.userIds) {
    try {
      const { data, error } = await admin.getUserById(userId);
      if (error || !data.user) throw new StudioError("Account unavailable. Refresh before trying again.", 404);
      if (protectedUser(data.user, actorId)) throw new StudioError("Administrator accounts are protected.", 403);
      await prisma.$transaction(async tx => {
        await lockAccount(userId, tx);
        await tx.$executeRaw`INSERT INTO "FilmAccountPolicy" ("userId", "blocked", "deletedAt", "version") VALUES (${userId}, true, CURRENT_TIMESTAMP, 1)
          ON CONFLICT ("userId") DO UPDATE SET "blocked" = true, "deletedAt" = CURRENT_TIMESTAMP, "version" = "FilmAccountPolicy"."version" + 1, "updatedAt" = CURRENT_TIMESTAMP`;
        await tx.$executeRaw`INSERT INTO "FilmAdminAudit" ("id", "actorId", "userId", "action", "details") VALUES (${randomUUID()}, ${actorId}, ${userId}, 'account_deletion_requested', '{"historyPreserved":true}'::jsonb)`;
      });
      const removed = await admin.deleteUser(userId, true);
      if (removed.error) throw new StudioError("App access is disabled. Auth deletion was not confirmed; review the account before retrying.", 502);
      await prisma.$executeRaw`INSERT INTO "FilmAdminAudit" ("id", "actorId", "userId", "action", "details") VALUES (${randomUUID()}, ${actorId}, ${userId}, 'account_deleted', '{"historyPreserved":true}'::jsonb)`;
      results.push({ userId, deleted: true });
    } catch (error) {
      results.push({ userId, deleted: false, error: error instanceof StudioError ? error.message : "The operation could not be confirmed. Refresh and review this account." });
    }
  }
  return { results, message: `${results.filter(item => item.deleted).length} accounts removed. Stories and media were retained.` };
}
