import type {
  FilmLanguage,
  StudioCharacter,
  StudioDialogue,
  StudioScene,
  StudioState,
} from "@/types/studio";
import { spokenDialogue, dialogueSpeakerIds } from "@/types/studio";
import { estimateSpokenSeconds } from "./dialogue";
import { projectCreativeContext, type CreativeContextState } from "./creative-direction";
import { characterAppearanceText, characterDetailsText } from "./character-details";

/** Official guidance: https://docs.ltx.io/api-documentation/implementation-guides/prompting-guide */
export const LTX_PROMPT_GUIDANCE = "Write LTX 2.5 prompts as chronological, present-tense cinematic prose. Establish the shot, scene, concrete action, recurring subjects, camera movement and audio. For image-to-video let the approved opening image define appearance and composition; focus on motion and sound instead of reimagining it. Prefer one continuous shot, one coherent lighting setup and plausible actions. For requested multi-shot scenes prefer two to four shots with explicit prose transitions, repeated subject descriptors and audio continuity. Preserve exact quoted dialogue and named speakers. Add essential titles in post-production. Do not invent speech or add unrequested cuts.";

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
  languageOrSeconds: FilmLanguage | number,
  seconds?: number,
): ResolvedBeat[] {
  const language = typeof languageOrSeconds === "number" ? "en" : languageOrSeconds;
  const clipSeconds = typeof languageOrSeconds === "number" ? languageOrSeconds : seconds!;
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

/** Give each person their own identity and wardrobe, never a shared outfit list. */
export function sceneCastText(state: Pick<StudioState, "characters">, scene: StudioScene, referenceConditioned = true, compact = false) {
  const cast = scene.characterIds.map(id => state.characters.find(character => character.id === id)).filter((character): character is StudioCharacter => !!character);
  if (!cast.length) return "";
  if (compact) return `Required named cast: ${cast.length} DISTINCT people: ${cast.map(character => character.name).join(", ")}. ${cast.map(character => {
    const outfit = scene.direction?.wardrobe?.[character.id]?.trim() || character.details?.clothing?.trim();
    const details = characterDetailsText(character.details);
    return `${character.name}: ${character.appearance}${details ? ` Writer-specified details for ${character.name}: ${details}.` : ""}${outfit ? ` Clothing in THIS scene only: ${outfit}; this replaces any different profile outfit.` : ""}`;
  }).join(" ")} Keep each person's face and outfit separate.${referenceConditioned ? " Preserve the opening image's faces." : " Use the written profiles; no character photos are attached."}`;
  return `Required named cast: ${cast.length} DISTINCT people: ${cast.map(character => character.name).join(", ")}. Show every named person exactly once in the scene; keep them individually recognizable. Do not replace a two-person scene with a solo portrait, combine two people into one, duplicate a face, or crop a required person out. ${cast.map(character => {
    const outfit = scene.direction?.wardrobe?.[character.id]?.trim() || character.details?.clothing?.trim();
    return `${character.name} alone: ${characterAppearanceText(character)}. ${outfit ? `For THIS scene ${character.name} wears ${outfit}; this overrides this person's reference outfit and earlier scenes, never their face or hair.` : `Keep ${character.name}'s own outfit from their ${referenceConditioned ? "own reference or written profile" : "written profile"}.`} Never transfer ${character.name}'s face, hairstyle, clothing or accessories to another person.`;
  }).join(" ")} ${referenceConditioned ? "Character photos supply identity, not the scene background, pose, number of people, or another character's clothing." : "Use the written character profiles; there are no character photos attached to this text-only video."} The current scene's action, setting and per-person wardrobe take priority over the reference setting and earlier-scene defaults.`;
}

function speechLine(
  line: StudioDialogue,
  cast: StudioCharacter[],
  language: FilmLanguage,
) {
  const ids = dialogueSpeakerIds(line, cast);
  const speakers = ids.map(id => cast.find(item => item.id === id)).filter((item): item is StudioCharacter => !!item);
  if (speakers.length > 1) return `${speakers.map(character => `${character.name} (${shortDescriptor(characterAppearanceText(character))})`).join(" and ")} say the SAME line together, simultaneously in unison${language === "ur" ? " in Urdu" : ""}, exactly once: ${JSON.stringify(line.text)}. Each selected speaker visibly speaks; this is one shared line, not repeated turns. Other characters remain silent`;
  const character = speakers[0] ?? cast.find((item) => item.name === line.character);
  // The descriptor is repeated at every cut on purpose: it is what keeps the
  // same face on the same voice across a cut.
  const detail = character ? ` (${shortDescriptor(characterAppearanceText(character))})` : "";
  const tongue = language === "ur" ? " in Urdu" : "";
  return `${line.character}${detail} says exactly${tongue}: ${JSON.stringify(line.text)}`;
}

function audioDirection(
  language: FilmLanguage,
  hasSpeech: boolean,
  multiShot: boolean,
  suppliedSpeech: boolean,
  noMusic = false,
  narrated = false,
) {
  const continuity = multiShot
    ? ` One single mixed soundtrack runs across the whole video: ${noMusic ? "ambience continues" : "ambience and score continue"} unbroken through every cut, with no silence, no restart and no level jump at a cut.`
    : "";
  if (narrated) return `Sound: the off-screen narrator ${suppliedSpeech ? "uses the supplied Urdu narration track unchanged" : "speaks exactly the quoted narration in English, once, in the written order"}. On-screen people do not speak. No other speech or invented words. ${noMusic ? "No music or score." : "Follow the written music and ambience cues, keeping them below the voice."} Do not render text, subtitles or captions in the generated image; these are added in editing.${continuity}`;
  if (!hasSpeech) {
    // Deliberately unconditional. The older wording ("unless explicitly
    // requested") left an opening the model could take.
    return `\nSound: this video contains NO speech of any kind. No dialogue, no voiceover, no narration, no whispering, singing, chanting, crowd chatter and no off-screen or background voices. Generate only the requested environmental sound${noMusic ? "; no music or score" : " and follow the written music cues"}. Do not render subtitles or captions.${continuity}`;
  }
  if (suppliedSpeech) {
    return `\nSound: the speech track is supplied and must be preserved exactly as given — do not re-speak, re-time, translate, extend or add to it. Match mouth movement to the supplied speech. Preserve this complete soundtrack; environmental and music cues inform the visual atmosphere only. Do not add any other voice. Do not render subtitles or captions.${continuity}`;
  }
  return `\nSound: generate synchronized speech for exactly the lines written above and nothing else — no invented dialogue, no extra speakers, no voiceover and no narration. Keep speech intelligible with environmental sound${noMusic ? "; no music or score" : " and any requested score underneath it"}. Follow the written delivery, music and sound cues. Do not render subtitles or captions.${continuity}`;
}

export type FilmPromptInput = {
  imageConditioned?: boolean;
  state: Pick<StudioState, "world" | "visualStyle" | "characters"> & CreativeContextState & Partial<Pick<StudioState, "scenes" | "language">>;
  scene: StudioScene;
  language?: FilmLanguage;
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
  language = state.language ?? "en",
  clipSeconds,
  suppliedSpeech = false,
  instructions,
  imageConditioned = false,
}: FilmPromptInput) {
  const cast = state.characters.filter((character) => scene.characterIds.includes(character.id));
  const beats = resolveBeats(scene, language, clipSeconds);
  const multiShot = beats.length > 1;
  const hasSpeech = !!scene.narration?.trim() || beats.some((beat) => beat.lines.length > 0);
  const direction = sceneDirectionText(state, scene);
  const length = clipSeconds.toFixed(1);
  const noMusic = /^(?:no\s+(?:background\s+)?(?:music|score)|none|silent|silence)\b/i.test(scene.direction?.music?.trim() ?? "");

  const header = multiShot
    ? `This is one ${length}-second scene at 24 frames per second, with ${beats.length} connected shots in chronological order. Render one source video, not separate clips.`
    : `This is ONE continuous ${length}-second take at 24 frames per second, with no cuts.`;

  const body = beats
    .map((beat, index) => {
      const label = index === 0 ? "The shot opens as" : "A hard cut transitions to the next view as";
      const speech = beat.lines.map((line) => speechLine(line, cast, language)).join(". ");
      const returning = multiShot && index > 0 && cast.length ? ` The same ${cast.map(character => `${character.name} (${shortDescriptor(characterAppearanceText(character))})`).join(" and ")} retain their established appearance; ${noMusic ? "ambience continues" : "the ambience and score continue"} across the cut.` : "";
      return `${label} ${beat.visualAction}${speech ? ` ${speech}.` : scene.narration ? " On-screen people remain silent." : " No one speaks during this shot."}${returning}`;
    })
    .join(" ");

  return [
    header,
    // The encoder has a finite token window. The actual screenplay must reach
    // it before general context, and shot shorthand must not replace the action.
    multiShot ? `Scene action across these shots: ${scene.visualAction || scene.description}` : "",
    body,
    scene.narration ? `The off-screen narrator says exactly: ${JSON.stringify(scene.narration)}.` : "",
    instructions ? `Director's requirements: ${instructions}` : "",
    direction,
    sceneCastText(state, scene, imageConditioned, true),
    "Creative priority: explicit current user requirements and exclusions come first. Names, nationality and religion do not dictate clothing or setting.",
    audioDirection(language, hasSpeech, multiShot, suppliedSpeech, noMusic, !!scene.narration?.trim()),
    imageConditioned ? "Animate the approved opening image, preserving its composition and identities. Apply the authored action, motion and sound." : "",
    projectCreativeContext(state, scene, true),
    multiShot
      ? "\nKeep every character's face, hair, outfit and distinctive details identical on both sides of every cut, and keep lighting, location and weather continuous unless a shot above says otherwise."
      : "",
  ]
    .filter(Boolean)
    .join(" ").replace(/\s+/g, " ")
    .trim();
}

/** Photos describe people; this complete scene contract describes the picture. */
export function buildSceneImagePrompt(state: FilmPromptInput["state"], scene: StudioScene) {
  const opening = scene.beats?.[0]?.visualAction || scene.visualAction || scene.description;
  return [
    `Create ONE new landscape scene image, not a portrait edit. Opening composition: ${opening}`,
    scene.description !== opening ? `Current scene context: ${scene.description}` : "",
    projectCreativeContext(state, scene),
    precedingSceneContext(state, scene),
    sceneDirectionText(state, scene),
    sceneCastText(state, scene),
    "Character reference images are identity sources ONLY. Replace their backgrounds, lighting, pose and framing with THIS scene's location, atmosphere, lighting, camera view, action and expressions. Do not reproduce a reference portrait's room, studio wall or scenery unless this scene explicitly requests it. Apply each named person's current scene wardrobe independently. Preserve their facial proportions, hair and distinctive identity; never blend people or swap their clothes.",
    "Show the starting moment before the main movement in one coherent camera view, with every required character and key prop. Never a storyboard, collage, split screen or duplicate person. No text overlays or subtitles. Sound and delivery cues inform the atmosphere only; do not draw dialogue or sound as text.",
  ].filter(Boolean).join("\n");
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
  return `Continuity from the preceding scene (context only; do not repeat its action or speech): ${previous.title}. ${(previous.visualAction || previous.description).slice(0, 1000)}. Established setting / props / wardrobe: ${JSON.stringify(previous.direction ?? {})}. The CURRENT scene's location, time, lighting, props, mood and wardrobe always take priority; never carry a previous background into a new explicit location. Preserve established details only where not changed. Only dialogue listed for THIS scene is spoken.`;
}
