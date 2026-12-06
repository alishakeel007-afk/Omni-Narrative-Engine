import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { loadStudio, StudioError } from "@/lib/studio/store";
import { trainedCharacters } from "@/lib/film/character-generation";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { data: { user } } = await (await createClient()).auth.getUser();
    if (!user) throw new StudioError("Unauthorized", 401);
    await loadStudio(user.id, (await context.params).id);
    return NextResponse.json({ characters: trainedCharacters.map(({ endpointKey: _binding, ...item }) => { void _binding; return item; }) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof StudioError ? error.message : "The trained character library could not be loaded." }, { status: error instanceof StudioError ? error.status : 500 });
  }
}
