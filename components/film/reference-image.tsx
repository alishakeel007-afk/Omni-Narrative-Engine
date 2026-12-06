"use client";

import { useState } from "react";

/** References remain private and are always loaded through the owner-scoped route. */
export function ReferenceImage({ projectId, referenceId, alt, className }: { projectId: string; referenceId: string; alt: string; className?: string }) {
  const [failedSource, setFailedSource] = useState("");
  const src = `/api/studio/${encodeURIComponent(projectId)}/reference?referenceId=${encodeURIComponent(referenceId)}`;
  if (failedSource === src) return <span className={`reference-image-fallback ${className ?? ""}`} role="img" aria-label="Reference image unavailable. Check your session and connection, then refresh." title="Reference image unavailable. Check your session and connection, then refresh. Contact support if it remains unavailable.">Reference unavailable. Refresh or sign in.</span>;
  return <img src={src} alt={alt} className={className} onError={() => setFailedSource(src)} />;
}
