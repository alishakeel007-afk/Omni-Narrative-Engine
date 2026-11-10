"use client";

import { AlertCircle, X } from "lucide-react";
import { userFacingError } from "@/lib/user-facing-error";
import { AUTH_REQUIRED_MESSAGE, needsSignIn } from "@/lib/auth/session-errors";
import { SessionRecoveryLink } from "./session-recovery-link";

/** Keep errors visible even when their action is far below the page header. */
export function ActionErrorToast({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  if (!message) return null;
  const signIn = needsSignIn(message);
  return <div role="alert" aria-atomic="true" className="action-error-toast">
    <AlertCircle size={18} aria-hidden />
    <div className="error-notice-content"><p className="error-notice-title">{signIn ? "Sign in to continue" : "Something needs attention"}</p><p>{signIn ? AUTH_REQUIRED_MESSAGE : userFacingError(message)}</p>{signIn ? <div className="error-notice-actions"><SessionRecoveryLink /></div> : null}</div>
    <button type="button" aria-label="Dismiss error" onClick={onDismiss}><X size={18} aria-hidden /></button>
  </div>;
}
