/** Translate service failures at the UI boundary while keeping useful validation. */
export function userFacingError(error: unknown, fallback = "We couldn't complete that request. Please try again."): string {
  const message = typeof error === "string" ? error : error && typeof error === "object" && "message" in error && typeof error.message === "string" ? error.message : "";
  if (!message.trim()) return fallback;
  if (/\b(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?::\d+)?\b/i.test(message))
    return "The service is temporarily unavailable. Please try again. If it continues, contact support.";
  if (/^forbidden[.!]?$/i.test(message.trim()))
    return "You don't have access to this item. Return to your stories and choose another.";
  if (/^(unauthorized|jwt expired|invalid jwt|auth session missing!?|session expired)[.!]?$/i.test(message.trim()))
    return "Your session has ended. Sign in again to continue.";
  if (/failed to fetch|fetch failed|network(error| request failed)|load failed|err_network|econnrefused|enotfound/i.test(message))
    return "We couldn't connect. Check your internet connection and try again.";
  if (/aborterror|timeouterror|the (operation|signal) (was|is) aborted/i.test(message))
    return "This is taking longer than expected. Please try again in a moment.";
  // Keep recovery instructions for paid jobs: retrying must recover the same request.
  if (/video worker did not (confirm|respond)|video worker (request failed|returned no job ID)/i.test(message))
    return "We couldn't confirm the video's progress. Use Retry on this scene to resume the same request.";
  if (/check the database connection|prisma|database (connection|server)|sqlstate|P10\d\d|P20\d\d/i.test(message))
    return "We couldn't reach your saved projects. Please try again in a moment.";
  if (/not configured|configure [A-Z_]+|[A-Z][A-Z0-9]*_[A-Z0-9_]+|API (key|token)|Workers AI permission|use HTTPS for the video worker/i.test(message))
    return "This feature is temporarily unavailable. Please try again later. If it keeps happening, contact support.";
  if (/unexpected token|unexpected end|invalid (json|input|type)|expected .*received|^too (big|small):|ZodError|TypeError|SyntaxError|ReferenceError|stack trace|\bat \S+ \(.+:\d+:\d+\)|<!doctype|<html|https?:\/\/|"code"\s*:|"path"\s*:|"issues"\s*:/i.test(message) || message.length > 600)
    return fallback;
  if (/^internal server error[.!]?$/i.test(message)) return fallback;
  if (/^(reference|project|workspace|scene) not found[.!]?$/i.test(message.trim()))
    return "This item is no longer available. Refresh the page and choose another.";
  return message.trim().replace(/^(both Omni AI providers are|Omni's AI provider is) rate-limited/i, "Omni is busy");
}

/** Auth SDK messages are not written for end users; never display unknown ones. */
export function authErrorMessage(error: unknown, fallback: string): string {
  const value = error && typeof error === "object" ? error as { code?: string; message?: string; status?: number } : {};
  const code = typeof value.code === "string" ? value.code : "";
  const message = typeof value.message === "string" ? value.message : "";
  if (code === "invalid_credentials" || /invalid login credentials/i.test(message))
    return "The email or password doesn't match. Check both and try again, or reset your password.";
  if (code === "email_not_confirmed" || /email not confirmed/i.test(message))
    return "Please verify your email first. Open the confirmation link in your inbox, then sign in.";
  if (["user_already_exists", "email_exists"].includes(code) || /already (registered|exists)/i.test(message))
    return "An account already uses this email. Sign in or reset your password to continue.";
  if (code === "same_password" || /different from the old password/i.test(message))
    return "Choose a password you haven't used before.";
  if (code === "weak_password")
    return "Use at least 8 characters with uppercase and lowercase letters, a number, and a symbol.";
  if (["otp_expired", "flow_state_expired", "flow_state_not_found"].includes(code) || /expired|invalid.*(link|token)/i.test(message))
    return "This link has expired or was already used. Request a new link and open the latest email.";
  if (["session_not_found", "refresh_token_not_found", "refresh_token_already_used"].includes(code) || /auth session missing/i.test(message))
    return "Your session has ended. Sign in again, or request a new password reset link.";
  if (value.status === 429 || /rate.?limit|too many requests|over_.*rate_limit|after \d+ seconds/i.test(`${code} ${message}`))
    return "Too many attempts in a short time. Wait a minute, then try again.";
  if (/email_address_invalid|validation_failed/.test(code)) return "Check your email address and try again.";
  const friendly = userFacingError(error, fallback);
  return friendly !== message.trim() ? friendly : fallback;
}
