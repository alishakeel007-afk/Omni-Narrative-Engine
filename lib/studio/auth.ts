import { createClient } from "@/lib/supabase/server";
import { StudioError } from "./store";
import { AUTH_REQUIRED_MESSAGE, AUTH_UNAVAILABLE_MESSAGE, authFailureKind } from "@/lib/auth/session-errors";
import { assertAccountActive } from "@/lib/admin/account-policy";

/** Authenticate before reading, saving, or starting any paid work. */
export async function requireStudioUser() {
  let failure: unknown;
  try {
    // Verify the signed, unexpired access token with Supabase's cached public
    // keys. getUser() makes a remote Auth request on every edit/poll, even when
    // the browser already holds a valid session. getClaims() still refreshes
    // expired sessions and securely falls back to Auth for legacy signing keys.
    const auth = (await createClient()).auth;
    if (typeof auth.getClaims === "function") {
      const { data, error } = await auth.getClaims();
      if (data?.claims.sub && !error) { await assertAccountActive(data.claims.sub); return { id: data.claims.sub }; }
      failure = error;
    } else {
      // Older clients can still verify a session with the Auth server. Never
      // substitute getSession(), which does not independently verify identity.
      const { data, error } = await auth.getUser();
      if (data?.user && !error) { await assertAccountActive(data.user.id); return { id: data.user.id }; }
      failure = error;
    }
  } catch (error) {
    if (error instanceof StudioError) throw error;
    failure = error;
  }
  if (authFailureKind(failure) === "expired") throw new StudioError(AUTH_REQUIRED_MESSAGE, 401);
  // Safe diagnostics distinguish an outage from an ended session, without tokens,
  // cookies, user details, or an upstream message that might contain credentials.
  const details = failure as { status?: unknown; code?: unknown; name?: unknown } | undefined;
  console.warn("[studio-auth] Sign-in verification unavailable", {
    status: typeof details?.status === "number" ? details.status : undefined,
    code: typeof details?.code === "string" && /^[a-z_]{1,60}$/.test(details.code) ? details.code : undefined,
    kind: typeof details?.name === "string" && ["AuthRetryableFetchError", "TypeError", "TimeoutError", "AbortError"].includes(details.name) ? details.name : "AuthError",
  });
  throw new StudioError(AUTH_UNAVAILABLE_MESSAGE, 503);
}
