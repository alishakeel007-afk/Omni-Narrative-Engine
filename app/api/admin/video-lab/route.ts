import { NextResponse } from "next/server";
import { getAdminPrincipal } from "@/lib/admin/auth";
import { loadVideoLab } from "@/lib/admin/collection";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "private, no-store" };

/** Administrator-only, content-free evaluation data for generated shot videos. */
export async function GET() {
  const admin = await getAdminPrincipal();
  if (!admin) return NextResponse.json({ error: "Administrator access is required." }, { status: 403, headers });
  try {
    return NextResponse.json(await loadVideoLab(), { headers });
  } catch (error) {
    console.error("[admin-video-lab] collection failed", { errorType: error instanceof Error ? error.name : "unknown" });
    return NextResponse.json({ error: "The evaluation data could not be loaded. Other dashboard sections are still available. Try again shortly." }, { status: 503, headers });
  }
}
