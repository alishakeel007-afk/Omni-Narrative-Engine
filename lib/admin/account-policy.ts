import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { StudioError } from "@/lib/studio/errors";
import type { AccountPolicy, AccountUsageKind } from "./account-contract";

type Database = Pick<Prisma.TransactionClient, "$queryRaw" | "$executeRaw" | "filmWorkspace">;
export const accountControlsEnabled = () => process.env.STUDIO_ACCOUNT_CONTROLS_ENABLED === "true";
export const defaultAccountPolicy = (userId: string): AccountPolicy => ({ userId, blocked: false, deletedAt: null, dailyVideos: null, dailyImages: null, dailyStories: null, maxProjects: null, version: 0 });

export async function readAccountPolicy(userId: string, db?: Database) {
  const client = db ?? (await import("@/lib/prisma")).prisma;
  const rows = await client.$queryRaw<AccountPolicy[]>`SELECT * FROM "FilmAccountPolicy" WHERE "userId" = ${userId}`;
  return rows[0] ?? defaultAccountPolicy(userId);
}

export async function lockAccount(userId: string, db: Database) {
  await db.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`account:${userId}`}, 0))::text`;
}

export async function assertAccountActive(userId: string, db?: Database) {
  if (!accountControlsEnabled() || userId.startsWith("guest:")) return;
  const policy = await readAccountPolicy(userId, db);
  if (policy.deletedAt) throw new StudioError("This account has been removed. Contact the administrator.", 403);
  if (policy.blocked) throw new StudioError("This account is blocked. Contact the administrator.", 403);
}

/** UTC day boundaries are shared by the dashboard and admission checks. */
export function usageDay(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/** Call inside the enqueue transaction. Rollback also rolls back the allowance. */
export async function admitAccountUsage(db: Database, userId: string, kind: AccountUsageKind, requestKey: string) {
  if (!accountControlsEnabled() || userId.startsWith("guest:")) return;
  await lockAccount(userId, db);
  await assertAccountActive(userId, db);
  const existing = await db.$queryRaw<{ id: string }[]>`SELECT "id" FROM "FilmAccountUsage" WHERE "userId" = ${userId} AND "kind" = ${kind} AND "requestKey" = ${requestKey}`;
  if (existing.length) return;
  const policy = await readAccountPolicy(userId, db);
  const limit = kind === "video" ? policy.dailyVideos : kind === "image" ? policy.dailyImages : policy.dailyStories;
  const day = usageDay();
  // Legacy queue records also count, without counting a metered job twice.
  const counts = await db.$queryRaw<{ count: bigint }[]>`
    SELECT (
      (SELECT count(*) FROM "FilmAccountUsage" WHERE "userId" = ${userId} AND "kind" = ${kind} AND "createdAt" >= ${day}) +
      (SELECT count(*) FROM "FilmSceneJob" j WHERE j."userId" = ${userId} AND j."kind" = ${kind} AND j."createdAt" >= ${day}
        AND NOT EXISTS (SELECT 1 FROM "FilmAccountUsage" u WHERE u."userId" = j."userId" AND u."kind" = j."kind" AND u."requestKey" = 'job:' || j."workspaceId" || ':' || j."requestId"))
    ) AS count`;
  if (limit !== null && Number(counts[0]?.count ?? 0) >= limit) throw new StudioError(`Your daily ${kind} allowance has been reached. It resets at 00:00 UTC.`, 429);
  await db.$executeRaw`INSERT INTO "FilmAccountUsage" ("id", "userId", "kind", "requestKey") VALUES (${randomUUID()}, ${userId}, ${kind}, ${requestKey})`;
}

export async function reserveAccountUsage(userId: string, kind: AccountUsageKind, requestKey: string) {
  if (!accountControlsEnabled()) return;
  const { prisma } = await import("@/lib/prisma");
  await prisma.$transaction(tx => admitAccountUsage(tx, userId, kind, requestKey), { timeout: 30000, maxWait: 10000 });
}

export async function assertProjectAllowance(db: Database, userId: string) {
  if (!accountControlsEnabled() || userId.startsWith("guest:")) return;
  await lockAccount(userId, db);
  await assertAccountActive(userId, db);
  const policy = await readAccountPolicy(userId, db);
  if (policy.maxProjects !== null && await db.filmWorkspace.count({ where: { userId } }) >= policy.maxProjects) {
    throw new StudioError("Your saved project limit has been reached. Contact the administrator.", 429);
  }
}
