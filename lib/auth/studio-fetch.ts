import { createClient } from "@/lib/supabase/client";
import { AUTH_UNAVAILABLE_MESSAGE, authFailureKind } from "./session-errors";

let sessionGeneration = 0;
let refreshing: Promise<"refreshed" | "expired" | "unavailable"> | null = null;

function refreshSession() {
  if (!refreshing) {
    refreshing = (async () => {
      try {
        const { data, error } = await createClient().auth.refreshSession();
        if (data.session && !error) { sessionGeneration++; return "refreshed" as const; }
        return authFailureKind(error);
      } catch (error) {
        return authFailureKind(error);
      }
    })().finally(() => { refreshing = null; });
  }
  return refreshing;
}

/** Retry only an auth rejection, which every studio route issues before work.
 * Never replay a timeout, service failure, or an ambiguous paid submission. */
export async function studioFetch(input: string, init?: RequestInit): Promise<Response> {
  if (!/^\/api\/studio(?:\/|\?|$)/.test(input)) throw new Error("studioFetch requires a local studio API path.");
  const generation = sessionGeneration;
  const options = { ...init, credentials: "same-origin" as const };
  const response = await fetch(input, options);
  if (response.status !== 401 || /^\/api\/studio\/guest(?:\/preview)?(?:\?|$)/.test(input) || init?.signal?.aborted) return response;
  const result = sessionGeneration !== generation ? "refreshed" : await refreshSession();
  if (init?.signal?.aborted) return response;
  if (result === "unavailable") return Response.json({ error: AUTH_UNAVAILABLE_MESSAGE }, { status: 503 });
  if (result !== "refreshed") return response;
  return fetch(input, options);
}
