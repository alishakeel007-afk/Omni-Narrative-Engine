import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { StudioError } from "@/lib/studio/store";
import { executeShotEvaluation } from "@/lib/studio/shot-evaluation";
import { assertAccountActive } from "@/lib/admin/account-policy";

export const runtime = "nodejs";
export const maxDuration = 180;
const schema = z.object({ takeId: z.string().min(1).max(100), expectedRevision: z.number().int().nonnegative() }).strict();
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { data: { user } } = await (await createClient()).auth.getUser();
    if (!user) throw new StudioError("Unauthorized", 401);
    await assertAccountActive(user.id);
    const input = schema.parse(await request.json());
    return NextResponse.json(await executeShotEvaluation(user.id, (await context.params).id, input.takeId, input.expectedRevision));
  } catch (error) {
    return NextResponse.json({ error: error instanceof StudioError ? error.message : error instanceof z.ZodError ? "Invalid evaluation request." : "Evaluation could not be started." }, { status: error instanceof StudioError ? error.status : error instanceof z.ZodError ? 400 : 500 });
  }
}
