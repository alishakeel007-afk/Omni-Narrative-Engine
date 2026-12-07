import { NextResponse } from "next/server";
import { getAdminPrincipal } from "@/lib/admin/auth";
import { loadAdminOverview } from "@/lib/admin/metrics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const admin = await getAdminPrincipal();
  if (!admin) return NextResponse.json({ error: "Administrator access is required." }, { status: 403, headers: { "Cache-Control": "private, no-store" } });
  try {
    return NextResponse.json(await loadAdminOverview(), { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("[admin-overview] collection failed", { errorType: error instanceof Error ? error.name : "unknown" });
    return NextResponse.json({ error: "Operational metrics are temporarily unavailable." }, { status: 503, headers: { "Cache-Control": "private, no-store" } });
  }
}

