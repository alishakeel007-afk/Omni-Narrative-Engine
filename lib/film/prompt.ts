import type {
  FilmLanguage,
  StudioCharacter,
  StudioDialogue,
  StudioScene,
  StudioState,
} from "@/types/studio";
import { spokenDialogue } from "@/types/studio";
import { estimateSpokenSeconds } from "./dialogue";

/** Official guidance: https://docs.ltx.io/api-documentation/implementation-guides/prompting-guide */
export const LTX_PROMPT_GUIDANCE = "Write LTX 2.5 prompts as chronological, present-tense cinematic prose. Establish the shot, scene, concrete action, recurring subjects, camera movement and audio. For image-to-video the opening image defines the setting and composition; animate it without replacing its background. A five-second clip is one continuous shot in one setting, even if a draft contains multiple beats. Keep every speaking character's face and mouth visible and describe their lips and jaw articulating their exact quoted dialogue. Speech comes from the visible speaker, never a voiceover. Longer scenes may use explicitly requested cuts with continuous sound. Do not invent speech or unrequested cuts.";

export const singleShotClip = (seconds: number) => seconds <= 121 / 24 + 0.001;

/** Render short drafts as one performance while preserving every spoken line. */
function performanceScene(scene: StudioScene, seconds: number): StudioScene {
  if (!singleShotClip(seconds)) return scene;
  return { ...scene, direction: { ...scene.direction,
    camera: spokenDialogue(scene).length
      ? "One steady medium close-up holding the speaking characters in the same frame, with their faces and mouths clearly visible throughout."
      : "One continuous view of the authored action in the same setting for the entire take.",
  } };
}

/**
 * Builds the generation prompt for one clip.
 *
 * A clip is always ONE source video. When a scene has beats, those beats are
 * cuts *inside* that one video, described as chronological prose with explicit
 * cut markers — not as pipe-separated fragments, and not as several jobs. The
 * editor splits the resulting video at the cuts afterwards.
 */

export type ResolvedBeat = {
  id: string;
  visualAction: string;
  lines: StudioDialogue[];
  startSeconds: number;
  endSeconds: number;
};

/** A short distinguishing phrase, repeated at each cut so identity holds. */
export function shortDescriptor(appearance: string) {
  const first = appearance.trim().split(/(?<=[.;])\s+/)[0] || appearance.trim();
  return first.length > 140 ? `${first.slice(0, 137).trimEnd()}…` : first;
}

function linesFor(scene: StudioScene, ids: string[] | undefined) {
  const spoken = spokenDialogue(scene);
  if (!ids) return spoken;
  const byId = new Map(spoken.map((line) => [line.id, line]));
  return ids.map((id) => byId.get(id)).filter((line): line is StudioDialogue => Boolean(line));
}

/**
 * Lays the scene out on the clip's timeline.
 *
 * Beat lengths are weighted by how much speech each beat carries, with a floor
 * so a silent beat still gets screen time. The resulting times are a direction
 * to the model, not a guarantee — the measured take length is what the editor
 * and export use.
 */
export function resolveBeats(
  scene: StudioScene,
  language: FilmLanguage,
  clipSeconds: number,
): ResolvedBeat[] {
  if (singleShotClip(clipSeconds)) return [{
    id: scene.id,
    visualAction: scene.beats?.[0]?.visualAction || scene.visualAction || scene.description || "",
    lines: spokenDialogue(scene), startSeconds: 0, endSeconds: clipSeconds,
  }];
  const beats = scene.beats?.length
    ? scene.beats
    : [{ id: scene.id, visualAction: scene.visualAction ?? scene.description ?? "", dialogueIds: undefined }];
  const resolved = beats.map((beat) => ({
    id: beat.id,
    visualAction: beat.visualAction || scene.visualAction || scene.description || "",
    lines: linesFor(scene, beat.dialogueIds),
  }));
  const weights = resolved.map(
    (beat) =>
      Math.max(
        0.6,
        beat.lines.reduce((total, line) => total + estimateSpokenSeconds(line.text, language), 0),
      ),
  );
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let cursor = 0;
  return resolved.map((beat, index) => {
    const span = (weights[index] / total) * clipSeconds;
    const startSeconds = cursor;
    cursor = index === resolved.length - 1 ? clipSeconds : cursor + span;
    return { ...beat, startSeconds, endSeconds: cursor };
  });
}

function castBlock(cast: StudioCharacter[]) {
  if (!cast.length) return "";
  return `The cast is ${cast.map(character => `${character.name}, ${shortDescriptor(character.appearance)}`).join("; ")}.`;
}

function speechLine(
  line: StudioDialogue,
  cast: StudioCharacter[],
  language: FilmLanguage,
) {
  const character = cast.find((item) => item.name === line.character);
  // The descriptor is repeated at every cut on purpose: it is what keeps the
  // same face on the same voice across a cut.
  const detail = character ? ` (${shortDescriptor(character.appearance)})` : "";
  const tongue = language === "ur" ? " in Urdu" : "";
  return `${line.character}${detail} is visibly speaking on camera and says exactly${tongue}: ${JSON.stringify(line.text)}. Their lips, jaw and cheeks visibly articulate each word in sync with their own voice; the mouth stays unobstructed and the other characters listen with relaxed, closed mouths`;
}

function audioDirection(
  language: FilmLanguage,
  hasSpeech: boolean,
  multiShot: boolean,
  suppliedSpeech: boolean,
) {
  const continuity = multiShot
    ? " One single mixed soundtrack runs across the whole video: ambience and score continue unbroken through every cut, with no silence, no restart and no level jump at a cut."
    : "";
  if (!hasSpeech) {
    // Deliberately unconditional. The older wording ("unless explicitly
    // requested") left an opening the model could take.
    return `\nSound: this video contains NO speech of any kind. No dialogue, no voiceover, no narration, no whispering, singing, chanting, crowd chatter and no off-screen or background voices. Generate only environmental sound and, if it suits the scene, a quiet score. Do not render subtitles or captions.${continuity}`;
  }
  if (suppliedSpeech) {
    return `\nSound: the speech track is supplied and must be preserved exactly as given — do not re-speak, re-time, translate, extend or add to it. Match mouth movement to the supplied speech. Add only environmental sound and, if it suits the scene, a quiet score kept well under the voice. Do not add any other voice. Do not render subtitles or captions.${continuity}`;
  }
  return `\nSound: the on-screen characters speak the quoted lines with synchronized mouth movement. The voice belongs to the visible person whose lips are moving; it is not background narration or an off-screen voice. Generate exactly the written words, with clear natural articulation, followed by a brief relaxed pause. Keep ambience and any requested music underneath the dialogue. Do not render subtitles or captions.${continuity}`;
}

export type FilmPromptInput = {
  imageConditioned?: boolean;
  state: Pick<StudioState, "world" | "visualStyle" | "characters"> & Partial<Pick<StudioState, "scenes">>;
  scene: StudioScene;
  language: FilmLanguage;
  /** The length actually being requested, already snapped to the frame grid. */
  clipSeconds: number;
  /** True on the Urdu path, where speech is sent to the worker as audio. */
  suppliedSpeech?: boolean;
  /** Extra direction, e.g. defect corrections from a rejected take. */
  instructions?: string;
};

export function buildFilmPrompt({
  state,
  scene,
  language,
  clipSeconds,
  suppliedSpeech = false,
  instructions,
  imageConditioned = false,
}: FilmPromptInput) {
  const cast = state.characters.filter((character) => scene.characterIds.includes(character.id));
  const beats = resolveBeats(scene, language, clipSeconds);
  const multiShot = beats.length > 1;
  const hasSpeech = beats.some((beat) => beat.lines.length > 0);
  const style = (state.visualStyle || state.world || "").trim();
  const direction = sceneDirectionText(state, performanceScene(scene, clipSeconds));
  const length = clipSeconds.toFixed(1);

  const header = multiShot
    ? `This is one ${length}-second scene at 24 frames per second, with ${beats.length} connected shots in chronological order.`
    : `This is ONE continuous ${length}-second take at 24 frames per second, with no cuts.`;

  const body = beats
    .map((beat, index) => {
      const label = index === 0 ? "The shot opens as" : "A hard cut transitions to the next view as";
      const speech = beat.lines.map((line) => speechLine(line, cast, language)).join(". ");
      const returning = multiShot && index > 0 && cast.length ? ` The same ${cast.map(character => `${character.name} (${shortDescriptor(character.appearance)})`).join(" and ")} retain their established appearance; the ambience and score continue across the cut.` : "";
      return `${label} ${beat.visualAction}${speech ? ` ${speech}.` : " No one speaks during this shot."}${returning}`;
    })
    .join(" ");

  return [
    header,
    hasSpeech ? `The performance centers on ${[...new Set(spokenDialogue(scene).map(line => line.character))].join(" and ")} speaking in view. Keep the speakers' faces and mouths readable for every spoken word.` : "",
    imageConditioned ? "The approved first-frame image establishes the composition, location, faces, wardrobe, props and lighting. Animate that image with the following actions while preserving its established appearance." : "",
    style && !imageConditioned ? `Visual style: ${style}` : "",
    imageConditioned ? "" : castBlock(cast),
    direction,
    body,
    audioDirection(language, hasSpeech, multiShot, suppliedSpeech),
    multiShot
      ? "\nKeep every character's face, hair, outfit and distinctive details identical on both sides of every cut, and keep lighting, location and weather continuous unless a shot above says otherwise."
      : "",
    instructions ? `\nDirector's requirements:\n${instructions}` : "",
    singleShotClip(clipSeconds) ? "The entire clip remains in this one physical setting and camera view. Continuous opaque footage only: no scene transitions, dissolves, crossfades, double exposures, overlapping images, cutaways or changes of background. Prioritize the visible spoken performance over extra camera moves or secondary actions." : "",
  ]
    .filter(Boolean)
    .join(" ").replace(/\s+/g, " ")
    .trim();
}

/** A scene-matched first frame avoids morphing an unrelated portrait background. */
export function buildVideoOpeningPrompt(state: StudioState, scene: StudioScene, seconds: number) {
  const cast = state.characters.filter(character => scene.characterIds.includes(character.id));
  const opening = resolveBeats(scene, state.language ?? "en", seconds)[0];
  return [
    "Create ONE photorealistic opening frame for a continuous video scene. One coherent view, no collage, split screen, text or layered images.",
    `The scene begins here: ${opening.visualAction}`,
    sceneDirectionText(state, performanceScene(scene, seconds)),
    `Visual style: ${state.visualStyle || state.world || "Natural cinematic lighting"}.`,
    `Named cast: ${cast.map(character => `${character.name}: ${shortDescriptor(character.appearance)}`).join("; ")}.`,
    "Use the supplied photos only for each named person's facial identity and appearance. Completely replace their original scenery, pose and framing with THIS scene's location, props, lighting and wardrobe. The scene's setting fills the entire background consistently.",
    spokenDialogue(scene).length ? "Frame the speaking characters in a medium close-up, faces oriented toward the camera or one another with all mouths clearly visible and unobstructed, ready to speak. Show no other characters." : "Show the start of the authored action.",
  ].filter(Boolean).join(" ");
}

/** Shared by image composition and video generation. */
export function sceneDirectionText(state: Pick<StudioState, "characters">, scene: StudioScene) {
  const direction = scene.direction;
  if (!direction) return "";
  const cues = Object.entries(direction).filter(([key, value]) => key !== "background" && typeof value === "string" && value.trim())
    .map(([key, value]) => `${key}: ${value}`);
  // Per-character cues only for people actually cast in this scene.
  const named = (map?: Record<string, string>) => Object.entries(map ?? {}).flatMap(([id, value]) => {
    const character = state.characters.find(item => item.id === id && scene.characterIds.includes(id));
    return character && value.trim() ? [`${character.name}: ${value}`] : [];
  });
  const wardrobe = named(direction.wardrobe);
  const expression = named(direction.expression);
  const background = direction.background?.trim();
  return [cues.length ? `Scene direction (visual and sound cues, never spoken): ${cues.join("; ")}.` : "",
    wardrobe.length ? `Intentional wardrobe / styling in THIS scene only: ${wardrobe.join("; ")}. This overrides reference clothing only. Preserve locked facial proportions, age, hair and distinctive identity details.` : "",
    expression.length ? `Expressions and body language in THIS scene: ${expression.join("; ")}. Expression never changes a character's identity.` : "",
    background ? `Background (silent extras only, never named characters, never speaking): ${background}.` : ""].filter(Boolean).join("\n");
}

export function precedingSceneContext(state: Partial<Pick<StudioState, "scenes">>, scene: StudioScene) {
  const index = state.scenes?.findIndex(item => item.id === scene.id) ?? -1;
  const previous = index > 0 ? state.scenes?.[index - 1] : undefined;
  if (!previous) return "";
  return `Continuity from the preceding scene (context only; do not repeat its action or speech): ${previous.title}. ${(previous.visualAction || previous.description).slice(0, 1000)}. Established setting / props / wardrobe: ${JSON.stringify(previous.direction ?? {})}. Preserve established details unless THIS scene explicitly changes them. Only dialogue listed for THIS scene is spoken.`;
}
