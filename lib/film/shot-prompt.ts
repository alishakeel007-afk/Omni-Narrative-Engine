import type { PlannedShot, StudioCharacter, StudioScene, StudioState } from "@/types/studio";
import { characterReferences, identityProfile } from "@/lib/studio/identity";
import { plannedShotRequirements } from "./planned-shots";
import { storyboardFrame } from "./storyboard-frame";
import { resolveVisualBible } from "./visual-bible";
import { spokenDialogue } from "@/types/studio";
import { resolveShotVisualContext } from "./shot-visual-context";

export const SHOT_PROMPT_RECIPE_VERSION = "shot-prompt-1";
export type ShotPromptProvider = "cloudflare" | "qwen" | "magic-hour" | "modal-ltx";
export type ShotPromptCorrection = { characterId: string; identityInstruction?: string; wardrobeInstruction?: string };
export type ReferenceSelection = { referenceIds: string[]; mapping: { characterId: string; referenceId: string }[]; limitations: string[] };

/** Empty fields introduced by the newer shot editor have no effect on older recipes. */
export function historicalShotWithoutEmptyFields(shot: PlannedShot): PlannedShot | undefined {
  if (shot.promptRecipe === "film-bible-5" || shot.promptRecipe === "film-bible-6" || shot.promptRecipe === "film-bible-7" || shot.promptRecipe === "film-bible-8") return undefined;
  const copy = { ...shot };
  let changed = false;
  if (copy.startingFrame === "") { delete copy.startingFrame; changed = true; }
  if (copy.locationOverride === "") { delete copy.locationOverride; changed = true; }
  if (copy.wardrobeResetIds?.length === 0) { delete copy.wardrobeResetIds; changed = true; }
  return changed ? copy : undefined;
}

/** Empty scene-direction defaults can be added without changing a provider prompt. */
export function sceneWithoutEmptyDirection(scene: StudioScene): StudioScene | undefined {
  if (!scene.direction) return undefined;
  let changed = false;
  const entries = Object.entries(scene.direction).flatMap(([key, original]) => {
    let value = original;
    if ((key === "wardrobe" || key === "expression") && value && typeof value === "object" && !Array.isArray(value)) {
      const filtered = Object.fromEntries(Object.entries(value).filter(([, item]) => item !== ""));
      if (Object.keys(filtered).length !== Object.keys(value).length) { value = filtered; changed = true; }
    }
    if (value === "" || (value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0)) { changed = true; return []; }
    return [[key, value]];
  });
  if (!changed && entries.length > 0) return undefined;
  const copy = { ...scene };
  if (entries.length) copy.direction = Object.fromEntries(entries) as StudioScene["direction"];
  else delete copy.direction;
  return copy;
}

/** Round-robin primary-first allocation, never claiming unprovided conditioning. */
export function selectShotReferences(characters: StudioCharacter[], limit: number, preferredIds: readonly string[] = []): ReferenceSelection {
  if (!Number.isInteger(limit) || limit < 0) throw new Error("Reference limit must be a non-negative integer.");
  const ordered = characters.map(character => ({ character, references: character.locked ? characterReferences(character).sort((a, b) => Number(preferredIds.includes(b.id)) - Number(preferredIds.includes(a.id))) : [] }));
  const mapping: ReferenceSelection["mapping"] = [];
  const used = new Set<string>();
  for (let view = 0; mapping.length < limit && ordered.some(item => view < item.references.length); view++) {
    for (const { character, references } of ordered) {
      const reference = references[view];
      if (reference && !used.has(reference.id) && mapping.length < limit) { mapping.push({ characterId: character.id, referenceId: reference.id }); used.add(reference.id); }
    }
  }
  const limitations = ordered.filter(item => !mapping.some(entry => entry.characterId === item.character.id)).map(item => `${item.character.name} has no selected locked reference; visual identity conditioning is incomplete.`);
  return { referenceIds: mapping.map(item => item.referenceId), mapping, limitations };
}

/** Explicit shot wardrobe wins, then scene, then the nearest preceding scene. */
export function resolveShotWardrobe(state: StudioState, scene: StudioScene, shot: PlannedShot): Record<string, string> {
  const index = state.scenes.findIndex(item => item.id === scene.id);
  const shotIndex = scene.plannedShots?.findIndex(item => item.id === shot.id) ?? -1;
  return Object.fromEntries(shot.characterIds.flatMap(id => {
    const previous = shotIndex < 0 ? [] : (scene.plannedShots ?? []).slice(0, shotIndex).reverse();
    const marker = previous.find(item => item.characterIds.includes(id) && (item.wardrobe[id]?.trim() || item.wardrobeResetIds?.includes(id)));
    const reset = shot.wardrobeResetIds?.includes(id) || (marker?.wardrobeResetIds?.includes(id) && !marker.wardrobe[id]?.trim());
    const priorShot = marker?.wardrobe[id];
    const prior = index < 0 || reset ? undefined : state.scenes.slice(0, index).reverse().find(item => item.characterIds.includes(id) && item.direction?.wardrobe?.[id]?.trim())?.direction?.wardrobe?.[id];
    const value = shot.wardrobe[id]?.trim() || (!shot.wardrobeResetIds?.includes(id) ? scene.direction?.wardrobe?.[id]?.trim() || priorShot?.trim() || prior?.trim() : undefined) || state.characters.find(character => character.id === id)?.wardrobeDefault?.trim();
    return value ? [[id, value]] : [];
  }));
}

export function buildShotPrompt(input: { state: StudioState; scene: StudioScene; shot: PlannedShot; provider: ShotPromptProvider; kind: "image" | "video"; correction?: ShotPromptCorrection; conditioningMode?: "direct" | "storyboard" }) {
  const { state, scene, shot, provider, kind } = input;
  if (shot.sceneId !== scene.id) throw new Error("Shot does not belong to this scene.");
  const cast = shot.characterIds.map(id => state.characters.find(character => character.id === id)).filter((character): character is StudioCharacter => Boolean(character));
  if (cast.length !== shot.characterIds.length) throw new Error("A shot character is missing from the project.");
  const limit = provider === "cloudflare" ? 4 : provider === "qwen" ? 6 : provider === "magic-hour" ? 3 : 0;
  if ((kind === "video") !== (provider === "modal-ltx")) throw new Error("This provider does not support the requested prompt kind.");
  if (input.conditioningMode === "direct" && (kind !== "video" || shot.promptRecipe !== "film-bible-9")) throw new Error("Direct video requires a reviewed v9 shot plan.");
  const selection = kind === "image" ? selectShotReferences(cast, limit, shot.referenceIds) : { referenceIds: [], mapping: [], limitations: [] };
  const wardrobe = resolveShotWardrobe(state, scene, shot);
  const lines = shot.dialogueIds.map(id => spokenDialogue(scene).find(line => line.id === id));
  if (lines.some(line => !line)) throw new Error("Shot refers to missing dialogue.");
  const direction = scene.direction;
  if (shot.promptRecipe === "film-bible-9") {
    const context = resolveShotVisualContext(state, scene, shot);
    const identity=(value:string)=>value.replace(/\s*Choose (?:his|her|their) story role and wardrobe independently\.?/gi,"").trim();
    const camera=[context.camera,context.framing,context.composition].filter((value,index,all)=>value?.trim() && all.findIndex(other=>other?.trim().toLowerCase()===value.trim().toLowerCase())===index).join("; ");
    const common = [context.location && `Location: ${context.location}`, context.timeOfDay && `Time: ${context.timeOfDay}`, context.lighting && `Lighting: ${context.lighting}`, context.weather && `Weather: ${context.weather}`, context.transition && `Planned transition: ${context.transition}`, context.props && `Relevant props: ${context.props}`, `Visible cast: ${cast.length ? cast.map(person => `${person.name}: ${identity(person.appearance)}${wardrobe[person.id] ? `; clothing: ${wardrobe[person.id]}` : ""}`).join("; ") : "environment or object only"}`, `Initial state: ${context.opening}`, `Camera: ${camera}`, `Continuity: ${context.continuity}`, state.visualStyle && `Visual style: ${state.visualStyle}`, input.correction?.identityInstruction && `Identity correction: ${input.correction.identityInstruction}`, input.correction?.wardrobeInstruction && `Wardrobe correction: ${input.correction.wardrobeInstruction}`].filter(Boolean);
    const direct = kind === "video" && input.conditioningMode === "direct";
    const prompt = [...common, "Keep anatomy and posture natural, with hands belonging to the visible person and physically plausible contact with objects. Preserve face, hair, clothing and handheld props through each intentional movement.", kind === "image" ? "Depict the initial moment with the stated pose, relevant hand-to-prop contact and framing. Identity references guide faces and hair. Compose the setting, posture, expression, lighting and camera from this shot." : `${direct ? "Begin with the stated initial composition and develop it as a coherent shot." : "Continue the approved starting frame as a coherent shot."} Action: ${context.action}. Camera movement: ${context.movement || "as directed"}. Keep physical movement and prop contact coherent. ${context.dialogue.length ? context.dialogue.map(line=>`${line.character}${context.offscreen.includes(line) ? " (off-screen)" : ""} says exactly: ${JSON.stringify(line.text)}`).join(" ") : "No speech."} Duration: ${shot.expectedSeconds} seconds.`].join("\n");
    return {prompt, provenance:{status:"planned" as const, environmentContext:context, shotId:shot.id,savedRequirementsRevision:shot.requirementsRevision??null,recipeVersion:"film-bible-9",provider,kind,requirementsSnapshot:plannedShotRequirements(state,scene,shot),identityRevisions:cast.map(character=>({characterId:character.id,key:identityProfile(character).key})),wardrobe,referenceIds:selection.referenceIds,conditioning:direct?"text-only":kind==="video"?"single-starting-image-if-provided":"provider-reference-images"},selection};
  }
  const legacyText = [
    state.visualStyle || state.world ? `Visual style: ${state.visualStyle || state.world}` : "",
    ...cast.map(character => `${character.name}: ${character.appearance}${wardrobe[character.id] ? `; wardrobe: ${wardrobe[character.id]}` : ""}`),
    direction?.location ? `Location: ${direction.location}` : "", direction?.timeOfDay ? `Time: ${direction.timeOfDay}` : "",
    direction?.props ? `Relevant objects: ${direction.props}` : "", direction?.lighting ? `Lighting: ${direction.lighting}` : "",
    `Action: ${shot.visualAction}`, shot.framing ? `Framing: ${shot.framing}` : "", shot.composition ? `Composition: ${shot.composition}` : "",
    shot.camera ? `Camera: ${shot.camera}` : "", kind === "video" && shot.movement ? `Motion: ${shot.movement}` : "",
    shot.continuity ? `Continuity: ${shot.continuity}` : "",
    kind === "video" ? `Duration: ${shot.expectedSeconds} seconds. ${lines.length ? lines.map(line => `${line!.character} says exactly: ${JSON.stringify(line!.text)}`).join(" ") : "No speech."} No narration or invented dialogue.` : "",
    input.correction?.identityInstruction ? `Identity correction for ${input.correction.characterId}: ${input.correction.identityInstruction}` : "",
    input.correction?.wardrobeInstruction ? `Wardrobe correction for ${input.correction.characterId}: ${input.correction.wardrobeInstruction}` : "",
  ].filter(Boolean).join("\n");
  // New plans opt into this recipe explicitly. Historical plans keep their exact
  // original prompt and fingerprint so prior approvals are not invalidated.
  const bible = shot.promptRecipe === "film-bible-3" || shot.promptRecipe === "film-bible-4" ? resolveVisualBible(state) : undefined;
  const v8 = shot.promptRecipe === "film-bible-8";
  const v7 = shot.promptRecipe === "film-bible-7" || v8;
  const v6 = shot.promptRecipe === "film-bible-6" || v7;
  const startingFrameRecipe = shot.promptRecipe === "film-bible-5" || v6;
  const visualBible = startingFrameRecipe ? resolveVisualBible(state) : undefined;
  // v6 consumes setting fields only. Never recover a location by inserting an
  // entire scene narrative, which can import another shot's cast or later action.
  // Keep v5's exact fallback below for historical prompts and approvals.
  const savedEnvironment = visualBible?.environment?.trim();
  const treatment = visualBible?.artisticTreatment?.trim() || state.visualStyle?.trim();
  const authoredEnvironment = [state.creativeBrief?.setting, state.world].map(value => value?.trim()).find(value => value && value.toLowerCase() !== treatment?.toLowerCase());
  // v7 corrects a legacy style-as-location value without changing old recipes.
  const environment = v7
    ? savedEnvironment && savedEnvironment.toLowerCase() !== treatment?.toLowerCase() ? savedEnvironment : authoredEnvironment || ""
    : savedEnvironment || state.creativeBrief?.setting?.trim() || state.world?.trim();
  const location = shot.locationOverride?.trim() ? `Shot location: ${shot.locationOverride.trim()}.`
    : v6 ? direction?.location?.trim() ? `Current scene location: ${direction.location.trim()}. This location takes precedence over any film-wide setting.`
      : environment ? `Film environment continuity: ${environment}. Use only setting details compatible with the shot's starting frame and visible cast.` : ""
    : direction?.location ? `Current scene location: ${direction.location}. This location takes precedence over any film-wide setting.`
      : `Current scene context: ${scene.visualAction || scene.description}. Use the location described by this scene.`;
  const frame = v8 && kind === "image" ? storyboardFrame({
    state, scene, shot, cast, wardrobe,
    correctionCharacterId: input.correction?.characterId,
    identityCorrection: input.correction?.identityInstruction,
    wardrobeCorrection: input.correction?.wardrobeInstruction,
  }) : undefined;
  const text = frame ? frame.prompt : startingFrameRecipe ? [
    `Starting frame. Camera: ${shot.camera || "as directed"}${shot.framing ? `; framing: ${shot.framing}` : ""}. ${shot.composition ? `Composition and placement: ${shot.composition}.` : ""}`,
    `Visible at the beginning: ${shot.startingFrame?.trim() || shot.visualAction}. Show one instant only; later motion, dialogue and effects do not need to appear simultaneously.`,
    location,
    direction?.timeOfDay ? `Time: ${direction.timeOfDay}.` : "", direction?.lighting ? `Scene lighting: ${direction.lighting}.` : "", direction?.props ? `Relevant props: ${direction.props}.` : "",
    v6 && direction?.background?.trim() ? `Scene background: ${direction.background.trim()}.` : "",
    `Film-wide style: medium ${visualBible?.medium || "unspecified"}; treatment ${visualBible?.artisticTreatment || state.visualStyle || "unspecified"}; palette ${visualBible?.colorPalette || "unspecified"}.`,
    cast.length ? `Characters intended in frame: ${cast.map(character => `${character.name}: ${character.appearance}`).join("; ")}.` : "No character is explicitly required in frame.",
    Object.keys(wardrobe).length ? `Wardrobe where visible: ${cast.filter(character => wardrobe[character.id]).map(character => `${character.name}: ${wardrobe[character.id]}`).join("; ")}.` : "",
    "References guide identity, hair and clothing only; do not copy their background, pose or framing. Respect the requested composition; do not add faces or full bodies to an object or hand detail.",
    shot.continuity ? `Relevant continuity: ${shot.continuity}.` : "",
    kind === "video" ? `Subsequent action: ${shot.visualAction}. Camera movement: ${shot.movement || "as directed"}. Duration: ${shot.expectedSeconds} seconds. ${lines.length ? lines.map(line => `${line!.character} says exactly: ${JSON.stringify(line!.text)}`).join(" ") : "No speech."} No narration or invented dialogue.` : "",
    input.correction?.identityInstruction ? `Identity correction for ${input.correction.characterId}: ${input.correction.identityInstruction}` : "", input.correction?.wardrobeInstruction ? `Wardrobe correction for ${input.correction.characterId}: ${input.correction.wardrobeInstruction}` : "",
  ].filter(Boolean).join("\n") : shot.promptRecipe === "film-bible-2" || bible ? [
    `Shot priority: preserve the requested action and camera framing: ${shot.visualAction}. ${shot.camera ? `Camera: ${shot.camera}.` : ""}`,
    cast.length ? `Visible cast and locked identity details: ${cast.map(character => `${character.name}: ${character.appearance}`).join("; ")}.` : "No character is explicitly required in frame.",
    Object.keys(wardrobe).length ? `Wardrobe: ${cast.filter(character => wardrobe[character.id]).map(character => `${character.name}: ${wardrobe[character.id]}`).join("; ")}.` : "",
    bible ? `Film visual bible: medium ${bible.medium || "unspecified"}; artistic treatment ${bible.artisticTreatment || (shot.promptRecipe === "film-bible-4" ? state.visualStyle || state.world : "") || "unspecified"}; palette ${bible.colorPalette || "unspecified"}; lighting ${bible.lighting || "unspecified"}; environment ${bible.environment || (shot.promptRecipe === "film-bible-4" ? state.world : "") || "unspecified"}; character guidance ${bible.characterGuidance || "unspecified"}; wardrobe guidance ${bible.wardrobeGuidance || "unspecified"}. Shot-specific choices and locked identities take priority.` : "",
    shot.promptRecipe !== "film-bible-4" && (state.visualStyle || state.world) ? `Film-wide visual medium and artistic treatment: ${state.visualStyle || state.world}. Keep the medium consistent with the film unless the shot explicitly directs otherwise.` : "",
    shot.promptRecipe !== "film-bible-4" && state.visualStyle && state.world ? `Film environment continuity: ${state.world}.` : "",
    state.creativeBrief?.genre ? `Genre: ${state.creativeBrief.genre}.` : "",
    state.creativeBrief?.tone ? `Tone: ${state.creativeBrief.tone}.` : "",
    direction?.location ? `Location: ${direction.location}.` : "", direction?.timeOfDay ? `Time: ${direction.timeOfDay}.` : "", direction?.lighting ? `Lighting: ${direction.lighting}.` : "", direction?.props ? `Objects: ${direction.props}.` : "",
    shot.framing ? `Framing: ${shot.framing}.` : "", shot.composition ? `Composition: ${shot.composition}.` : "", shot.continuity ? `Continuity: ${shot.continuity}.` : "",
    kind === "image" ? "Show one coherent starting frame, not multiple moments of the action. Keep close-ups focused on the described subject and avoid adding unrequested people." : `Motion: ${shot.movement || shot.visualAction}. Duration: ${shot.expectedSeconds} seconds. ${lines.length ? lines.map(line => `${line!.character} says exactly: ${JSON.stringify(line!.text)}`).join(" ") : "No speech."} No narration or invented dialogue.`,
    input.correction?.identityInstruction ? `Identity correction for ${input.correction.characterId}: ${input.correction.identityInstruction}` : "", input.correction?.wardrobeInstruction ? `Wardrobe correction for ${input.correction.characterId}: ${input.correction.wardrobeInstruction}` : "",
  ].filter(Boolean).join("\n") : legacyText;
  return { prompt: text, provenance: { status: "planned" as const, ...(frame ? {environmentContext:frame.environment} : {}), shotId: shot.id, savedRequirementsRevision: shot.requirementsRevision ?? null, recipeVersion: v8 ? "film-bible-8" : v7 ? "film-bible-7" : v6 ? "film-bible-6" : startingFrameRecipe ? "film-bible-5" : shot.promptRecipe === "film-bible-4" ? "film-bible-4" : shot.promptRecipe === "film-bible-3" ? "film-bible-3" : shot.promptRecipe === "film-bible-2" ? "film-bible-2" : SHOT_PROMPT_RECIPE_VERSION, provider, kind, requirementsSnapshot: plannedShotRequirements(state, scene, shot), identityRevisions: cast.map(character => ({ characterId: character.id, key: identityProfile(character).key })), wardrobe, referenceIds: selection.referenceIds, conditioning: kind === "video" ? "single-starting-image-if-provided" : "provider-reference-images" }, selection };
}
