import { createHash } from "node:crypto";
import { clipFrames, clipLengthProblem, shotProviderDuration } from "@/lib/film/duration";
import { buildShotPrompt, type ShotPromptCorrection } from "@/lib/film/shot-prompt";
import { identityProfile } from "./identity";
import { loadStudio, referenceData } from "./store";
import { imageBytes } from "./ltx";
import sharp from "sharp";
import { resolveVideoGeneration } from "@/lib/film/character-generation";
import { storyboardApprovalCurrent } from "./storyboard-approval";
import { verifyStoryboardAsset } from "./storyboard-asset";
import { resolveShotVisualContext } from "@/lib/film/shot-visual-context";
import { trainedShotCompositionProblem } from "@/lib/film/character-generation";
import { estimateSpokenSeconds, speechBudgetSeconds } from "@/lib/film/dialogue";

function assertVisualContext(state: Parameters<typeof resolveShotVisualContext>[0], scene: Parameters<typeof resolveShotVisualContext>[1], shot: Parameters<typeof resolveShotVisualContext>[2]) {
  if (shot.promptRecipe !== "film-bible-9") return;
  const warnings = resolveShotVisualContext(state,scene,shot).warnings;
  if (shot.castReview) warnings.push("Confirm the visible cast in the shot editor before production.");
  if (shot.durationReview) warnings.push("Confirm the estimated shot duration in the shot editor before production.");
  const composition = trainedShotCompositionProblem(state.characters, shot.characterIds);
  if (composition) warnings.push(composition);
  const speech = scene.dialogues.filter(line => line.id && shot.dialogueIds.includes(line.id)).reduce((sum, line) => sum + estimateSpokenSeconds(line.text), 0);
  if (speech > speechBudgetSeconds(shot.expectedSeconds)) warnings.push("The estimated dialogue exceeds this shot's duration. Review its timing before production.");
  if (warnings.length) throw new Error(`Review shot direction before generation: ${warnings.join(" ")}`);
}

/** Request preparation only. The caller must load the owner-scoped workspace first. */
export async function prepareFluxShot(input: { userId: string; workspaceId: string; sceneId: string; shotId: string; correction?: ShotPromptCorrection }) {
  const { state } = await loadStudio(input.userId, input.workspaceId);
  const scene = state.scenes.find(item => item.id === input.sceneId);
  const shot = scene?.plannedShots?.find(item => item.id === input.shotId);
  if (!scene || !shot) throw new Error("Shot not found in this workspace.");
  assertVisualContext(state,scene,shot);
  const built = buildShotPrompt({ state, scene, shot, provider: "cloudflare", kind: "image", correction: input.correction });
  if (built.selection.limitations.length) throw new Error(built.selection.limitations.join(" "));
  // The active Cloudflare adapter resolves these owner-scoped IDs again at submission;
  // no image bytes are copied into persistent provenance or sent to a provider here.
  for (const id of built.selection.referenceIds) {
    const asset = await referenceData(input.workspaceId, id);
    if (!asset.data || !/^image\/(png|jpeg|webp)$/.test(asset.mimeType)) throw new Error("A selected reference is unavailable or invalid.");
  }
  const identity = state.characters.filter(character => shot.characterIds.includes(character.id)).map(identityProfile);
  const request = { prompt: built.prompt, referenceIds: built.selection.referenceIds, identity, variation: createHash("sha256").update(shot.id).digest().readUInt32BE(0) };
  const provenance = { ...built.provenance, prompt: built.prompt, conditioningAssetIds: built.selection.referenceIds };
  return { request, provenance, fingerprint: createHash("sha256").update(JSON.stringify(provenance)).digest("hex") };
}

export async function prepareLtxShot(input: { userId: string; workspaceId: string; sceneId: string; shotId: string; startingImageTakeId: string }) {
  const loaded = await loadStudio(input.userId, input.workspaceId);
  const state = loaded.state;
  const scene = state.scenes.find(item => item.id === input.sceneId);
  const shot = scene?.plannedShots?.find(item => item.id === input.shotId);
  if (!scene || !shot) throw new Error("Shot not found in this workspace.");
  assertVisualContext(state,scene,shot);
  const take = scene.takes.find(item => item.id === input.startingImageTakeId);
  if (!take || take.kind !== "image" || take.status !== "complete" || !take.stored || !take.url || take.stale) throw new Error("Starting image is unavailable or invalid.");
  // imageBytes enforces the trusted-host allowlist, response type and 18 MB limit.
  const bytes = await imageBytes(take.url);
  const metadata = await sharp(bytes, { limitInputPixels: 40_000_000 }).metadata().catch(() => { throw new Error("Starting image data is invalid."); });
  if (!["png", "jpeg", "webp"].includes(metadata.format ?? "") || !metadata.width || !metadata.height || metadata.width < 32 || metadata.height < 32) throw new Error("Starting image format or dimensions are unsupported.");
  const problem = clipLengthProblem(shot.expectedSeconds);
  if (problem) throw new Error(problem);
  const built = buildShotPrompt({ state, scene, shot, provider: "modal-ltx", kind: "video" });
  const identity = state.characters.filter(character => shot.characterIds.includes(character.id)).map(identityProfile);
  const generationRoute = resolveVideoGeneration(state.characters, shot.characterIds);
  const request = { generationRoute, prompt: built.prompt, imageUrl: take.url, identity, continuityKey: built.provenance.requirementsSnapshot, seconds: shot.expectedSeconds };
  const provenance = { ...built.provenance, generationRoute, prompt: built.prompt, conditioningAssetIds: [take.id], requestedFrames: clipFrames(shot.expectedSeconds) };
  return { request, provenance, fingerprint: createHash("sha256").update(JSON.stringify(provenance)).digest("hex") };
}

/** Prepare a future shot job only from an explicitly selected, current storyboard. */
export async function prepareApprovedStoryboardVideo(input: { userId: string; workspaceId: string; sceneId: string; shotId: string; storyboardId: string; expectedRevision: number; providerSeconds?: number; correction?: ShotPromptCorrection; editInstruction?: string }) {
  const { state } = await loadStudio(input.userId, input.workspaceId);
  if (state.revision !== input.expectedRevision) throw new Error("Workspace changed; reload before generating.");
  const scene = state.scenes.find(item => item.id === input.sceneId);
  const shot = scene?.plannedShots?.find(item => item.id === input.shotId);
  const board = state.storyboards?.find(item => item.id === input.storyboardId && item.sceneId === input.sceneId && item.shotId === input.shotId);
  if (!scene || !shot || !board) throw new Error("Storyboard or shot not found.");
  assertVisualContext(state,scene,shot);
  if (state.selectedStoryboards?.[JSON.stringify([scene.id, shot.id])] !== board.id || !board.approvedAt || !board.approvedFingerprint || !storyboardApprovalCurrent({ state, scene, shot, storyboard: board, approval: { storyboardId: board.id, fingerprint: board.approvedFingerprint } })) throw new Error("Select and approve a current storyboard first.");
  const duration = shotProviderDuration(shot.expectedSeconds);
  if (!duration) throw new Error(clipLengthProblem(shot.expectedSeconds) || "This duration is not supported by the provider.");
  if (duration.requiresTrimReview && input.providerSeconds !== duration.providerSeconds) throw new Error(`This ${shot.expectedSeconds}s shot requires explicit confirmation of a ${duration.providerSeconds}s provider request and later trim review.`);
  if (input.providerSeconds !== undefined && input.providerSeconds !== duration.providerSeconds) throw new Error("The confirmed provider duration has changed. Review the request again.");
  await verifyStoryboardAsset(input.workspaceId, board);
  if (!board.assetUrl) throw new Error("Storyboard image is unavailable.");
  const built = buildShotPrompt({ state, scene, shot, provider: "modal-ltx", kind: "video" });
  const corrected = input.correction ? buildShotPrompt({ state, scene, shot, provider: "modal-ltx", kind: "video", correction: input.correction }) : built;
  const identity = state.characters.filter(character => shot.characterIds.includes(character.id)).map(identityProfile);
  const generationRoute = resolveVideoGeneration(state.characters, shot.characterIds);
  // A user-requested revision is appended to the unchanged shot prompt so cast, dialogue and duration stay authoritative.
  const editInstruction = input.editInstruction?.trim();
  const finalPrompt = editInstruction ? `${corrected.prompt}
Requested revision (change only this; keep the cast, dialogue, duration and everything else unchanged): ${editInstruction}` : corrected.prompt;
  const request = { generationRoute, prompt: finalPrompt, imageUrl: board.assetUrl, identity, continuityKey: built.provenance.requirementsSnapshot, seconds: duration.providerSeconds, intendedSeconds: shot.expectedSeconds, requestedFrames: duration.frames, fps: duration.fps, requiresTrimReview: duration.requiresTrimReview };
  const provenance = { ...built.provenance, generationRoute, prompt: built.prompt, storyboardId: board.id, storyboardFingerprint: board.fingerprint, conditioningAssetIds: [board.assetId], requestedFrames: duration.frames };
  return { request, provenance: { ...provenance, prompt: finalPrompt, ...(editInstruction ? { editInstruction } : {}) }, fingerprint: createHash("sha256").update(JSON.stringify(provenance)).digest("hex") };
}
