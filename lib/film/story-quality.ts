import { sceneSpeechFit, estimateSpokenSeconds, speechBudgetSeconds } from "./dialogue";
import { spokenDialogue } from "@/types/studio";
import { clipSeconds } from "./duration";
import { runtimePlanSummary } from "./runtime-plan";
import { STORY_QUALITY_CRITERIA, STORY_QUALITY_REVIEW_THRESHOLD, STORY_QUALITY_WEIGHTS, type StoryCriterionId } from "./story-quality-policy";
import type { NarrativeEvent, StoryFinding, StudioScene, StudioState } from "@/types/studio";
import type { StorySemanticResponse } from "./story-quality-contract";

const severityOrder: Record<StoryFinding["severity"], number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  insufficient: 4,
};

let localFindingSequence = 0;
function finding(input: Omit<StoryFinding, "id">): StoryFinding {
  // Browsers on a LAN over HTTP may not expose randomUUID. These IDs only
  // identify local findings; server-persisted records still use Web Crypto.
  const id = globalThis.crypto?.randomUUID?.() ?? `local-${Date.now()}-${++localFindingSequence}`;
  return { id, ...input };
}

function normalized(value: string) {
  return value.trim().toLocaleLowerCase();
}

function eventException(event: NarrativeEvent, related?: NarrativeEvent) {
  return event.intentionalChange || event.action === "restore" || event.action === "transform" ||
    related?.intentionalChange ||
    related?.action === "restore" || related?.action === "transform";
}

function eventText(event: NarrativeEvent) {
  return [event.before, event.after, event.attribute].filter(Boolean).join(" ");
}

function unavailableState(value: string) {
  return /\b(destroyed|broken beyond repair|irreparably broken|lost|unavailable|consumed|depleted|irrecoverable)\b/i.test(value);
}

function sceneSeconds(scene: StudioScene, state: StudioState) {
  return clipSeconds(scene.requestedSeconds ?? state.clipSeconds);
}

export function validateStoryDeterministically(state: StudioState): StoryFinding[] {
  const findings: StoryFinding[] = [];
  const scenes = Array.isArray(state.scenes) ? state.scenes : [];
  const characters = Array.isArray(state.characters) ? state.characters : [];
  const runtime = runtimePlanSummary({ scenes, storyPlan: state.storyPlan });
  if (runtime.significant) findings.push(finding({ source:"structural", severity:"high", code:"film.duration.target-mismatch", message:runtime.notice, sceneIds:scenes.map(scene=>scene.id), evidence:`${runtime.planned}s planned; ${runtime.target}s requested`, suggestion:"Review and expand the production plan before generating media. Add meaningful cinematic coverage and dialogue rather than stretching every shot." }));
  const sceneIds = new Set<string>();
  const characterIds = new Set(characters.map((character) => character.id).filter(Boolean));
  const seenCharacterIds = new Set<string>();
  const events = new Map<string, { event: NarrativeEvent; sceneId: string; sceneIndex: number }>();
  const eventIds = new Set<string>();

  for (const [index, scene] of scenes.entries()) {
    if (!scene.id?.trim()) findings.push(finding({
      source: "structural", severity: "critical", code: "scene.id.missing",
      message: `Scene ${index + 1} has no stable identifier.`, sceneIds: [],
      evidence: `Scene position ${index + 1}`, suggestion: "Restore or assign a stable scene identifier before refining this story.",
    }));
    else if (sceneIds.has(scene.id)) findings.push(finding({
      source: "structural", severity: "critical", code: "scene.id.duplicate",
      message: `Scene identifier "${scene.id}" is used more than once.`, sceneIds: [scene.id],
      evidence: `Duplicate scene identifier: ${scene.id}`, suggestion: "Give each scene a unique stable identifier.",
    }));
    else sceneIds.add(scene.id);

    if (!scene.title?.trim()) findings.push(finding({
      source: "structural", severity: "high", code: "scene.title.missing",
      message: `Scene ${index + 1} is missing a title.`, sceneIds: scene.id ? [scene.id] : [],
      evidence: `Scene ${index + 1} title is empty.`, suggestion: "Add a concise scene title.",
    }));
    if (!(scene.visualAction ?? scene.description)?.trim()) findings.push(finding({
      source: "structural", severity: "critical", code: "scene.action.missing",
      message: `Scene ${index + 1} has no visual action.`, sceneIds: scene.id ? [scene.id] : [],
      evidence: `Scene ${index + 1} has neither visualAction nor description.`, suggestion: "Describe what the camera can see happening in this scene.",
    }));
    const refs = new Set<string>();
    for (const characterId of scene.characterIds ?? []) {
      if (refs.has(characterId)) findings.push(finding({
        source: "structural", severity: "high", code: "scene.character.duplicate",
        message: `Scene "${scene.title || index + 1}" lists the same character more than once.`, sceneIds: [scene.id],
        evidence: `Repeated character id: ${characterId}`, suggestion: "Remove the duplicate character reference.",
      }));
      refs.add(characterId);
      if (!characterIds.has(characterId)) findings.push(finding({
        source: "structural", severity: "high", code: "scene.character.invalid",
        message: `Scene "${scene.title || index + 1}" references a character that does not exist.`, sceneIds: [scene.id],
        evidence: `Unknown character id: ${characterId}`, suggestion: "Choose an existing character or remove this cast reference.",
      }));
    }

    const castNames = characters.filter((character) => refs.has(character.id)).map((character) => normalized(character.name));
    for (const line of scene.dialogues ?? []) {
      if (!line.text?.trim()) findings.push(finding({
        source: "structural", severity: "medium", code: "dialogue.text.missing",
        message: `Scene "${scene.title || index + 1}" contains an empty dialogue line.`, sceneIds: [scene.id],
        evidence: `Speaker: ${line.character || "unknown"}; dialogue text is empty.`, suggestion: "Add the spoken line or remove the empty dialogue entry.",
      }));
      if (!/^(narrator|voice ?over|voice|narration|announcer)$/i.test(line.character?.trim() || "") &&
          !characters.some((character) => normalized(character.name) === normalized(line.character || ""))) {
        findings.push(finding({
          source: "structural", severity: "high", code: "dialogue.character.invalid",
          message: `Dialogue in "${scene.title || index + 1}" is assigned to an unknown character.`, sceneIds: [scene.id],
          evidence: `Unknown dialogue speaker: ${line.character || "(empty)"}`, suggestion: "Assign the line to a saved character.",
        }));
      } else if (castNames.length && !/^(narrator|voice ?over|voice|narration|announcer)$/i.test(line.character?.trim() || "") && !castNames.includes(normalized(line.character))) {
        findings.push(finding({
          source: "structural", severity: "medium", code: "dialogue.character.not-in-scene",
          message: `A speaker in "${scene.title || index + 1}" is not listed in that scene's cast.`, sceneIds: [scene.id],
          evidence: `Speaker "${line.character}" is absent from the scene characterIds.`, suggestion: "Add the speaker to the scene cast or reassign the dialogue.",
        }));
      }
    }

    if (scene.plannedShots?.length) {
      const lines = spokenDialogue(scene); const assigned = scene.plannedShots.flatMap(shot => shot.dialogueIds ?? []);
      const expected = lines.map(line => line.id).filter((id): id is string => Boolean(id));
      const duplicate = assigned.filter((id, position) => assigned.indexOf(id) !== position);
      const missing = expected.filter(id => !assigned.includes(id));
      const unknown = assigned.filter(id => !expected.includes(id));
      if (duplicate.length || missing.length || unknown.length || expected.length !== lines.length) findings.push(finding({ source: "structural", severity: "high", code: "dialogue.shot.assignment", message: `Dialogue assignments in "${scene.title || index + 1}" need review.`, sceneIds: [scene.id], evidence: `${duplicate.length} duplicate, ${missing.length} unassigned, ${unknown.length} unknown assignments; ${lines.length - expected.length} lines without IDs.`, suggestion: "Assign every spoken line to one shot exactly once, in story order." }));
      if (!duplicate.length && !missing.length && !unknown.length && assigned.some((id, position) => id !== expected[position])) findings.push(finding({ source: "structural", severity: "high", code: "dialogue.shot.order", message: `Dialogue in "${scene.title || index + 1}" is assigned out of story order.`, sceneIds: [scene.id], evidence: "Shot dialogue order differs from scene dialogue order.", suggestion: "Arrange assigned lines in their original sequence." }));
      scene.plannedShots.forEach((shot, shotIndex) => {
        if (!Number.isFinite(shot.expectedSeconds) || shot.expectedSeconds <= 0) { findings.push(finding({ source:"structural", severity:"high", code:"dialogue.shot.duration.invalid", message:`Shot ${shotIndex + 1} in "${scene.title || index + 1}" has an invalid duration.`, sceneIds:[scene.id], evidence:"The requested shot duration is missing or invalid.", suggestion:"Choose a supported duration for the shot." })); return; }
        const speech = lines.filter(line => line.id && (shot.dialogueIds ?? []).includes(line.id)).reduce((sum,line) => sum + estimateSpokenSeconds(line.text), 0);
        const budget = speechBudgetSeconds(shot.expectedSeconds);
        if (speech > budget) findings.push(finding({ source:"structural", severity:"high", code:"dialogue.duration.exceeds-budget", message:`Dialogue in shot ${shotIndex + 1} of "${scene.title || index + 1}" exceeds its estimated speech budget.`, sceneIds:[scene.id], evidence:`${speech.toFixed(1)} estimated speech seconds exceed ${budget.toFixed(1)} seconds available in the ${shot.expectedSeconds.toFixed(1)}-second shot.`, suggestion:"Shorten or reassign dialogue, or choose a supported shot duration; leave time for action." }));
      });
    } else {
      const fit = sceneSpeechFit(scene, sceneSeconds(scene, state));
      if (fit.overBudget) findings.push(finding({ source: "structural", severity: "high", code: "dialogue.duration.exceeds-budget", message: `Dialogue in "${scene.title || index + 1}" exceeds the estimated speech budget.`, sceneIds: [scene.id], evidence: `${fit.estimatedSeconds.toFixed(1)} estimated speech seconds exceed ${fit.budgetSeconds.toFixed(1)} seconds available.`, suggestion: "Shorten dialogue, split the exchange across scenes, or choose a supported longer scene duration." }));
    }
    for (const event of scene.narrativeEvents ?? []) {
      if (!event.id?.trim()) {
        findings.push(finding({
          source: "structural", severity: "high", code: "event.id.missing",
          message: `A narrative event in "${scene.title || index + 1}" has no stable identifier.`, sceneIds: [scene.id],
          evidence: `Event entity: ${event.entityId || "(missing)"}`, suggestion: "Assign a stable event identifier.",
        }));
      } else if (eventIds.has(event.id)) {
        findings.push(finding({
          source: "structural", severity: "high", code: "event.id.duplicate",
          message: `Narrative event identifier "${event.id}" is duplicated.`, sceneIds: [scene.id],
          evidence: `Duplicate event identifier: ${event.id}`, suggestion: "Give each event a unique identifier.",
        }));
      } else {
        eventIds.add(event.id);
        events.set(event.id, { event, sceneId: scene.id, sceneIndex: index });
      }
    }
  }

  for (const character of characters) {
    if (!character.id?.trim()) findings.push(finding({
      source: "structural", severity: "critical", code: "character.id.missing",
      message: `Character "${character.name || "unnamed"}" has no stable identifier.`, sceneIds: [],
      evidence: `Character name: ${character.name || "(empty)"}`, suggestion: "Restore or assign a stable character identifier.",
    }));
    else if (seenCharacterIds.has(character.id)) findings.push(finding({
      source: "structural", severity: "critical", code: "character.id.duplicate",
      message: `Character identifier "${character.id}" is duplicated.`, sceneIds: [],
      evidence: `Duplicate character identifier: ${character.id}`, suggestion: "Give each character a unique stable identifier.",
    }));
    else seenCharacterIds.add(character.id);
    if (!character.name?.trim()) findings.push(finding({
      source: "structural", severity: "high", code: "character.name.missing",
      message: "A character is missing a name.", sceneIds: [],
      evidence: `Character id: ${character.id || "(missing)"}`, suggestion: "Add a name for this character.",
    }));
  }

  const eventOrder = new Map([...events].map(([id, value]) => [id, value]));
  for (const [eventId, location] of events) {
    const event = location.event;
    if (event.entityType === "character" && !characterIds.has(event.entityId)) findings.push(finding({
      source: "structural", severity: "high", code: "event.character.invalid",
      message: `Event "${eventId}" refers to a character that does not exist.`, sceneIds: [location.sceneId],
      evidence: `Unknown character id: ${event.entityId}`, suggestion: "Link the event to an existing character or correct its entity type.",
    }));
    for (const dependencyId of event.dependsOn ?? []) {
      const dependency = eventOrder.get(dependencyId);
      if (!dependency) findings.push(finding({
        source: "structural", severity: "high", code: "event.dependency.missing",
        message: `Event "${eventId}" depends on a missing event.`, sceneIds: [location.sceneId],
        evidence: `Missing dependency event id: ${dependencyId}`, suggestion: "Restore the referenced event or remove the invalid dependency.",
      }));
      else if (dependency.sceneIndex > location.sceneIndex &&
          event.timeContext === "linear" && dependency.event.timeContext === "linear" &&
          !eventException(event, dependency.event)) findings.push(finding({
        source: "structural", severity: "medium", code: "event.dependency.order",
        message: `Event "${eventId}" depends on an event presented later in a linear sequence.`, sceneIds: [dependency.sceneId, location.sceneId],
        evidence: `${eventId} depends on ${dependencyId}, which appears in a later scene.`,
        suggestion: "Reorder the events, add an intentional non-linear/flashback context, or correct the dependency.",
      }));
    }
  }

  const visiting = new Set<string>();
  const visited = new Set<string>();
  const reportedCycles = new Set<string>();
  function visitEvent(eventId: string, path: string[]) {
    if (visiting.has(eventId)) {
      const start = path.indexOf(eventId);
      const cycle = path.slice(start).sort();
      const key = cycle.join("|");
      if (!reportedCycles.has(key)) {
        reportedCycles.add(key);
        const cycleScenes = cycle.map((id) => eventOrder.get(id)?.sceneId).filter((id): id is string => Boolean(id));
        findings.push(finding({
          source: "structural", severity: "high", code: "event.dependency.cycle",
          message: "Narrative event dependencies contain a cycle.", sceneIds: [...new Set(cycleScenes)],
          evidence: `Dependency cycle: ${cycle.join(" -> ")}`,
          suggestion: "Remove or correct one of the circular event dependencies.",
        }));
      }
      return;
    }
    if (visited.has(eventId)) return;
    visiting.add(eventId);
    const event = eventOrder.get(eventId)?.event;
    for (const dependencyId of event?.dependsOn ?? []) if (eventOrder.has(dependencyId)) visitEvent(dependencyId, [...path, eventId]);
    visiting.delete(eventId);
    visited.add(eventId);
  }
  for (const eventId of eventOrder.keys()) visitEvent(eventId, []);

  const orderedEvents = [...events.values()].sort((left, right) => left.sceneIndex - right.sceneIndex);
  function predecessors(location: { event: NarrativeEvent; sceneId: string; sceneIndex: number }) {
    const result: typeof orderedEvents = [];
    const seen = new Set<string>();
    function collect(event: NarrativeEvent) {
      for (const id of event.dependsOn ?? []) {
        const dependency = eventOrder.get(id);
        if (!dependency || seen.has(id)) continue;
        seen.add(id);
        result.push(dependency);
        collect(dependency.event);
      }
    }
    collect(location.event);
    if (location.event.timeContext === "linear") {
      for (const prior of orderedEvents
        .filter((item) => item.sceneIndex < location.sceneIndex && item.event.timeContext === "linear")
        .sort((a, b) => b.sceneIndex - a.sceneIndex)) {
        if (!seen.has(prior.event.id)) {
          seen.add(prior.event.id);
          result.push(prior);
        }
      }
    }
    return result;
  }
  for (const location of orderedEvents) {
    const event = location.event;
    if (!event.entityId?.trim() || !event.attribute?.trim() || !event.after?.trim()) continue;
    const priorEvents = predecessors(location);
    const key = `${event.entityType}:${normalized(event.entityId)}:${normalized(event.attribute)}`;
    const previous = priorEvents.find((prior) =>
      `${prior.event.entityType}:${normalized(prior.event.entityId)}:${normalized(prior.event.attribute)}` === key,
    );
    if (previous && !eventException(event, previous.event) && event.before?.trim() &&
        normalized(event.before) !== normalized(previous.event.after)) {
      findings.push(finding({
        source: "structural", severity: "high", code: event.entityType === "character" ? "character.state.contradiction" : "object.state.contradiction",
        message: `${event.entityType === "character" ? "Character" : "Object"} state changes conflict with the prior structured event.`,
        sceneIds: [previous.sceneId, location.sceneId],
        evidence: `Earlier: ${eventText(previous.event)}; later precondition: ${event.before}`,
        suggestion: "Reconcile the explicit state transition, or mark the change as an intentional restoration, transformation, flashback, or non-linear event.",
      }));
    }
    const availability = event.entityType === "object" ? priorEvents.find((prior) =>
      prior.event.entityType === "object" &&
      normalized(prior.event.entityId) === normalized(event.entityId) &&
      (["establish", "change", "destroy", "restore", "transform"].includes(prior.event.action ?? "") ||
        unavailableState(prior.event.after)),
    ) : undefined;
    if (event.entityType === "object" && event.action === "use" && availability &&
        (availability.event.action === "destroy" || unavailableState(availability.event.after)) &&
        !eventException(event, availability.event)) {
      findings.push(finding({
        source: "structural", severity: "critical", code: "object.used-after-destruction",
        message: `The story uses "${event.entityId}" after its structured state marks it unavailable.`,
        sceneIds: [availability.sceneId, location.sceneId],
        evidence: `Earlier state: ${availability.event.after}; later event: ${eventText(event)}`,
        suggestion: "Restore or replace the object in a supported event first, or revise the later action.",
      }));
    } else if (event.entityType === "object" && event.action === "use" && !availability) {
      findings.push(finding({
        source: "structural", severity: "insufficient", code: "object.state.insufficient-evidence",
        message: `There is not enough structured state history to assess whether "${event.entityId}" is available here.`,
        sceneIds: [location.sceneId],
        evidence: `Use event: ${eventText(event)}`,
        suggestion: "Add explicit prior state events if object availability is important; no contradiction is asserted.",
      }));
    }
  }

  if (state.storyPlan?.sceneCount !== undefined && scenes.length !== state.storyPlan.sceneCount) findings.push(finding({
    source: "structural", severity: "medium", code: "requirement.scene-count",
    message: "The saved story does not meet its structured scene-count requirement.", sceneIds: scenes.map((scene) => scene.id),
    evidence: `Required ${state.storyPlan.sceneCount} scenes; found ${scenes.length}.`, suggestion: "Adjust the scene list to match the saved scene-count requirement.",
  }));
  if (state.storyPlan?.characterCount !== undefined && characters.length !== state.storyPlan.characterCount) findings.push(finding({
    source: "structural", severity: "medium", code: "requirement.character-count",
    message: "The saved cast does not meet its structured character-count requirement.", sceneIds: [],
    evidence: `Required ${state.storyPlan.characterCount} characters; found ${characters.length}.`, suggestion: "Adjust the cast to match the saved character-count requirement.",
  }));

  const deduplicated = new Map<string, StoryFinding>();
  for (const item of findings) {
    const key = `${item.code}:${item.sceneIds.join(",")}:${item.evidence}`;
    if (!deduplicated.has(key)) deduplicated.set(key, item);
  }
  return [...deduplicated.values()].sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity]);
}

export function storyWeightsAreValid(weights: Record<string, number>) {
  const ids = Object.keys(STORY_QUALITY_WEIGHTS);
  return Object.keys(weights).length === ids.length &&
    ids.every((id) => Number.isFinite(weights[id]) && weights[id] >= 0) &&
    Object.values(weights).reduce((sum, weight) => sum + weight, 0) === 100;
}

export function scoreStoryCriteria(
  criteria: { id: StoryCriterionId; rating: number }[],
  weights: Record<StoryCriterionId, number> = STORY_QUALITY_WEIGHTS,
) {
  if (!storyWeightsAreValid(weights)) throw new RangeError("Story quality weights must be non-negative and sum to 100.");
  const byId = new Map(criteria.map((criterion) => [criterion.id, criterion.rating]));
  if (byId.size !== criteria.length ||
      criteria.some((criterion) => !Number.isInteger(criterion.rating) || criterion.rating < 0 || criterion.rating > 100) ||
      Object.keys(weights).some((id) => !byId.has(id as StoryCriterionId))) return undefined;
  return Math.round(Object.entries(weights).reduce((sum, [id, weight]) =>
    sum + (byId.get(id as StoryCriterionId) ?? 0) * weight / 100, 0) * 10) / 10;
}

export function createSemanticFindings(response: StorySemanticResponse): StoryFinding[] {
  const findings: StoryFinding[] = [];
  for (const criterion of response.criteria) {
    for (const weakness of criterion.weaknesses) findings.push(finding({
      source: "semantic",
      severity: weakness.severity,
      code: `semantic.${criterion.id}`,
      criterionId: criterion.id,
      message: weakness.issue,
      sceneIds: [...new Set(weakness.sceneIds)],
      evidence: weakness.excerpt,
      suggestion: weakness.improvement,
    }));
  }
  return findings.sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity]);
}

export function storyQualityReviewRequired(score: number | undefined) {
  return score !== undefined && score < STORY_QUALITY_REVIEW_THRESHOLD;
}

export function storySceneEvidence(scene: StudioScene) {
  return [
    scene.title,
    scene.visualAction ?? scene.description,
    ...(scene.dialogues ?? []).map((line) => `${line.character}: ${line.text}`),
    ...(scene.narrativeEvents ?? []).map(eventText),
  ].filter(Boolean).join("\n");
}

export function verifySemanticEvidence(response: StorySemanticResponse, state: StudioState) {
  const scenes = new Map(state.scenes.map((scene) => [scene.id, scene]));
  for (const criterion of response.criteria) for (const weakness of criterion.weaknesses) {
    if (weakness.sceneIds.some((id) => !scenes.has(id))) return `Unknown scene id cited: ${weakness.sceneIds.find((id) => !scenes.has(id))}`;
    const haystacks = weakness.sceneIds.length
      ? weakness.sceneIds.map((id) => storySceneEvidence(scenes.get(id)!))
      : [
          state.premise,
          state.roughIdea ?? "",
          state.sourceScript ?? "",
          ...state.scenes.map(storySceneEvidence),
        ];
    if (!haystacks.some((text) => text.toLocaleLowerCase().includes(weakness.excerpt.toLocaleLowerCase()))) return `Unsupported story excerpt: ${weakness.excerpt}`;
  }
  return null;
}

export function criteriaLabels() {
  return new Map(STORY_QUALITY_CRITERIA.map(({ id, label }) => [id, label]));
}
