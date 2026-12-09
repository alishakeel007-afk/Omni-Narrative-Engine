import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { requireStudioUser } from "@/lib/studio/auth";
import sharp from "sharp";
import { prisma } from "@/lib/prisma";
import {
  loadStudio,
  loadReferenceWorkspace,
  referenceData,
  saveStudio,
  StudioError,
} from "@/lib/studio/store";
import { analyseCharacter } from "@/lib/studio/ai";
import { characterReferences } from "@/lib/studio/identity";
import { generationLockMs } from "@/lib/film/duration";
import { readBoundedMultipart } from "@/lib/studio/bounded-multipart";
import { readOwnedPortrait } from "@/lib/studio/portrait-asset";
import { databaseErrorDetails } from "@/lib/studio/database-error";
export const runtime = "nodejs";
export const maxDuration = 240;
type Context = { params: Promise<{ id: string }> };
export async function POST(req: Request, context: Context) {
  let createdId: string | undefined;
  let stage = "session_and_workspace";
  const correlationId = randomUUID();
  try {
    const user = await requireStudioUser();
    const loaded = await loadStudio(user.id, (await context.params).id);
    if (
      loaded.state.operation &&
      Date.now() - Date.parse(loaded.state.operation.startedAt) <
        generationLockMs(loaded.state.clipSeconds)
    )
      throw new StudioError(
        "Wait for the current generation to finish before changing references.",
        409,
      );
    const form = await readBoundedMultipart(req, 4 * 1024 * 1024 + 256 * 1024);
    const expectedRevision = form.get("expectedRevision");
    if (expectedRevision === null || !/^\d+$/.test(String(expectedRevision)) || !Number.isSafeInteger(Number(expectedRevision))) throw new StudioError("A valid workspace revision is required.", 400);
    if (Number(expectedRevision) !== loaded.state.revision) throw new StudioError("This project changed. Reload before changing references.", 409);
    let file = form.get("file");
    const portraitMessageId = String(form.get("portraitMessageId") || "").trim();
    const requestedName = String(form.get("name") || "")
      .trim()
      .slice(0, 100);
    const createCharacter = form.get("createCharacter") === "true";
    const skipAnalysis = form.get("skipAnalysis") === "true";
    let name = requestedName;
    // A photo-first character does not need a guessed real-world identity.
    // Give it an editable, unique working name until the writer names it.
    if (!name) {
      let number = loaded.state.characters.length + 1;
      do { name = `Character ${number++}`; }
      while (loaded.state.characters.some(item => item.name.toLowerCase() === name.toLowerCase()));
    }
    const label = String(form.get("view") || "Additional view")
      .trim()
      .slice(0, 60);
    // Identity is the character id. A name is display text the user can edit
    // and can legitimately collide, so it addresses an EXISTING character only
    // when no id was supplied and that name identifies exactly one of them.
    const characterId = String(form.get("characterId") || "").trim();
    const byName = createCharacter ? [] : loaded.state.characters.filter(
      (character) => character.name.trim().toLowerCase() === name.toLowerCase(),
    );
    if (createCharacter && loaded.state.characters.some(
      character => character.name.trim().toLowerCase() === name.toLowerCase(),
    )) throw new StudioError("Choose a unique character name.");
    if (!characterId && byName.length > 1)
      throw new StudioError(
        `More than one character here is called "${name}". Add the view from that character's own card, or rename them so the names identify one person each.`,
      );
    const matching = characterId
      ? loaded.state.characters.find((character) => character.id === characterId)
      : byName[0];
    if (characterId && !matching) throw new StudioError("Character not found.", 404);
    const refs = matching ? characterReferences(matching) : [];
    if (refs.length >= 6)
      throw new StudioError(
        "A character supports six views. Remove an unused view before adding another.",
      );
    if (portraitMessageId) {
      if (file || !matching || !characterId || !skipAnalysis) throw new StudioError("Choose one existing character and one stored portrait.", 400);
      const message = loaded.state.messages.find(item => item.id === portraitMessageId && item.portraitCharacterId === characterId);
      if (!message) throw new StudioError("The portrait does not belong to this character.", 404);
      const started = Date.now();
      try {
        const image = await readOwnedPortrait(loaded.project.id, message);
        file = new File([new Uint8Array(image.bytes)], "approved-portrait", { type: image.mimeType });
        console.info("[studio-portrait-approval]", JSON.stringify({ stage: "stored_image_read", outcome: "verified", durationMs: Date.now() - started }));
      } catch (error) {
        console.warn("[studio-portrait-approval]", JSON.stringify({ stage: "stored_image_read", outcome: "failed", durationMs: Date.now() - started, status: error instanceof StudioError ? error.status : 500 }));
        throw error;
      }
    }
    if (
      !(file instanceof File) ||
      !["image/jpeg", "image/png", "image/webp"].includes(file.type) ||
      file.size > 4 * 1024 * 1024 ||
      file.size < 32
    )
      throw new StudioError(
        "Choose a JPG, PNG or WebP character image smaller than 4 MB.",
      );
    if (loaded.state.characters.length >= 12 && !matching)
      throw new StudioError("A project supports up to 12 characters.");
    const bytes = Buffer.from(await file.arrayBuffer());
    const valid =
      file.type === "image/jpeg"
        ? bytes[0] === 255 && bytes[1] === 216
        : file.type === "image/png"
          ? bytes
              .subarray(0, 8)
              .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
          : bytes.toString("ascii", 0, 4) === "RIFF" &&
            bytes.toString("ascii", 8, 12) === "WEBP";
    if (!valid)
      throw new StudioError("The uploaded file does not match its image type.");
    // Magic bytes alone do not establish that the file is decodable. Validate
    // before persisting it or sending it to the paid vision provider.
    try {
      const decoder = sharp(bytes, { limitInputPixels: 40_000_000, failOn: "error" });
      const metadata = await decoder.metadata();
      const expectedFormat = file.type === "image/jpeg" ? "jpeg" : file.type === "image/png" ? "png" : "webp";
      if (metadata.format !== expectedFormat || !metadata.width || !metadata.height || (metadata.pages ?? 1) !== 1) throw new Error("Invalid image");
      await decoder.stats();
    } catch {
      throw new StudioError("The character image is damaged or exceeds the supported image dimensions.");
    }
    const image = { mimeType: file.type, data: bytes.toString("base64") };
    stage = "existing_reference_read";
    const previousImages = await Promise.all(
      refs.map((ref) => referenceData(loaded.project.id, ref.id, true)),
    );
    // Approving a portrait created from this character's saved description is
    // a reference-only action. Re-analysing it sends an unnecessary vision
    // request and used to surface a provider rate-limit error here.
    if (skipAnalysis && !matching)
      throw new StudioError("Only an existing character's generated portrait can skip photo analysis.");
    stage = "appearance_analysis";
    const analysis: Awaited<ReturnType<typeof analyseCharacter>> = skipAnalysis && matching
      ? { appearance: matching.appearance }
      : await analyseCharacter([...previousImages, image], name);
    stage = "reference_persistence";
    const reference = await prisma.filmReference.create({
      // Retain original bytes for previews/generation and cache only crop bounds.
      data: { workspaceId: loaded.project.id, content: JSON.stringify(analysis.referenceImages?.at(-1) ?? image) },
    });
    createdId = reference.id;
    const state = structuredClone(loaded.state);
    state.mode = state.mode || "develop";
    const target = matching
      ? state.characters.find((character) => character.id === matching.id)
      : undefined;
    if (target) {
      target.referenceId ||= reference.id;
      target.references = [
        ...refs,
        { id: reference.id, label: label || "Additional view" },
      ];
      // Re-read from every view together, so this supersedes the old text.
      // The lock is released because the user has not reviewed this version.
      target.appearance = analysis.appearance;
      target.locked = false;
      state.scenes
        .filter((scene) => scene.characterIds.includes(target.id))
        .forEach((scene) => {
          scene.outdated = true;
        });
    } else
      state.characters.push({
        id: randomUUID(),
        name,
        appearance: analysis.appearance,
        referenceId: reference.id,
        references: [{ id: reference.id, label: label || "Primary" }],
        locked: false,
        origin: "user",
      });
    state.messages.push({
      id: randomUUID(),
      role: "assistant",
      text: skipAnalysis
        ? `I've added the approved portrait as a reference for ${name}. Review and lock the identity when it looks right.`
        : `I've updated ${name}'s appearance from ${refs.length + 1} reference view${refs.length ? "s" : ""}. Open Characters to review, correct, and lock the combined profile before generating.`,
      tab: "plan",
      createdAt: new Date().toISOString(),
    });
    stage = "workspace_publication";
    const saved = await saveStudio(loaded, state);
    if (portraitMessageId) console.info("[studio-portrait-approval]", JSON.stringify({ stage: "reference_published", outcome: "saved" }));
    return NextResponse.json({ state: saved });
  } catch (error) {
    const details = databaseErrorDetails(error);
    console.warn("[studio-reference-upload]", JSON.stringify({ correlationId, stage, outcome: "failed", status: error instanceof StudioError ? error.status : 502, category: details.category, code: details.code }));
    if (createdId)
      await prisma.filmReference
        .delete({ where: { id: createdId } })
        .catch(() => {});
    return NextResponse.json(
      {
        error:
          error instanceof StudioError
            ? error.message
            : "Character analysis could not be completed. No profile was saved.",
      },
      { status: error instanceof StudioError ? error.status : 502 },
    );
  }
}
export async function GET(req: Request, context: Context) {
  const correlationId = randomUUID();
  const started = Date.now();
  let operation = "session_verification";
  let operationStarted = started;
  const nextStage = (next: string) => {
    console.info("[studio-reference]", JSON.stringify({ correlationId, operation, outcome: "ok", durationMs: Date.now() - operationStarted, totalMs: Date.now() - started }));
    operation = next;
    operationStarted = Date.now();
  };
  try {
    const user = await requireStudioUser();
    nextStage("workspace_authorization_and_retrieval");
    // Prisma's query duration includes pool acquisition; the adapter does not
    // expose per-request acquisition timing separately.
    const loaded = await loadReferenceWorkspace(user.id, (await context.params).id);
    nextStage("reference_membership");
    const referenceId = new URL(req.url).searchParams.get("referenceId") || "";
    if (
      !loaded.characters.some((character) =>
        characterReferences(character).some((ref) => ref.id === referenceId),
      )
    )
      throw new StudioError("Reference not found.", 404);
    nextStage("reference_record_retrieval");
    const image = await referenceData(loaded.id, referenceId);
    nextStage("image_validation");
    if (typeof image.data !== "string" || typeof image.mimeType !== "string" || !/^image\/[a-z0-9.+-]+$/i.test(image.mimeType)) throw new StudioError("Reference image invalid.", 500);
    const bytes = Buffer.from(image.data, "base64");
    try {
      // Metadata inspection does not decode pixels; avoid imposing a new size
      // restriction on historical references which were already accepted.
      const metadata = await sharp(bytes, { limitInputPixels: false, failOn: "error" }).metadata();
      if (!metadata.width || !metadata.height || !metadata.format) throw new Error("Invalid image");
    } catch { throw new StudioError("Reference image invalid.", 500); }
    nextStage("response_construction");
    const response = new Response(bytes, {
      headers: {
        "Content-Type": image.mimeType,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Request-Id": correlationId,
      },
    });
    nextStage("complete");
    return response;
  } catch (error) {
    const invalidRecord = operation === "reference_record_retrieval" && error instanceof SyntaxError;
    const databaseStage = !invalidRecord && (operation === "workspace_authorization_and_retrieval" || operation === "reference_record_retrieval");
    const details = databaseStage && !(error instanceof StudioError) ? databaseErrorDetails(error) : undefined;
    const category = invalidRecord ? "invalid_reference_format" : details?.category ?? (error instanceof StudioError ? error.status === 401 ? "unauthorized" : error.status === 404 ? "not_found" : operation === "image_validation" ? "invalid_image" : "invalid_data" : operation === "session_verification" ? "session_error" : "unexpected");
    console.warn("[studio-reference]", JSON.stringify({ correlationId, operation, outcome: "failed", category, ...(details ? { code: details.code } : {}), durationMs: Date.now() - operationStarted, totalMs: Date.now() - started }));
    return NextResponse.json(
      { error: "Reference unavailable." },
      { status: error instanceof StudioError ? error.status : 500, headers: { "Cache-Control": "private, no-store", "X-Request-Id": correlationId } },
    );
  }
}
