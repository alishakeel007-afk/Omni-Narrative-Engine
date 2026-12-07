import type { PlannedShot, StudioCharacter, StudioScene, StudioState } from "@/types/studio";
import { resolveVisualBible } from "./visual-bible";
import { characterAppearanceText } from "./character-details";

const clean = (value?: string) => value?.trim() || "";
const comparable = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");

/** Authored setting facts only; scene narrative and reference pixels are not locations. */
export function storyboardEnvironment(state: StudioState, scene: StudioScene, shot: PlannedShot) {
  const bible = resolveVisualBible(state);
  const treatment = clean(bible.artisticTreatment) || clean(state.visualStyle);
  const setting = ([
    ["scene", clean(scene.direction?.location)],
    ["visual-bible", clean(bible.environment)],
    ["creative-brief", clean(state.creativeBrief?.setting)],
    ["world", clean(state.world)],
  ] as const).find(([, value]) => value && comparable(value) !== comparable(treatment));
  const override = clean(shot.locationOverride);
  const changedLocation = Boolean(override && comparable(override) !== comparable(setting?.[1] || ""));
  const sceneDetails = !changedLocation;
  return {
    location: override || setting?.[1] || "",
    source: override ? "shot" : setting?.[0] || "unavailable",
    sceneDetails,
    props: sceneDetails ? clean(scene.direction?.props) : "",
    lighting: sceneDetails ? clean(scene.direction?.lighting) || clean(bible.lighting) : "",
    timeOfDay: sceneDetails ? clean(scene.direction?.timeOfDay) : "",
    atmosphere: clean(state.creativeBrief?.tone),
    medium: clean(bible.medium),
    treatment,
    palette: clean(bible.colorPalette),
  };
}

/** v8 image recipe: priorities follow the requested frame, not a portrait-edit template. */
export function storyboardFrame(input: {
  state: StudioState; scene: StudioScene; shot: PlannedShot;
  cast: StudioCharacter[]; wardrobe: Record<string, string>;
  correctionCharacterId?: string; identityCorrection?: string; wardrobeCorrection?: string;
}) {
  const { state, scene, shot, cast, wardrobe } = input;
  const environment = storyboardEnvironment(state, scene, shot);
  const identity = cast.map(person => `${person.name}: ${characterAppearanceText(person).trim()}${wardrobe[person.id] ? `; wears ${wardrobe[person.id]}` : ""}`).join("; ");
  const correctionTarget = cast.find(person => person.id === input.correctionCharacterId)?.name || input.correctionCharacterId;
  // background is a scene-wide extras/crowd field, not a physical room-layout field.
  // Its people must be deliberately established in the shot, never imported implicitly.
  const opening = clean(shot.startingFrame) || shot.visualAction.trim();
  const lines = [
    `Physical setting: ${environment.location || "not specified in the authored setting"}. Build this shot in that setting.`,
    cast.length ? `Visible cast: exactly ${cast.map(person => person.name).join(" and ")}, with background figures only when explicitly described in this shot's opening state or composition.` : "Visible subjects: the specified object or environment only.",
    identity ? `Identity and wardrobe: ${identity}. Identity traits describe the people, not their pose or framing; the described wardrobe takes priority over reference clothing.` : "",
    input.identityCorrection ? `Identity correction for ${correctionTarget}: ${input.identityCorrection}` : "",
    input.wardrobeCorrection ? `Wardrobe correction for ${correctionTarget}: ${input.wardrobeCorrection}` : "",
    `Opening state: ${opening}. Depict this single initial instant, with later reactions and motion still to occur.`,
    environment.props ? `Relevant props and furniture, when visible within this framing: ${environment.props}.` : "Props: use the objects established in the opening state.",
    cast.length ? "Spatial relationships: retain the person-to-object positions and contact described in the opening state." : "Spatial relationships: arrange the objects as described in the opening state and camera composition.",
    `Camera: ${shot.camera || "as planned"}${shot.framing ? `; framing ${shot.framing}` : ""}${shot.composition ? `; composition ${shot.composition}` : ""}.`,
    [environment.lighting && `Lighting: ${environment.lighting}`, environment.timeOfDay && `Time of day: ${environment.timeOfDay}`, environment.atmosphere && `Atmosphere: ${environment.atmosphere}`].filter(Boolean).join(". "),
    [environment.medium && `Medium: ${environment.medium}`, environment.treatment && `Visual treatment: ${environment.treatment}`, environment.palette && `Visual palette: ${environment.palette}`].filter(Boolean).join(". "),
    shot.continuity ? `Continuity: ${shot.continuity}. Keep established setting facts while allowing the planned view and visible portion of the room to change.` : "",
    cast.length ? "Use the named references for facial identity and hair. Compose the setting, posture, expression, lighting and camera from this shot's text." : "",
  ];
  return { prompt: [...new Set(lines.map(line => line.trim()).filter(Boolean))].join("\n"), environment };
}
