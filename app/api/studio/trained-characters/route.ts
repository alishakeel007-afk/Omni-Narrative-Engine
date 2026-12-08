import { NextResponse } from "next/server";
import { requireStudioUser } from "@/lib/studio/auth";
import { StudioError } from "@/lib/studio/store";
import { trainedCharacterCatalog } from "@/lib/studio/trained-character-catalog";
export const runtime = "nodejs";
export async function GET() {
  try {
    await requireStudioUser();
    return NextResponse.json({ characters: await trainedCharacterCatalog() }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof StudioError ? error.message : "Character Studio is temporarily unavailable." }, { status: error instanceof StudioError ? error.status : 503 });
  }
}
