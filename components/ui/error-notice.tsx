"use client";

import { AlertCircle } from "lucide-react";
import type { ReactNode, Ref } from "react";
import { userFacingError } from "@/lib/user-facing-error";
import { AUTH_REQUIRED_MESSAGE, needsSignIn } from "@/lib/auth/session-errors";
import { SessionRecoveryLink } from "./session-recovery-link";

export function ErrorNotice({ message, title = "Something needs attention", children, className = "", id, ref }: {
  message: string;
  title?: string;
  children?: ReactNode;
  className?: string;
  id?: string;
  ref?: Ref<HTMLDivElement>;
}) {
  if (!message) return null;
  const signIn = needsSignIn(message);
  return <div id={id} ref={ref} role="alert" aria-atomic="true" className={`error-notice ${className}`}>
    <AlertCircle size={20} aria-hidden="true" />
    <div className="error-notice-content">
      <p className="error-notice-title">{signIn ? "Sign in to continue" : title}</p>
      <p>{signIn ? AUTH_REQUIRED_MESSAGE : userFacingError(message)}</p>
      {signIn || children ? <div className="error-notice-actions">{signIn ? <SessionRecoveryLink /> : null}{children}</div> : null}
    </div>
  </div>;
}
