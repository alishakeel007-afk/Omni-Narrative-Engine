import type { FilmBeat, PlannedShot, StudioCharacter, StudioScene, StudioState } from "@/types/studio";
import { spokenDialogue } from "@/types/studio";
import { estimateSpokenSeconds, speechBudgetSeconds } from "./dialogue";
import { trainedShotCompositionProblem } from "./character-generation";
import { resolveShotVisualContext } from "./shot-visual-context";

/** Conservative text hints for initial plans and review; never overrides a saved cast. */
export function inferVisibleCast(shot: PlannedShot, characters: StudioCharacter[]) {
  const text = [shot.startingFrame || shot.visualAction, shot.composition || ""].join(" ");
  const camera = `${shot.camera} ${shot.framing || ""} ${shot.shotType || ""} ${text}`;
  const empty = /\b(?:empty|unoccupied|deserted)\b.{0,35}\b(?:street|room|landscape|environment|shop|scene)\b|\b(?:no (?:people|characters|one)|uninhabited)\b/i.test(camera);
  const objectOnly = (/\b(?:object[- ]only|insert(?: shot)?|detail shot)\b/i.test(camera) || /\b(?:close[- ]?up|insert)\s+(?:of|on)\s+(?:the |an? )?(?:telephone|phone|receiver|watch|clock|key|letter|map|book|screen|document)\b/i.test(text)) && !/\b(?:hand|finger|thumb)\b/i.test(camera);
  const visible: string[] = [], offCamera: string[] = [];
  for (const character of characters) {
    const name = character.name.trim();
    if (name.length < 2) continue;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const mentioned = new RegExp(`\\b${escaped}\\b`, "i").test(text);
    if (!mentioned) continue;
    const excluded = new RegExp(`(?:\\b${escaped}\\b\\s*(?:\\([^)]*(?:off[- ](?:screen|camera)|voice[- ]over)[^)]*\\)|(?:is\\s+|speaks?\\s+|speaking\\s+)?(?:off[- ](?:screen|camera)|not (?:there|present|visible|in (?:the )?(?:shot|frame))))|\\b(?:off[- ](?:screen|camera)|absent|not present)\\s*[:, -]*\\s*${escaped}\\b|\\b(?:photo(?:graph)?|picture|portrait|memory|reminder)\\s+of\\s+${escaped}\\b|\\b(?:remembers?|mentions?|imagines?|thinks? of|talks? about|speaks? about)\\s+${escaped}\\b)`, "i").test(text);
    if (excluded) offCamera.push(character.id);
    else if (!empty && !objectOnly) visible.push(character.id);
  }
  const recognized = visible.length > 0 || offCamera.length > 0 || empty || objectOnly;
  return { characterIds: visible, offCameraIds: offCamera, review: !recognized || offCamera.length > 0 || (objectOnly && /\b(?:person|character|man|woman)\b/i.test(text)) };
}

/** Only explicit exclusions are contradictions; uncertainty is advisory. */
export function visibleCastWarnings(shot: PlannedShot, characters: StudioCharacter[]): string[] {
  const inferred = inferVisibleCast(shot, characters);
  return inferred.offCameraIds.filter(id => shot.characterIds.includes(id)).map(id => `${characters.find(person => person.id === id)?.name || "A selected character"} is described as off-camera or only referenced but is selected as visible. Review the cast or wording.`);
}

/** An off-screen-only classification is safe only when all relevant scenes have plans. */
export function characterVisualRole(state: Pick<StudioState, "scenes">, characterId: string): "visible" | "offscreen" | "unknown" {
  const relevant = (state.scenes ?? []).filter(scene => scene.characterIds.includes(characterId));
  if (relevant.some(scene => scene.plannedShots?.some(shot => shot.characterIds.includes(characterId)))) return "visible";
  if (relevant.length && relevant.every(scene => scene.plannedShots?.length && scene.plannedShots.every(shot => !shot.castReview))) return "offscreen";
  return "unknown";
}

/** Advisory checks do not claim semantic or image-level validation. */
export function shotPlanWarnings(scene: StudioScene, shot: PlannedShot, characters: StudioCharacter[]): string[] {
  const warnings = [...visibleCastWarnings(shot, characters)];
  if (shot.promptRecipe === "film-bible-8" && scene.direction?.background?.trim()) warnings.push("Scene-wide background/extras are not imported automatically. Establish any required figures or room detail in this shot's starting frame or composition; shared physical setting belongs in the visual bible or location fields.");
  if (!shot.startingFrame?.trim()) warnings.push("Starting frame is not specified; the visual action will be used. Review the opening pose and props.");
  const shots = scene.plannedShots ?? [];
  const index = shots.findIndex(item => item.id === shot.id);
  const previous = index > 0 ? shots[index - 1] : undefined;
  if (previous && previous.visualAction.trim().toLocaleLowerCase() === shot.visualAction.trim().toLocaleLowerCase() && previous.camera.trim().toLocaleLowerCase() === shot.camera.trim().toLocaleLowerCase()) warnings.push("This shot repeats the previous action and camera. Review whether the repetition is intentional.");
  return warnings;
}

/** Derive a first plan without turning historic scene takes into shot takes. */
export function initialShotPlan(scene: StudioScene, seconds: number): PlannedShot[] {
  const lines = spokenDialogue(scene).filter((line): line is typeof line & { id: string } => Boolean(line.id));
  const groups: (FilmBeat & { dialogueIds: string[] })[] = [];
  if (scene.beats?.length && !beatAssignmentsInvalid(scene)) groups.push(...scene.beats.map(beat => ({ ...beat, dialogueIds: [...(beat.dialogueIds ?? [])] })));
  else {
    let group: typeof lines = [];
    let duration = 0;
    for (const line of lines) {
      const length = estimateSpokenSeconds(line.text);
      if (group.length && duration + length > speechBudgetSeconds(seconds) && groups.length < 7) {
        groups.push({ id: `dialogue:${group[0].id}`, visualAction: scene.visualAction ?? scene.description, dialogueIds: group.map(item => item.id) });
        group = []; duration = 0;
      }
      group.push(line); duration += length;
    }
    if (group.length) groups.push({ id: `dialogue:${group[0].id}`, visualAction: scene.visualAction ?? scene.description, dialogueIds: group.map(item => item.id) });
    if (!groups.length) groups.push({ id: 'single', visualAction: scene.visualAction ?? scene.description, dialogueIds: [] });
  }
  const beats = groups;
  return beats.map((beat, index) => ({ promptRecipe: "film-bible-9" as const, castReview: true, id: `${scene.id}:planned:${encodeURIComponent(beat.id || String(index + 1))}`, sceneId: scene.id, visualAction: beat.visualAction, dialogueIds: [...(beat.dialogueIds ?? [])], characterIds: [...(beat.visibleCharacterIds ?? scene.characterIds)], ...(beat.startingFrame ? { startingFrame: beat.startingFrame } : {}), ...(beat.visualContext ? {visualContext:beat.visualContext} : {}), ...(beat.framing ? { framing: beat.framing } : {}), ...(beat.composition ? { composition: beat.composition } : {}), ...(beat.continuity ? { continuity: beat.continuity } : {}), ...(beat.purpose ? { purpose: beat.purpose } : {}), expectedSeconds: beat.durationSeconds ?? seconds, ...(beat.durationSeconds !== undefined ? { recommendedSeconds: beat.durationSeconds } : {}), ...(beat.durationRationale ? { durationRationale: beat.durationRationale } : {}), camera: beat.camera ?? beat.visualAction.match(/\b(?:extreme\s+close[- ]?up|close[- ]?up|medium\s+shot|wide\s+shot|establishing\s+shot|over[- ]the[- ]shoulder)\b/i)?.[0] ?? scene.direction?.camera ?? "", ...(beat.movement ? { movement: beat.movement } : beat.visualAction.match(/\b(?:static|pan(?:ning)?|dolly|tracking|tilt(?:ing)?)\b/i)?.[0] ? { movement: beat.visualAction.match(/\b(?:static|pan(?:ning)?|dolly|tracking|tilt(?:ing)?)\b/i)![0] } : {}), wardrobe: Object.fromEntries(Object.entries(scene.direction?.wardrobe ?? {}).filter(([id]) => (beat.visibleCharacterIds ?? scene.characterIds).includes(id))), referenceIds: [] }));
}

function beatAssignmentsInvalid(scene: StudioScene): boolean {
  const lines = spokenDialogue(scene).map(line => line.id).filter((id): id is string => Boolean(id));
  const assigned = (scene.beats ?? []).flatMap(beat => beat.dialogueIds ?? []);
  return assigned.length !== lines.length || new Set(assigned).size !== assigned.length || assigned.some(id => !lines.includes(id));
}

/** Deterministic source fingerprint; future approvals can compare this snapshot. */
export function plannedShotRequirements(state: StudioState, scene: StudioScene, shot: PlannedShot): string {
  const { requirementsRevision: _revision, castReview: _castReview, narrativeReview: _narrativeReview, recommendedSeconds: _recommendation, durationRationale: _rationale, ...instructions } = shot;
  const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)])) : value;
  return JSON.stringify(canonical({ version: 1, shot: instructions, scene: { id: scene.id, visualAction: scene.visualAction ?? scene.description, direction: scene.direction, dialogue: scene.dialogues.filter(line => line.id && shot.dialogueIds.includes(line.id)).map(({ id, character, text }) => ({ id, character, text })) }, story: { premise: state.premise, world: state.world, visualStyle: state.visualStyle }, characters: state.characters.filter(character => shot.characterIds.includes(character.id)).map(({ id, appearance, referenceId, references, locked, generation }) => ({ id, appearance, referenceId, references, locked, ...(generation?.source === "trained" ? { generation } : {}) })), ...(shot.promptRecipe === "film-bible-9" ? {visualContext: resolveShotVisualContext(state,scene,shot),wardrobeDefaults:state.characters.filter(c=>shot.characterIds.includes(c.id)).map(c=>({id:c.id,wardrobe:c.wardrobeDefault})), priorWardrobe:state.scenes.map(s=>({id:s.id,wardrobe:s.direction?.wardrobe,shots:s.plannedShots?.map(p=>({id:p.id,wardrobe:p.wardrobe,resets:p.wardrobeResetIds}))}))} : {}) }));
}

/** Ingredients records resolved direction; raw scene-wide notes may concern other shots. */
export function ingredientsShotRequirements(state: StudioState, scene: StudioScene, shot: PlannedShot): string {
  const requirements = JSON.parse(plannedShotRequirements(state, scene, shot));
  // Resolved visual context and the outer prompt provenance already contain
  // the effective direction and wardrobe. Raw film and other-shot history can
  // change without changing either, so exclude those derived dependencies.
  if (requirements.scene) { delete requirements.scene.visualAction; delete requirements.scene.direction; }
  if (requirements.story) { delete requirements.story.premise; delete requirements.story.world; }
  delete requirements.priorWardrobe;
  delete requirements.wardrobeDefaults;
  return JSON.stringify(requirements);
}

export function plannedShotProblem(scene: StudioScene, shots: PlannedShot[], _allowedSeconds: readonly number[], characters: StudioCharacter[] = []): string | null {
  if (!shots.length || shots.length > 8) return "A plan needs between one and eight shots.";
  if (new Set(shots.map(shot => shot.id)).size !== shots.length) return "Shot IDs must be unique.";
  const lines = spokenDialogue(scene).map(line => line.id).filter((id): id is string => Boolean(id));
  const assigned = shots.flatMap(shot => shot.dialogueIds);
  if (assigned.length !== lines.length || new Set(assigned).size !== assigned.length || assigned.some(id => !lines.includes(id))) return "Assign every dialogue line exactly once.";
  for (const shot of shots) {
    if (shot.sceneId !== scene.id || !shot.id || !shot.visualAction.trim()) return "Every shot needs a valid scene, ID and visual action.";
    if (!Number.isFinite(shot.expectedSeconds) || shot.expectedSeconds < 0.5 || shot.expectedSeconds > 180) return "Choose an intended shot duration between 0.5 and 180 seconds.";
    const speech = scene.dialogues.filter(line => line.id && shot.dialogueIds.includes(line.id)).reduce((total, line) => total + estimateSpokenSeconds(line.text), 0);
    if (speech > speechBudgetSeconds(shot.expectedSeconds)) return "Estimated dialogue exceeds the shot duration. Reassign lines, shorten dialogue, or choose a longer available duration.";
    if (new Set(shot.characterIds).size !== shot.characterIds.length || shot.characterIds.some(id => !scene.characterIds.includes(id))) return "Shot characters must belong to the scene.";
    const compositionProblem = trainedShotCompositionProblem(characters, shot.characterIds);
    if (compositionProblem) return compositionProblem;
    if (Object.keys(shot.wardrobe).some(id => !shot.characterIds.includes(id))) return "Shot wardrobe must belong to a character in the shot.";
    if (shot.wardrobeResetIds?.some(id => !shot.characterIds.includes(id))) return "Wardrobe resets must belong to a character in the shot.";
  }
  return null;
}

/** Prepare only missing plans. Invalid dialogue or duration is reported, never discarded. */
export function prepareMissingShotPlans(state: StudioState, allowedSeconds: readonly number[], sceneId?: string, useGeneratedBeats = false) {
  const prepared: StudioScene[] = [];
  const skipped: { sceneId: string; reason: string }[] = [];
  for (const scene of state.scenes) {
    if ((sceneId && scene.id !== sceneId) || scene.plannedShots?.length) continue;
    const cast = state.characters.filter(character => scene.characterIds.includes(character.id));
    const unresolved = spokenDialogue(scene).some(line => {
      const lineId = line.id;
      if (!lineId) return true;
      const matches = cast.filter(character => character.name.trim().toLowerCase() === line.character.trim().toLowerCase()).length;
      if (matches === 1) return false;
      if (matches > 1 || !useGeneratedBeats || beatAssignmentsInvalid(scene)) return true;
      const assignments = (scene.beats ?? []).filter(beat => beat.dialogueIds?.includes(lineId));
      return assignments.length !== 1 || assignments[0].visibleCharacterIds === undefined;
    });
    if (unresolved) { skipped.push({ sceneId: scene.id, reason: "A dialogue speaker is missing or ambiguous. Add the speaker to the scene cast, or keep an unmatched voice explicitly off-screen in a valid generated shot beat." }); continue; }
    const source = useGeneratedBeats ? scene : { ...scene, beats: undefined };
    let plan: PlannedShot[] | undefined;
    let problem = "No supported shot duration is available.";
    for (const seconds of [...allowedSeconds].sort((a, b) => a - b)) {
      // Preserve individually timed beats even when their descriptions match.
      // Legacy untimed duplicate descriptions retain their established grouping.
      const redundantBeats = Boolean(scene.beats && scene.beats.length > 1 && !scene.beats.some(beat => beat.durationSeconds !== undefined) && new Set(scene.beats.map(beat => beat.visualAction.trim().toLocaleLowerCase())).size === 1);
      const candidates = useGeneratedBeats && scene.beats?.length
        ? scene.beats.some(beat => beat.durationSeconds !== undefined) ? [initialShotPlan(source, seconds)] : redundantBeats ? [initialShotPlan({ ...scene, visualAction: scene.beats![0].visualAction, beats: undefined }, seconds), initialShotPlan(source, seconds)] : [initialShotPlan(source, seconds), initialShotPlan({ ...scene, beats: undefined }, seconds)]
        : [initialShotPlan(source, seconds)];
      for (const candidate of candidates) {
        // Only infer visible cast from explicit names in this shot's visual
        // action. Dialogue speakers may be off-screen; ambiguity stays editable.
        for (const shot of candidate) {
          const beat = useGeneratedBeats ? scene.beats?.find(item => shot.id.endsWith(`:${encodeURIComponent(item.id)}`)) : undefined;
          const inference = inferVisibleCast(shot, cast);
          if (beat?.visibleCharacterIds !== undefined) { shot.castReview = visibleCastWarnings(shot, cast).length > 0 || inference.characterIds.some(id => !shot.characterIds.includes(id)); continue; }
          const objectOnly = /\b(?:close[- ]?up|insert shot)\b/i.test(`${shot.camera} ${shot.visualAction}`) && /\b(?:object|map|letter|key|clock|book|photograph|screen|door|document|watch)\b/i.test(shot.visualAction) && !/\b(?:hand|finger|thumb)\b/i.test(shot.visualAction);
          if (inference.characterIds.length || inference.offCameraIds.length || objectOnly || !inference.review) {
            shot.characterIds = inference.characterIds;
            shot.wardrobe = Object.fromEntries(Object.entries(shot.wardrobe).filter(([id]) => shot.characterIds.includes(id)));
          }
          shot.castReview = inference.review;
        }
        if (useGeneratedBeats) for (const shot of candidate) {
          const speech = scene.dialogues.filter(line => line.id && shot.dialogueIds.includes(line.id)).reduce((sum, line) => sum + estimateSpokenSeconds(line.text), 0);
          const required = Math.ceil((speech / 0.8) * 2) / 2;
          const max = Math.max(0, ...allowedSeconds);
          if (required > shot.expectedSeconds && required <= max && required <= 180) {
            shot.expectedSeconds = required;
            shot.durationRationale = `${shot.durationRationale ? `${shot.durationRationale} ` : ""}Adjusted to ${required}s to fit estimated dialogue; review pacing.`;
          }
        }
        const orderedIds = spokenDialogue(scene).map(line => line.id);
        const ordered = candidate.flatMap(shot => shot.dialogueIds).every((id, index) => id === orderedIds[index]);
        const issue = plannedShotProblem(scene, candidate, allowedSeconds, state.characters) || (!ordered ? "The saved shot beats assign dialogue out of story order. Reorder or reassign the beats in the shot editor before planning." : null);
        if (!issue) { plan = candidate; break; }
        problem = issue;
      }
      if (plan) break;
    }
    if (!plan) { skipped.push({ sceneId: scene.id, reason: problem }); continue; }
    scene.plannedShots = plan;
    prepared.push(scene);
  }
  return { prepared, skipped };
}
