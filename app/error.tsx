"use client";

import Link from "next/link";
import { ErrorNotice } from "@/components/ui/error-notice";

export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <main className="mx-auto max-w-xl px-5 py-20">
    <h1 className="mb-5 text-2xl font-semibold">We couldn't open this page</h1>
    <ErrorNotice message="Please try again. If the problem continues, return to your stories and open the project again.">
      <button type="button" className="guest-pill active" onClick={reset}>Try again</button>
      <Link href="/dashboard" className="guest-pill">Back to stories</Link>
    </ErrorNotice>
  </main>;
}
