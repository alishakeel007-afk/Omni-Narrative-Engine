/** Original, decorative filmmaking diagrams; never presented as generated media. */
export function FrameDiagram({ framing = "wide" }: { framing?: "wide" | "medium" | "close" | "over" }) {
  const scale = framing === "wide" ? .55 : framing === "medium" ? .82 : 1.35;
  return <svg viewBox="0 0 160 96" role="img" aria-label={`${framing} framing illustration`}>
    <rect width="160" height="96" rx="8" fill="#20342b"/><path d="M8 20V8h12M140 8h12v12M8 76v12h12m120 0h12V76" fill="none" stroke="#b8e78a" strokeWidth="2"/>
    <path d="M10 75 Q45 48 76 70 T150 64 V88H10Z" fill="#3e5945"/>
    <g transform={`translate(80 69) scale(${scale})`} fill="#d6e5cc"><circle cy="-24" r="10"/><path d="M-20 21V5c0-11 8-18 20-18S20-6 20 5v16Z"/></g>
    {framing === "over" && <path d="M0 96V55c5-12 16-19 28-17 12 1 21 9 22 20-2 5-4 9-8 12 12 3 20 13 22 26Z" fill="#101e19"/>}
  </svg>;
}

export function LightingDiagram({ kind }: { kind: string }) {
  return <svg viewBox="0 0 120 72" aria-hidden="true"><rect width="120" height="72" rx="7" fill={kind === "Natural" ? "#536d50" : kind === "Soft cinematic" ? "#405749" : "#172820"}/><circle cx={kind === "Dramatic" ? 96 : 23} cy="17" r={kind === "Soft cinematic" ? 13 : 8} fill="#e4f3c7" opacity={kind === "Low-key" ? .4 : .85}/><path d={kind === "Dramatic" ? "M96 20 55 67H108Z" : "M23 20 5 67H76Z"} fill="#e7f6c7" opacity={kind === "Low-key" ? .09 : .2}/><circle cx="65" cy="34" r="9" fill="#c8d8c0"/><path d="M46 72V60c0-11 8-18 19-18s19 7 19 18v12" fill="#b2c8ad"/></svg>;
}

export function PortraitPlaceholder() {
  return <svg viewBox="0 0 160 200" aria-label="Decorative portrait placeholder"><rect width="160" height="200" fill="#d8e4d2"/><circle cx="80" cy="66" r="30" fill="#95aa8e"/><path d="M23 200v-25c0-39 21-65 57-65s57 26 57 65v25" fill="#95aa8e"/><path d="M16 20h18M16 20v18m110-18h18m0 0v18" stroke="#f6faf2" strokeWidth="3" fill="none"/></svg>;
}
