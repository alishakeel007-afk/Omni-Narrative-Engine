import type { PlannedShot, StudioScene, StudioState } from "@/types/studio";

/** v1 context uses explicit shot/scene facts only. Unknown stays unknown. */
export function resolveShotVisualContext(state: StudioState, scene: StudioScene, shot: PlannedShot) {
  const visible = shot.characterIds.map(id => state.characters.find(c => c.id === id)).filter((c): c is StudioState["characters"][number] => Boolean(c));
  const dialogue = shot.dialogueIds.map(id => scene.dialogues.find(line => line.id === id)).filter((line): line is StudioScene["dialogues"][number] => Boolean(line));
  const locationId = shot.visualContext?.locationId?.trim();
  const earlier = state.scenes.flatMap(s => (s.plannedShots ?? []).map(p => ({scene:s,shot:p})));
  const position = earlier.findIndex(item => item.scene.id===scene.id && item.shot.id===shot.id);
  const recurring = locationId && position >= 0 ? earlier.slice(0,position).reverse().find(item=>item.shot.visualContext?.locationId===locationId && item.shot.visualContext.location?.trim())?.shot.visualContext?.location?.trim() : undefined;
  const shotLocation = shot.locationOverride?.trim() || shot.visualContext?.location?.trim() || recurring;
  const sceneLocation = scene.direction?.location?.trim();
  // A film-wide creative brief is not a scene location, even when copied there by older planners.
  const global = [state.creativeBrief?.setting, state.visualBible?.environment].some(value => value?.trim() && value.trim() === sceneLocation);
  const location = shotLocation || (!global ? sceneLocation : "") || "";
  const warnings: string[] = [];
  const missing = (value?: string) => !value?.trim() || /^(?:unknown|unspecified|n\/?a|not applicable|as directed|same|tbd|shot-specific place)$/i.test(value.trim());
  if (missing(location)) warnings.push("A shot-specific location is not available. Review the opening frame and set a location before production.");
  if (missing(shot.startingFrame)) warnings.push("Starting frame is missing. Review the initial pose and relevant prop contact.");
  if (missing(shot.camera)) warnings.push("Camera direction is missing. Choose the intended framing before production.");
  const nonVisible = state.characters.filter(person=>!shot.characterIds.includes(person.id));
  for(const person of nonVisible) {
    const escaped=person.name.trim().replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
    if (escaped && new RegExp(`\\b${escaped}\\b`,"i").test(shot.composition || "")) warnings.push(`Composition mentions ${person.name}, who is not in the visible cast. Review whether the composition belongs to another character.`);
  }
  const initial=shot.startingFrame || "", action=shot.visualAction || "";
  if (/\bphone\b.{0,45}\b(?:ear|against.*ear)\b|\bphone\b.{0,45}\bear\b/i.test(initial) && /\b(?:star(?:e|es|ing)|look(?:s|ing)?)\b.{0,35}\bphone\b.{0,20}\bscreen\b/i.test(action) && !/\b(?:lower|move|turn|pull|remove|away)\w*\b/i.test(action)) warnings.push("The phone starts at the ear but the action looks at its screen without a clear movement. Review the transition.");
  const vc=shot.visualContext;
  return {version:"shot-visual-context-v1" as const, locationId:locationId || "", location, locationSource:shot.locationOverride?.trim() ? "shot override" : vc?.location?.trim() ? "shot planning" : recurring ? "earlier matching location" : location ? "scene direction" : "unresolved", timeOfDay:vc?.timeOfDay?.trim() || scene.direction?.timeOfDay?.trim() || "", lighting:vc?.lighting?.trim() || scene.direction?.lighting?.trim() || "", weather:vc?.weather?.trim() || "", transition:vc?.transition?.trim() || "", essentialText:vc?.essentialText || "", props:scene.direction?.props?.trim() || "", opening:shot.startingFrame?.trim() || shot.visualAction, action:shot.visualAction, camera:shot.camera, framing:shot.framing, movement:shot.movement, composition:shot.composition, continuity:shot.continuity?.trim() || (vc?.transition?.trim() ? "Preserve the stated transition and the established identity, wardrobe and relevant props." : "Maintain the established location, lighting, wardrobe and relevant props throughout this shot unless the action explicitly changes them."), visible, dialogue, offscreen:dialogue.filter(line=>!visible.some(person=>person.name.trim().toLowerCase()===line.character.trim().toLowerCase())), warnings};
}
