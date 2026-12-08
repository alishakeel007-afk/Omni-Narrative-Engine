import { z } from "zod";

const allowance = z.number().int().min(0).max(100000).nullable();
export const accountPolicySchema = z.object({
  blocked: z.boolean(), dailyVideos: allowance, dailyImages: allowance,
  dailyStories: allowance, maxProjects: allowance,
}).strict();
export const accountMutationSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("update"), userId: z.string().uuid(), version: z.number().int().nonnegative(), name: z.string().trim().min(1).max(100), policy: accountPolicySchema }).strict(),
  z.object({ action: z.literal("delete"), userIds: z.array(z.string().uuid()).min(1).max(50), confirmation: z.literal("DELETE SELECTED USERS") }).strict(),
]);
export type AccountPolicyValues = z.infer<typeof accountPolicySchema>;
export type AccountPolicy = AccountPolicyValues & { userId: string; deletedAt: Date | null; version: number };
export type AccountUsageKind = "video" | "image" | "story";
export type AdminUserRow = {
  id: string; name: string; email: string; createdAt: string; lastSignInAt: string | null;
  blocked: boolean; deleted: boolean; protected: boolean; version: number;
  dailyVideos: number | null; dailyImages: number | null; dailyStories: number | null; maxProjects: number | null;
  today: { videos: number; images: number; stories: number }; projects: number;
};
export type AdminUserList = { users: AdminUserRow[]; page: number; hasMore: boolean; controlsEnabled: boolean };
