"use client";

import { AlertCircle, X } from "lucide-react";
import type { ReactNode, Ref } from "react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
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
  const [dismissed, setDismissed] = useState(false);
  const [region, setRegion] = useState<HTMLElement | null>(null);
  useEffect(() => setDismissed(false), [message]);
  useEffect(() => {
    let target = document.getElementById("error-toast-region");
    if (!target) {
      target = document.createElement("div");
      target.id = "error-toast-region";
      target.className = "error-toast-region";
      target.setAttribute("aria-label", "Notifications");
      document.body.appendChild(target);
    }
    setRegion(target);
  }, []);
  if (!message || dismissed || !region) return null;
  const signIn = needsSignIn(message);
  return createPortal(<div id={id} ref={ref} role="alert" aria-atomic="true" className={`error-notice ${className}`}>
    <AlertCircle size={20} aria-hidden="true" />
    <div className="error-notice-content">
      <p className="error-notice-title">{signIn ? "Sign in to continue" : title}</p>
      <p>{signIn ? AUTH_REQUIRED_MESSAGE : userFacingError(message)}</p>
      {signIn || children ? <div className="error-notice-actions">{signIn ? <SessionRecoveryLink /> : null}{children}</div> : null}
    </div>
    <button type="button" className="error-notice-close" aria-label="Dismiss error" onClick={() => setDismissed(true)}><X size={18} aria-hidden /></button>
  </div>, region);
}
