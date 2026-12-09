import { NextResponse } from "next/server";
import { z } from "zod";
import { requireStudioUser } from "@/lib/studio/auth";
import { loadStudio, StudioError } from "@/lib/studio/store";
import { organizeVideoEdit } from "@/lib/film/ai";

export const runtime = "nodejs";
export const maxDuration = 60;

const schema = z.object({
  sceneId: z.string().min(1).max(100),
  shotId: z.string().min(1).max(300),
  request: z.string().trim().min(3, "Describe what you would like to change.").max(1000, "Please keep your description under 1000 characters."),
}).strict();

/** Organizes a plain-language shot change into a model-ready prompt. Saves and generates nothing. */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireStudioUser();
    const { id } = await context.params;
    const input = schema.parse(await request.json());
    const loaded = await loadStudio(user.id, id);
    const edit = await organizeVideoEdit({ state: loaded.state, sceneId: input.sceneId, shotId: input.shotId, request: input.request });
    return NextResponse.json({ edit }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof z.ZodError ? error.issues[0]?.message : error instanceof StudioError ? error.message : "Your request could not be prepared right now. Please try again in a moment.";
    return NextResponse.json({ error: message }, { status: error instanceof StudioError ? error.status : error instanceof z.ZodError ? 400 : 503 });
  }
}
