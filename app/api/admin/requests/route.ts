import { NextResponse } from "next/server";
import { getAdminPrincipal } from "@/lib/admin/auth";
import { loadAdminRequests, loadAdminRequestDetail } from "@/lib/admin/collection";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  if (!await getAdminPrincipal()) return NextResponse.json({ error: "Administrator access is required." }, { status: 403, headers });
  const params = new URL(request.url).searchParams;
  const id = params.get("id");
  const page = Number(params.get("page") ?? 1);
  const query = params.get("q")?.trim() ?? "";
  const filter = params.get("filter") ?? "all";
  if ((id !== null && !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) || !Number.isSafeInteger(page) || page < 1 || page > 10000 || query.length > 200 || !["all", "generation", "failures"].includes(filter)) {
    return NextResponse.json({ error: "Invalid request history parameters." }, { status: 400, headers });
  }
  try {
    if (id) {
      const detail = await loadAdminRequestDetail(id);
      return NextResponse.json(detail ?? { error: "Request not found." }, { status: detail ? 200 : 404, headers });
    }
    return NextResponse.json(await loadAdminRequests(page, query, filter as "all" | "generation" | "failures"), { headers });
  } catch {
    return NextResponse.json({ error: "Request history is temporarily unavailable. Try again shortly." }, { status: 503, headers });
  }
}
