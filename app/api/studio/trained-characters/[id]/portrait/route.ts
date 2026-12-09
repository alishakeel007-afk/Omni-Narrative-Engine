import { requireStudioUser } from "@/lib/studio/auth";
import { readTrainedPortrait } from "@/lib/studio/trained-character-reference";
import { StudioError } from "@/lib/studio/store";
export const runtime = "nodejs";
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireStudioUser();
    const bytes = await readTrainedPortrait((await context.params).id);
    return new Response(new Uint8Array(bytes), { headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=3600, stale-while-revalidate=86400", "X-Content-Type-Options": "nosniff" } });
  } catch (error) {
    return Response.json({ error: "Character portrait unavailable." }, { status: error instanceof StudioError ? error.status : 503 });
  }
}
