import type {
  StudioCharacter,
  StudioIdentity,
  StudioScene,
  StudioState,
  StudioTake,
} from "@/types/studio";
import { clipSeconds } from "@/lib/film/duration";
import { precedingSceneContext } from "@/lib/film/prompt";
import { characterAppearanceText, normalizedCharacterDetails } from "@/lib/film/character-details";

export function characterReferences(character: StudioCharacter) {
  const refs = [...(character.references || [])];
  if (
    character.referenceId &&
    !refs.some((item) => item.id === character.referenceId)
  )
    refs.unshift({ id: character.referenceId, label: "Primary" });
  return refs.sort(
    (a, b) =>
      Number(b.id === character.referenceId) -
      Number(a.id === character.referenceId),
  );
}
export function identityProfile(character: StudioCharacter): StudioIdentity {
  const referenceIds = characterReferences(character).map((item) => item.id);
  return {
    ...(character.generation ? { generation: character.generation } : {}),
    characterId: character.id,
    name: character.name,
    appearance: characterAppearanceText(character),
    referenceIds,
    key: JSON.stringify({
      name: character.name,
      appearance: character.appearance,
      locked: character.locked,
      referenceIds,
      ...(Object.keys(normalizedCharacterDetails(character.details)).length ? { details: normalizedCharacterDetails(character.details) } : {}),
      ...(character.generation?.source === "trained" ? { generation: { source: "trained", characterId: character.generation.characterId, artifactId: character.generation.artifactId, artifactVersion: character.generation.artifactVersion } } : {}),
    }),
  };
}
export function conditioningReferences(
  identities: StudioIdentity[],
  limit = 6,
) {
  if (identities.length > limit)
    throw new Error(
      `Generate smaller groups: this image backend supports ${limit} character inputs per shot.`,
    );
  const refs: string[] = [];
  for (let view = 0; view < 6 && refs.length < limit; view++)
    for (const identity of identities) {
      const ref = identity.referenceIds[view];
      if (ref && !refs.includes(ref)) refs.push(ref);
      if (refs.length === limit) break;
    }
  return refs;
}
export function boundImagePrompt(request: {
  prompt: string;
  referenceIds: string[];
  identity?: StudioIdentity[];
}, options: { referenceIndexBase?: 0 | 1; authoredPromptFirst?: boolean } = {}) {
  if (!request.identity?.length) return request.prompt;
  const base = options.referenceIndexBase ?? 1;
  const composition = "Create a NEW composition from the authored scene. The character images are identity references, NOT a background or composition to preserve. Replace their scenery, lighting, camera framing and pose with the requested scene. Preserve each assigned person's identity; authored wardrobe takes priority over reference clothing.";
  const mapping = `Reference input mapping (${base === 0 ? "zero" : "one"}-based image numbers, do not blend characters): ${request.referenceIds.map((id, index) => `image ${index + base} = ${request.identity!.find((item) => item.referenceIds.includes(id))?.name || "scene reference (composition only, not an additional person)"}`).join("; ")}. ${request.identity.flatMap(person => {
    const numbers = request.referenceIds.flatMap((id, index) => person.referenceIds.includes(id) ? [index + base] : []);
    if (!numbers.length) return [];
    return [`${person.name} is the distinct person from image ${numbers.join(" and image ")}. Use only those images for ${person.name}'s face, hair and identity. ${person.sceneWardrobe ? `${person.name} wears ${person.sceneWardrobe} in this scene; replace only this person's reference clothing.` : `Follow ${person.name}'s authored wardrobe; where unspecified, preserve this person's own reference outfit, never another person's outfit.`}`];
  }).join(" ")} Multiple images with the same name show ONE person from different views, not extra cast members. Compose all requested people together in the authored scene. Keep every person's face and outfit assigned to that person.`;
  return options.authoredPromptFirst ? `${request.prompt}\n${composition}\n${mapping}` : `${composition}\n${request.prompt}\n${mapping}`;
}
export function sceneIdentity(state: StudioState, scene: StudioScene) {
  return state.characters
    // A locked reference is an explicit continuity promise. Characters that
    // only have a written description are still included in the generation
    // prompt, but cannot be visually checked against an image they do not have.
    .filter((item) =>
      scene.characterIds.includes(item.id) &&
      item.locked &&
      characterReferences(item).length,
    )
    .map(identityProfile);
}
/** Written character profiles alone do not require image approval. */
export function sceneHasCharacterReferences(state: StudioState, scene: StudioScene) {
  return state.characters.some(character => scene.characterIds.includes(character.id) && characterReferences(character).length > 0);
}
export function imageReviewOverridden(state: StudioState, scene: StudioScene, take: StudioTake) {
  return take.kind === "image" && !!take.reviewOverride &&
    take.reviewOverride.sourceUrl === take.url &&
    take.reviewOverride.requirements === sceneImageRequirements(state, scene);
}
export function videoRevisionOverridden(state: StudioState, scene: StudioScene, take: StudioTake) {
  const approval = take.revisionOverride;
  return take.kind === "video" && take.status === "complete" && !!take.url && !!approval &&
    approval.sourceUrl === take.url && approval.sourceRequirements === take.sourceRequirements &&
    approval.requirements === sceneRequirements(state, scene);
}

/** Revision approval keeps the original generation record and review results. */
export function takeRevisionProblem(state: StudioState, scene: StudioScene, take: StudioTake) {
  if (videoRevisionOverridden(state, scene, take)) return false;
  return !!(take.stale || (scene.outdated && !take.sourceRequirements && !take.sourceImageRequirements) ||
    (take.kind === "image" && take.sourceImageRequirements
      ? take.sourceImageRequirements !== sceneImageRequirements(state, scene)
      : take.sourceRequirements && take.sourceRequirements !== sceneRequirements(state, scene)));
}

export function continuityProblem(
  state: StudioState,
  scene: StudioScene,
  take: StudioTake,
): string | undefined {
  if (takeRevisionProblem(state, scene, take))
    return take.kind === "video"
      ? "This video was generated before the latest scene or story changes. Choose Use this version anyway to keep it, or generate a new video."
      : "This take uses an older scene or story revision. Create a new take from the current requirements.";
  if (imageReviewOverridden(state, scene, take)) return;
  if (take.continuity?.sceneCheck?.verdict === "mismatch")
    return `This ${take.kind} does not match the scene: ${take.continuity.sceneCheck.notes} Revise the instructions and generate another take, or choose another generation mode.`;
  if (take.sceneCast?.length && take.continuity?.status !== "passed")
    return "Check this take against the scene's cast, clothing and action before using it.";
  // Text-only video deliberately receives no character photos. It must not
  // claim reference conditioning or require photo-likeness approval.
  if (take.conditioningMode === "text") return;
  const identities = sceneIdentity(state, scene);
  if (!identities.length) return;
  if (
    !take.identity ||
    JSON.stringify(take.identity.map((item) => item.key)) !==
      JSON.stringify(identities.map((item) => item.key))
  )
    return "Character references changed or this take predates consistency checks. Generate a new take.";
  if (take.continuity?.sceneCheck?.verdict === "uncertain")
    return "The scene match could not be confirmed. Retry the check or choose another take.";
  if (take.continuity?.status !== "passed")
    return take.continuity?.status === "failed"
      ? "Appearance drift was detected. Generate a revised take."
      : "This take needs a successful appearance check before it can be selected or exported.";
}
/**
 * Everything a generated take depends on.
 *
 * A take whose requirements no longer match the scene is stale, so anything
 * that changes what the worker is asked for has to appear here. Clip length and
 * internal cuts both do: a take generated as one 5s shot is not the take a 20s
 * three-shot sequence asks for.
 */
export function sceneRequirements(state: StudioState, scene: StudioScene) {
  const details = state.characters.filter(character => scene.characterIds.includes(character.id) && Object.keys(normalizedCharacterDetails(character.details)).length)
    .map(character => ({ id: character.id, details: normalizedCharacterDetails(character.details) }));
  return JSON.stringify({
    renderContractVersion: 2,
    title: state.title,
    premise: state.premise,
    world: state.world,
    visualStyle: state.visualStyle,
    creativeBrief: state.creativeBrief,
    setting: state.setting,
    roughIdea: state.roughIdea,
    continuityContext: precedingSceneContext(state, scene),
    // Language changes invalidate old takes, including during explicit
    // conversion of a historical workspace to English.
    language: state.language ?? "en",
    scene: {
      id: scene.id,
      title: scene.title,
      description: scene.description,
      visualAction: scene.visualAction,
      direction: scene.direction,
      characterIds: scene.characterIds,
      dialogues: scene.dialogues.map(({ character, speakerIds, text }) => ({
        character,
        ...(speakerIds?.length ? { speakerIds } : {}),
        text,
      })),
      ...(scene.narration ? { narration: scene.narration } : {}),
      // The requested length, resolved the same way generation resolves it.
      seconds: clipSeconds(scene.requestedSeconds ?? state.clipSeconds),
      requestedSeconds: scene.requestedSeconds ?? state.clipSeconds ?? 5,
      // Internal cuts, if any. Absent means one continuous shot.
      beats: scene.beats?.map(({ visualAction, dialogueIds }) => ({
        visualAction,
        dialogueIds: dialogueIds ?? [],
      })),
    },
    cast: sceneIdentity(state, scene),
    writtenCast: state.characters.filter(character => scene.characterIds.includes(character.id)).map(character => ({ id: character.id, appearance: characterAppearanceText(character) })),
    ...(details.length ? { characterDetails: details } : {}),
  });
}

/** Changing a video's duration or dialogue does not change its opening image. */
export function sceneImageRequirements(state: StudioState, scene: StudioScene) {
  const requirements = JSON.parse(sceneRequirements(state, scene));
  delete requirements.scene.seconds;
  delete requirements.scene.requestedSeconds;
  delete requirements.scene.dialogues;
  delete requirements.scene.narration;
  requirements.scene.openingAction = scene.beats?.[0]?.visualAction ?? scene.visualAction ?? scene.description;
  delete requirements.scene.beats;
  return JSON.stringify(requirements);
}

/**
 * Whether a named set of scenes is fit to assemble or export.
 *
 * Takes a scene-id list rather than reading one field, so the same check serves
 * the v1 timeline, the four-step assemble step, and the clip timeline.
 */
export function sceneSetContinuityProblem(state: StudioState, sceneIds: string[]) {
  for (const id of sceneIds) {
    const scene = state.scenes.find((item) => item.id === id);
    if (!scene) return "A scene on the timeline is missing.";
    const take = scene.takes.find(
      (item) => item.id === scene.selectedVideoId && item.status === "complete",
    );
    if (!take) return `Select a completed video for ${scene.title}.`;
    const problem = continuityProblem(state, scene, take);
    if (problem) return `${scene.title}: ${problem}`;
  }
}

export function filmContinuityProblem(state: StudioState) {
  return sceneSetContinuityProblem(state, state.timeline);
}
