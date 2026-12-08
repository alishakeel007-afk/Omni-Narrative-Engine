"use client";

export default function AdminError({ reset }: { reset: () => void }) {
  return <main style={{ maxWidth: 1280, margin: "0 auto", padding: "48px 24px" }}><h1>Dashboard unavailable</h1><p role="alert">The dashboard could not be loaded. Your account and stories have not been changed.</p><button type="button" onClick={reset}>Try again</button></main>;
}
