import { NextResponse } from "next/server";
import { requireStudioUser } from "@/lib/studio/auth";
import { prisma } from "@/lib/prisma";
import { createStudio, StudioError } from "@/lib/studio/store";
import { nativeVideoEnabled } from "@/lib/studio/ltx";
export const runtime = "nodejs";
export async function GET() {
  try {
    const user = await requireStudioUser();
    const projects = await prisma.filmWorkspace.findMany({
      where: { userId: user.id },
      select: { id: true, title: true, updatedAt: true },
      orderBy: { updatedAt: "desc" },
      take: 100,
    });
    return NextResponse.json({ projects, capabilities: { nativeVideo: nativeVideoEnabled(), mp4Export: !!process.env.STUDIO_LTX_URL } });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof StudioError ? error.message : "Your stories could not be loaded right now. Please try again in a moment." },
      { status: error instanceof StudioError ? error.status : 503 },
    );
  }
}
export async function POST() {
  try {
    const user = await requireStudioUser();
    return NextResponse.json(await createStudio(user.id));
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof StudioError ? error.message : "Your story could not be created right now. Please try again in a moment." },
      { status: error instanceof StudioError ? error.status : 503 },
    );
  }
}
