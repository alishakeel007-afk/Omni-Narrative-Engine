import { createClient } from "@/lib/supabase/server";

type AdminClaims = {
  sub?: unknown;
  email?: unknown;
  app_metadata?: unknown;
};

const configuredSet = (value: string | undefined) => new Set(
  (value ?? "").split(",").map(item => item.trim().toLowerCase()).filter(Boolean),
);

function metadataRole(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const data = value as Record<string, unknown>;
  const roles = [data.role, data.roles].flatMap(item => Array.isArray(item) ? item : [item]);
  return roles.filter((item): item is string => typeof item === "string").map(item => item.toLowerCase());
}

export function adminClaimAllowed(claims: AdminClaims, env: NodeJS.ProcessEnv = process.env) {
  const userId = typeof claims.sub === "string" ? claims.sub.toLowerCase() : "";
  const email = typeof claims.email === "string" ? claims.email.toLowerCase() : "";
  const ids = configuredSet(env.STUDIO_ADMIN_USER_IDS);
  const emails = configuredSet(env.STUDIO_ADMIN_EMAILS);
  // user_metadata is self-editable in Supabase and must never grant privilege.
  const roles = metadataRole(claims.app_metadata);
  return Boolean((userId && ids.has(userId)) || (email && emails.has(email)) || roles.includes("admin"));
}

export type AdminPrincipal = { id: string; email?: string };

/** Server-only authorization for cross-workspace operational data. */
export async function getAdminPrincipal(): Promise<AdminPrincipal | null> {
  try {
    const auth = (await createClient()).auth;
    if (typeof auth.getClaims === "function") {
      const { data, error } = await auth.getClaims();
      const claims = data?.claims as AdminClaims | undefined;
      if (!error && claims?.sub && adminClaimAllowed(claims)) {
        return { id: String(claims.sub), ...(typeof claims.email === "string" ? { email: claims.email } : {}) };
      }
      return null;
    }
    const { data, error } = await auth.getUser();
    if (error || !data.user) return null;
    const claims: AdminClaims = {
      sub: data.user.id,
      email: data.user.email,
      app_metadata: data.user.app_metadata,
    };
    return adminClaimAllowed(claims) ? { id: data.user.id, email: data.user.email } : null;
  } catch {
    return null;
  }
}

