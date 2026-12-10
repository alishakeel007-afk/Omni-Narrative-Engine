import { requireStudioUser } from "@/lib/studio/auth";
import { readTrainedPortrait } from "@/lib/studio/trained-character-reference";
import { StudioError } from "@/lib/studio/store";
import { isUserTrainedId, readUserTrainedPortrait } from "@/lib/studio/user-trained-characters";
export const runtime = "nodejs";
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireStudioUser();
    const { id } = await context.params;
    if (isUserTrainedId(id)) {
      const portrait = await readUserTrainedPortrait(user.id, id);
      return new Response(new Uint8Array(portrait.bytes), { headers: { "Content-Type": portrait.contentType, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
    }
    const bytes = await readTrainedPortrait(id);
    return new Response(new Uint8Array(bytes), { headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=3600, stale-while-revalidate=86400", "X-Content-Type-Options": "nosniff" } });
  } catch (error) {
    return Response.json({ error: "Character portrait unavailable." }, { status: error instanceof StudioError ? error.status : 503 });
  }
}
