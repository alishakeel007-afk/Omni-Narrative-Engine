import { NextResponse } from "next/server";
import { requireStudioUser } from "@/lib/studio/auth";
import { StudioError } from "@/lib/studio/store";
import { trainedCharacterCatalog } from "@/lib/studio/trained-character-catalog";
import { listUserTrainedCharacters } from "@/lib/studio/user-trained-characters";
export const runtime = "nodejs";
export async function GET() {
  try {
    const user = await requireStudioUser();
    // The built-in characters are always listed; the user's own never block them if unavailable.
    const [builtIn, own] = await Promise.all([trainedCharacterCatalog(), listUserTrainedCharacters(user.id).catch((error: unknown) => {
      // Never hides the built-in library; the cause is logged without user data.
      console.error("[trained-characters] own characters unavailable", error instanceof Error ? error.name : "unknown");
      return [];
    })]);
    return NextResponse.json({ characters: [...own, ...builtIn] }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof StudioError ? error.message : "Character Studio is temporarily unavailable." }, { status: error instanceof StudioError ? error.status : 503 });
  }
}
