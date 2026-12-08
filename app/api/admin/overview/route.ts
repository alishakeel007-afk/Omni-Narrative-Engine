import { NextResponse } from "next/server";
import { getAdminPrincipal } from "@/lib/admin/auth";
import { loadAdminSection, type AdminSection } from "@/lib/admin/collection";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const admin = await getAdminPrincipal();
  if (!admin) return NextResponse.json({ error: "Administrator access is required." }, { status: 403, headers: { "Cache-Control": "private, no-store" } });
  const section = new URL(request.url).searchParams.get("section") ?? "generation";
  if (!["generation", "production", "usage"].includes(section)) return NextResponse.json({ error: "Unknown dashboard section." }, { status: 400, headers: { "Cache-Control": "private, no-store" } });
  try {
    return NextResponse.json(await loadAdminSection(section as AdminSection), { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("[admin-overview] collection failed", { errorType: error instanceof Error ? error.name : "unknown" });
    return NextResponse.json({ error: "These metrics could not be loaded. Other dashboard sections are still available. Try again shortly." }, { status: 503, headers: { "Cache-Control": "private, no-store" } });
  }
}
