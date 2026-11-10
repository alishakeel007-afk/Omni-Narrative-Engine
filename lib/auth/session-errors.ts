export const AUTH_REQUIRED_MESSAGE = "Please sign in again to continue. Keep this page open so your unsaved edits stay here. After signing in, return here and try again.";
export const AUTH_UNAVAILABLE_MESSAGE = "We couldn't check your sign-in right now. Please try again in a moment.";

/** A failed Auth service request is not evidence that the user signed out. */
export function authFailureKind(error: unknown): "expired" | "unavailable" {
  if (!error) return "expired";
  const value = error as { code?: unknown; name?: unknown; status?: unknown; message?: unknown };
  if (value.code === "invalid_api_key" || typeof value.message === "string" && /invalid api key/i.test(value.message)) return "unavailable";
  if (typeof value.status === "number" && (value.status === 0 || value.status === 429 || value.status >= 500)) return "unavailable";
  if (value.name === "AuthSessionMissingError" || value.name === "AuthInvalidJwtError") return "expired";
  if (typeof value.code === "string" && ["bad_jwt", "session_not_found", "refresh_token_not_found", "refresh_token_already_used", "invalid_refresh_token", "user_not_found"].includes(value.code)) return "expired";
  if (value.status === 401 || value.status === 403) return "expired";
  return "unavailable";
}

export function needsSignIn(message: string) {
  return message === AUTH_REQUIRED_MESSAGE || /^(unauthorized[.!]?|your session has ended\.|please sign in again|sign in to continue\.)/i.test(message.trim());
}
