import { NextResponse } from "next/server";
import { getAdminPrincipal } from "@/lib/admin/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const admin = await getAdminPrincipal();
  return NextResponse.json({ admin: Boolean(admin) }, { headers: { "Cache-Control": "private, no-store" } });
}

