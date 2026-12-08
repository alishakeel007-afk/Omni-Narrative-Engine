import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { getAdminPrincipal } from "@/lib/admin/auth";
import { listAdminUsers, mutateAdminUsers } from "@/lib/admin/users";
import { StudioError } from "@/lib/studio/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;
const headers = { "Cache-Control": "private, no-store" };
function failure(error: unknown) {
  const status = error instanceof StudioError ? error.status : error instanceof ZodError ? 400 : 503;
  const message = error instanceof StudioError ? error.message : error instanceof ZodError ? "Check the account fields and try again." : "User management is unavailable. Check the account-controls migration and server logs.";
  if (status === 503) console.warn("[admin-users] request unavailable", { type: error instanceof Error ? error.name : "unknown" });
  return NextResponse.json({ error: message }, { status, headers });
}
export async function GET(request: Request) {
  try {
    const actor = await getAdminPrincipal();
    if (!actor) throw new StudioError("Administrator access is required.", 403);
    const page = Number(new URL(request.url).searchParams.get("page") ?? 1);
    if (!Number.isInteger(page) || page < 1 || page > 10000) throw new StudioError("Invalid directory page.", 400);
    return NextResponse.json(await listAdminUsers(actor.id, page), { headers });
  } catch (error) { return failure(error); }
}
export async function POST(request: Request) {
  try {
    const actor = await getAdminPrincipal();
    if (!actor) throw new StudioError("Administrator access is required.", 403);
    const origin = request.headers.get("origin");
    if (origin !== new URL(request.url).origin || !request.headers.get("content-type")?.startsWith("application/json")) throw new StudioError("Use the admin page to make account changes.", 403);
    const reader = request.body?.getReader();
    if (!reader) throw new StudioError("An account change is required.", 400);
    const chunks: Uint8Array[] = []; let size = 0;
    try {
      for (;;) { const chunk = await reader.read(); if (chunk.done) break; size += chunk.value.byteLength; if (size > 32768) throw new StudioError("The account request is too large.", 413); chunks.push(chunk.value); }
    } finally { await reader.cancel(); }
    let body: unknown;
    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new StudioError("Invalid account request.", 400); }
    return NextResponse.json(await mutateAdminUsers(actor.id, body), { headers });
  } catch (error) { return failure(error); }
}
