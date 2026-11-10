"use client";

import { useEffect, useState } from "react";
import { getSafeRedirectPath } from "@/lib/auth-redirect";

/** Keep the editor mounted, including unsaved fields, while signing in. */
export function SessionRecoveryLink() {
  const [href, setHref] = useState("/auth");
  useEffect(() => {
    const next = getSafeRedirectPath(`${window.location.pathname}${window.location.search}${window.location.hash}`);
    setHref(`/auth?next=${encodeURIComponent(next)}`);
  }, []);
  return <a className="guest-pill" href={href} target="_blank" rel="noopener noreferrer">Sign in again (new tab)</a>;
}
