import { randomUUID } from "node:crypto";
import { characterReferences } from "@/lib/studio/identity";
import { z } from "zod";
import { askModel } from "@/lib/studio/ai";
import { StudioError } from "@/lib/studio/store";
import { wordBudget, wordCount } from "./dialogue";
import { clipSeconds as resolveClipSeconds } from "./duration";
import { MAX_BEATS } from "./shots";
import type { FilmAssist, FilmLanguage, StudioState } from "@/types/studio";
import { spokenDialogue } from "@/types/studio";
import { CREATIVE_INPUT_GUARD, CREATIVE_FIDELITY_GUIDANCE, LOCATION_DIRECTION_GUIDANCE, projectCreativeContext } from "./creative-direction";

const URDU_SCRIPT = /[\u0600-\u06FF]/;
const LATIN_LETTER = /[A-Za-z]/;

export function containsUrduScript(value: string) {
  return URDU_SCRIPT.test(value);
}

/**
 * A light guard on Urdu output. Names, numbers and occasional English terms are
 * legitimate, so this only rejects text that is clearly not Urdu script: Roman
 * Urdu would otherwise reach TTS and be pronounced as English.
 */
export function urduScriptProblem(parts: string[]): string | null {
  const combined = parts.map((part) => part.trim()).filter(Boolean).join(" ");
  if (!combined) return "Urdu generation returned no audience-facing text.";
  if (containsUrduScript(combined)) return null;
  if (LATIN_LETTER.test(combined)) {
    return "Urdu generation returned Roman Urdu or English. Regenerate in Urdu script.";
  }
  return "Urdu generation did not include readable Urdu-script text.";
}

/** Speakers that would reintroduce narration through the back door. */
const NARRATOR = /^(narrator|voice ?over|voice|narration|announcer)$/i;

const dialogueSchema = z.object({
  speakers: z.array(z.string().trim().min(1).max(100)).min(1).max(12).optional(),
  character: z.string().trim().min(1).max(100),
  text: z.string().trim().min(1).max(1500),
});

/**
 * One cut inside a scene's single generated video.
 *
 * `lines` are 1-based positions in the scene's own `dialogues`, which the API
 * maps onto stable dialogue ids before storing. Positions are used only here,
 * in the model's reply, because the model has no ids to work with yet.
 */
const shotSchema = z.object({
  visualAction: z.string().trim().min(1).max(4000),
  lines: z.array(z.number().int().min(1).max(12)).max(12).default([]),
});

const sceneSchema = z
  .object({
    title: z.string().trim().min(1).max(160),
    /** Visual instruction for the picture. Never spoken. */
    visualAction: z.string().trim().min(1).max(6000),
    characters: z.array(z.string().trim().max(100)).max(12).default([]),
    dialogues: z.array(dialogueSchema).max(12).default([]),
    narration: z.string().trim().max(500).optional(),
    captionNarration: z.boolean().optional(),
    /** Absent or empty means one continuous shot. */
    shots: z.array(shotSchema).max(MAX_BEATS).nullable().optional(),
  })
  // A line in two shots would be spoken twice; a line in none would vanish.
  // Rejecting here lets the self-correcting retry fix the assignment.
  .refine((scene) => {
    if (!scene.shots?.length) return true;
    const used = scene.shots.flatMap((shot) => shot.lines);
    return (
      new Set(used).size === used.length &&
      used.length === scene.dialogues.length &&
      used.every((position) => position <= scene.dialogues.length)
    );
  }, "When a scene has shots, every dialogue line must be assigned to exactly one shot by its 1-based position.");

export const filmScriptSchema = z
  .object({
    title: z.string().trim().min(1).max(160),
    premise: z.string().trim().max(5000).default(""),
    world: z.string().trim().max(4000).default(""),
    characters: z
      .array(
        z.object({
          name: z.string().trim().min(1).max(100),
          appearance: z.string().trim().max(4000).default(""),
        }),
      )
      .max(12)
      .default([]),
    scenes: z.array(sceneSchema).min(1).max(12),
  })
  // Rejected rather than quietly stripped, so the self-correcting retry gets a
  // chance to produce a script with no narrator in it at all.
  .refine(
    (script) =>
      !script.scenes.some((scene) =>
        scene.dialogues.some((line) => NARRATOR.test(line.character.trim())),
      ),
    "Dialogue must be spoken by named characters; narration is not supported.",
  );

export type FilmScript = z.infer<typeof filmScriptSchema>;

const choiceSchema = z.object({
  label: z.string().trim().min(1).max(100),
  description: z.string().trim().max(400).nullable().optional(),
  message: z.string().trim().min(1).max(4000),
});

export const assistReplySchema = z.object({
  reply: z.string().trim().min(1).max(4000),
  /** Concrete options. Guided turns are expected to supply 2-4. */
  choices: z.array(choiceSchema).max(4).nullable().optional(),
  /** A proposed value for the one field the user asked about. */
  value: z.string().max(6000).nullable().optional(),
  script: filmScriptSchema.nullable().optional(),
});

export type AssistReply = z.infer<typeof assistReplySchema>;

/**
 * Capability limits the model must not promise away. These mirror what the
 * worker and exporter can actually do.
 */
function capabilities(language: FilmLanguage, seconds: number) {
  return [
    "Each clip has ONE mixed soundtrack. Separate dialogue, music and effects tracks do not exist.",
    language === "ur"
      ? "Urdu speech is synthesized from saved Urdu-script lines and supplied to the audio-conditioned video model for lip synchronization. Multiple characters can take turns or speak a shared line; speaker-to-mouth assignment is prompted, not guaranteed. This path preserves the supplied soundtrack; do not promise generated background music or effects."
      : "LTX generates English dialogue, music, ambience and effects together with the video. There are no separate speech/music generation calls or cloned voices. Preserve exact quoted lines and speaker assignments in the prompt; final spoken wording and voice consistency need review.",
    "Voice cloning does not exist. Reference portraits inform likeness but never guarantee it.",
    `A clip runs about ${seconds.toFixed(1)} seconds, and a scene becomes one clip. Write dialogue that fits inside that.`,
    "You cannot save, approve, generate media, or export. Describe proposals; the app performs actions.",
  ].join(" ");
}

const INJECTION_GUARD = CREATIVE_INPUT_GUARD;

function scriptRules(language: FilmLanguage, seconds: number) {
  return [
    `Write every scene as "visualAction": what the camera sees - action, setting, blocking, light. It guides the picture and is NEVER spoken aloud.`,
    `Spoken content is ONLY dialogue attributed to a named character.`,
    `Follow LTX 2.5 shot guidance: use present-tense observable action, one coherent lighting setup, a small clearly identified cast, and one simple camera movement. Prefer a single continuous shot when animating a first-frame image. Do not add camera cuts or extra actions the writer did not request.`,
    `Never produce narration, voiceover, a narrator, an announcer, or prose intended to be read aloud. Never use "Narrator" or "Voiceover" as a character.`,
    `A scene with no dialogue is valid and often good. Leave "dialogues" empty rather than inventing speech.`,
    `A scene is generated as ONE clip of about ${seconds.toFixed(1)} seconds. Keep the TOTAL spoken dialogue across ALL speakers within about ${wordBudget(
      language,
      seconds,
    )} words per scene, leaving room for action and pauses. This budget is shared, not per line. Split a long exchange across scenes rather than writing one long speech.`,
    language === "ur"
      ? `Urdu speech is synthesized separately and supplied as audio conditioning before video generation. Multiple named speakers can take turns within the selected scene duration. Keep every spoken line in Urdu script and preserve its assigned speaker. Prefer clearly visible faces and restrained head motion for lip synchronization.`
      : `Optionally give a scene "shots": 2-${Math.min(MAX_BEATS, 4)} cuts inside that one clip, each with its own "visualAction" and the 1-based positions of the scene's dialogue lines it contains. Every line must be assigned to exactly one shot. Use shots when a scene genuinely benefits from a change of angle or a reply in a new framing; omit "shots" for a single continuous take.`,
    language === "ur"
      ? "Write every audience-facing value - title, premise, scene titles, visual action and dialogue - in Urdu script. Do not use Roman Urdu."
      : "Write in English.",
  ].join("\n");
}

function projectContext(state: StudioState) {
  return JSON.stringify({
    creativeDirection: projectCreativeContext(state),
    title: state.title,
    premise: state.premise,
    world: state.world,
    originalIdea: state.roughIdea ?? state.premise,
    sourceScript: state.sourceScript,
    visualStyle: state.visualStyle,
    creativeBrief: state.creativeBrief,
    setting: state.setting,
    language: state.language ?? "en",
    characters: state.characters.map(({ id, name, appearance, details, locked, motivation, relationships }) => ({ id, name, appearance, details, locked, motivation, relationships })),
    scenes: state.scenes.map((scene) => ({
      id: scene.id,
      title: scene.title,
      visualAction: scene.visualAction ?? scene.description,
      beats: scene.beats,
      requestedSeconds: scene.requestedSeconds ?? state.clipSeconds ?? 5,
      direction: scene.direction,
      characters: scene.characterIds,
      dialogues: scene.dialogues.map(({ character, speakerIds, text }) => ({ character, speakerIds, text })),
      narration: scene.narration,
    })),
  });
}

/** Parses, and on failure re-asks once with the specific problems named. */
async function askTyped<T extends z.ZodType>(schema: T, prompt: string): Promise<z.infer<T>> {
  const first = schema.safeParse(await askModel(prompt));
  if (first.success) return first.data;
  const corrected = schema.safeParse(
    await askModel(
      `${prompt}\n\nYour previous response was rejected for: ${JSON.stringify(
        first.error.issues.map(({ path, message }) => ({ path, message })),
      )}. Return the complete corrected response. Omit optional fields you cannot supply.`,
    ),
  );
  if (corrected.success) return corrected.data;
  // Model output problems are upstream failures, never the user's fault.
  throw new StudioError(
    "The assistant could not produce a usable response. Your project is unchanged; please try again.",
    502,
  );
}

const scriptCastSchema = z.object({
  characters: z
    .array(z.object({ name: z.string().trim().min(1).max(100), appearance: z.string().trim().max(4000).default("") }))
    .max(12),
});

/**
 * The people a pasted script already names, so Setup can show them as the
 * writer's cast before any scenes exist. Appearance is only what the script
 * states; nothing is invented here.
 */
export async function detectScriptCast(sourceScript: string) {
  const { characters } = await askTyped(scriptCastSchema, `List the characters who appear in this script. Respond in JSON ONLY matching: {"characters":[{"name":"...","appearance":"..."}]}.
Use each name exactly as the script writes it, once per person. Never list a narrator, voiceover or crowd.
"appearance" is ONLY what the script says about how they look; leave it "" if it says nothing. Do not invent details.
${INJECTION_GUARD}

Script:
${sourceScript}`);
  const seen = new Set<string>();
  return characters.filter((item) => {
    const key = item.name.toLowerCase();
    if (seen.has(key) || NARRATOR.test(item.name)) return false;
    seen.add(key);
    return true;
  });
}

export async function generateFilmScript(input: {
  state: StudioState;
  idea: string;
  sourceScript?: string;
  sceneCount?: number;
}): Promise<FilmScript> {
  const source = (input.sourceScript ?? "").trim();
  const shortSpokenScript = !input.state.scriptPresentation && !!source && input.state.characters.length > 0 && wordCount(source) <= 120 &&
    !/(?:^|\n)\s*(?:INT\.|EXT\.|SCENE\b|[^\n:]{1,60}:)/im.test(source);
  if (input.state.scriptPresentation === "narrated-captions" || input.state.scriptPresentation === "cast-script" || shortSpokenScript) {
    let lines = source.split(/\r?\n|(?<=[.!?۔؟])\s+/u).map(line => line.trim()).filter(Boolean);
    if (!lines.length || lines.length > 12) throw new StudioError("Enter up to 12 spoken lines. Your selected scene count controls how they are grouped.");
    const language = input.state.language ?? "en";
    if (language === "ur" && lines.some(line => !containsUrduScript(line)) || language === "en" && lines.some(containsUrduScript)) {
      const translated = await askTyped(z.object({ lines: z.array(z.string().trim().min(1).max(500)).length(lines.length) }).refine(reply => reply.lines.every(line => language === "ur" ? containsUrduScript(line) : !containsUrduScript(line)), "Translate every line into the selected language."),
        `Translate these spoken lines into ${language === "ur" ? "Urdu in Urdu script, not Roman Urdu" : "English"}. Return JSON {"lines":["..."]}. Preserve meaning and order exactly, one output per input; add no dialogue, story, explanations or extra lines. ${INJECTION_GUARD}\n${JSON.stringify(lines)}`);
      lines = translated.lines;
    }
    const count = input.sceneCount ?? input.state.storyPlan?.sceneCount ?? Math.min(12, lines.length);
    if (!Number.isInteger(count) || count < 1 || count > 12) throw new StudioError("Choose between 1 and 12 scenes.");
    const groups = Array.from({ length: count }, () => [] as { text: string; index: number }[]);
    lines.forEach((text, index) => groups[Math.floor(index * count / lines.length)].push({ text, index }));
    const seconds = resolveClipSeconds(input.state.clipSeconds);
    const scriptedCast = input.state.characters.map(({ name, appearance }) => ({ name, appearance }));
    const missingCast = input.state.scriptPresentation === "narrated-captions" ? 0 : Math.max(0, (input.state.storyPlan?.characterCount ?? scriptedCast.length) - scriptedCast.length);
    if (missingCast) {
      const names = new Set(scriptedCast.map(character => character.name.toLowerCase()));
      const created = await askTyped(scriptCastSchema.refine(reply => reply.characters.length === missingCast &&
        new Set(reply.characters.map(character => character.name.toLowerCase())).size === missingCast &&
        reply.characters.every(character => !names.has(character.name.toLowerCase()) && !NARRATOR.test(character.name)), `Create exactly ${missingCast} distinct additional characters, without renaming the saved cast.`),
        `Create ${missingCast} additional characters for a short script read by the cast. Return JSON {"characters":[{"name":"...","appearance":"specific visible hair, face, clothing and distinctive features"}]}. Preserve saved characters; return ONLY the additional cast. No narrator. ${CREATIVE_FIDELITY_GUIDANCE} ${INJECTION_GUARD}\nProject: ${projectContext(input.state)}\nSpoken script: ${JSON.stringify(lines)}`);
      scriptedCast.push(...created.characters);
    }
    const introCast = scriptedCast.map(character => character.name);
    if (groups.some(group => group.some(line => line.text.length > 500) || wordCount(group.map(line => line.text).join(" ")) > wordBudget(language, seconds)))
      throw new StudioError(`The script is too long for the selected ${count} scene(s) of ${seconds.toFixed(1)}s. Increase scene length/count or shorten the spoken lines. Your wording is preserved.`);
    const narrated = input.state.scriptPresentation === "narrated-captions" || !introCast.length;
    const visuals = await askTyped(z.object({ scenes: z.array(z.object({ title: z.string().trim().min(1).max(160), visualAction: z.string().trim().min(1).max(4000) })).length(count) }),
      `Plan simple illustrative visuals for a short narrated intro or character-read script. Return JSON {"scenes":[{"title":"...","visualAction":"..."}]} with exactly ${count} scenes in the supplied order. Each scene lasts ${seconds.toFixed(1)}s. You supply ONLY visuals; the app preserves and synthesizes exact spoken lines separately. ${introCast.length ? `The writer supplied this cast: ${JSON.stringify(introCast)}. Show EVERY one of these distinct characters in each scene, using their exact names and saved appearances. Frame them together with all faces visible; do not replace them with strangers, abstract visuals, solo shots or a merged person. ${narrated ? "Visible characters remain silent while narration plays." : "The characters take turns reading their assigned lines; describe restrained natural gestures without adding words."}` : "No named characters were supplied; use illustrative visuals without inventing a speaking cast."} Do not invent dialogue, plot, scenes, captions, letters or logos. Prefer one focused action and a static continuous shot. Follow the saved visual style, setting and explicit details. ${CREATIVE_FIDELITY_GUIDANCE} ${INJECTION_GUARD}\nProject: ${projectContext(input.state)}\nExact spoken lines grouped by scene: ${JSON.stringify(groups.map(group => group.map(line => line.text)))}`);
    return {
      title: input.state.title.trim() && input.state.title !== "Untitled story" ? input.state.title : "Story intro",
      premise: input.state.premise, world: input.state.world,
      characters: scriptedCast,
      scenes: visuals.scenes.map((scene, index) => ({ ...scene, characters: [...introCast],
        dialogues: narrated ? [] : groups[index].map(line => ({ character: introCast[line.index % introCast.length], text: line.text,
          ...(input.state.scriptDelivery === "together" ? { speakers: [...introCast] } : {}) })),
        ...(narrated && groups[index].length ? { narration: groups[index].map(line => line.text).join(" ") } : {}), captionNarration: true })),
    };
  }
  const language = input.state.language ?? "en";
  // The real requested length, not a guess: it sets the dialogue budget the
  // model writes against.
  const seconds = resolveClipSeconds(input.state.clipSeconds);
  // The Setup choices. Unset counts leave the decision to the model.
  const sceneCount = input.sceneCount ?? input.state.storyPlan?.sceneCount;
  const cast = input.state.characters.filter((character) => character.origin === "user" || character.locked || characterReferences(character).length);
  const characterCount = input.state.storyPlan?.characterCount;
  const invented = characterCount === undefined ? undefined : Math.max(0, characterCount - cast.length);
  const castRules = [
    cast.length
      ? `The writer has already created these characters. Include EVERY one in "characters" with exactly this name. Where an appearance is given, copy it unchanged; where it is empty, write one that fits the story. Respect all writer-specified details and do not infer missing religion or ethnicity from a name:\n${JSON.stringify(cast.map(({ name, appearance, details }) => ({ name, appearance, details })))}`
      : "",
    invented === undefined
      ? ""
      : invented
        ? `The story has exactly ${characterCount} characters in total: ${cast.length ? `the ${cast.length} above plus ${invented} you create` : `${invented} you create`}.`
        : `Use ONLY the characters listed above. Do not add anyone else.`,
  ].filter(Boolean).join("\n");
  const names = new Set(cast.map((character) => character.name.trim().toLowerCase()));
  // A wrong count is sent back through the self-correcting retry like any
  // other contract breach, rather than quietly accepted.
  const schema = filmScriptSchema
    .refine(script => !script.scenes.some(scene => scene.narration || scene.captionNarration), "Narration is only used when the writer chooses a narrated intro.")
    .refine((script) => !sceneCount || script.scenes.length === sceneCount, `Produce exactly ${sceneCount} scenes.`)
    .refine((script) => [...names].every((name) => script.characters.some((item) => item.name.trim().toLowerCase() === name)),
      "Include every character the writer created, with the same name.")
    .refine((script) => characterCount === undefined || script.characters.length === Math.max(characterCount, cast.length),
      `List exactly ${characterCount} characters.`);
  const prompt = `For a line spoken together by multiple characters, add speakers:["exact cast name", "exact cast name"] to that dialogue object and keep character as the first speaker name. These speakers say the same line simultaneously, once. Never create group speakers unless the supplied script or writer asks for it.
You are a story director building a short story with a writer. Respond in JSON ONLY matching: {"title":"...","premise":"...","world":"visual style and setting","characters":[{"name":"...","appearance":"visible visual details"}],"scenes":[{"title":"...","visualAction":"...","characters":["names"],"dialogues":[{"character":"name","text":"line"}],"shots":[{"visualAction":"...","lines":[1]}]}]}.

${scriptRules(language, seconds)}
${CREATIVE_FIDELITY_GUIDANCE}
${LOCATION_DIRECTION_GUIDANCE}

Produce ${sceneCount ? `exactly ${sceneCount} scene${sceneCount === 1 ? "" : "s"}` : input.sourceScript ? "only as many scenes as the supplied script needs; do not invent events to fill an arbitrary scene count" : "between 3 and 6 scenes"}. Give every character a concrete appearance: hair, build, clothing and one distinctive detail, so the same person can be drawn repeatedly.
${castRules}

${capabilities(language, seconds)}
${INJECTION_GUARD}

Current project: ${projectContext(input.state)}
${input.sourceScript ? `The writer supplied this existing script. Preserve its characters, order and intent; restructure it into scenes rather than replacing it:\n${input.sourceScript}` : `The writer's idea:\n${input.idea}`}`;

  const script = await askTyped(schema, prompt);
  if (language === "ur") {
    const problem = urduScriptProblem([
      script.title,
      script.premise,
      ...script.scenes.flatMap((scene) => [
        scene.title,
        scene.visualAction,
        ...scene.dialogues.map((line) => line.text),
      ]),
    ]);
    if (problem) throw new StudioError(problem, 422);
  }
  return script;
}

export type AssistField =
  | "idea"
  | "title"
  | "premise"
  | "visualStyle"
  | "sceneTitle"
  | "visualAction"
  | "dialogue"
  | "characterAppearance"
  | "characterName" | "motivation" | "relationships"
  | "audience" | "purpose" | "tone" | "genre" | "ending"
  | "location" | "timeOfDay" | "lighting" | "props" | "camera" | "delivery" | "music" | "ambience" | "soundEffects" | "wardrobe"
  | "background" | "expression"
  | "editAdvice" | "overlayText";

/**
 * One scoped turn.
 *
 * Guided and Custom differ only in who speaks first: Guided opens a decision
 * with concrete options, Custom answers a question the user asked. Neither
 * writes to the project - the reply is a proposal the user accepts or discards.
 */
export async function assistTurn(input: {
  state: StudioState;
  assist: FilmAssist;
  field: AssistField;
  currentValue?: string;
  message?: string;
  subject?: string;
  sceneId?: string;
  dialogueId?: string;
}): Promise<AssistReply> {
  const language = input.state.language ?? "en";
  const scene = input.state.scenes.find(item => item.id === input.sceneId);
  const seconds = resolveClipSeconds(scene?.requestedSeconds ?? input.state.clipSeconds);
  const otherWords = scene ? spokenDialogue(scene).filter(line => !input.dialogueId || line.id !== input.dialogueId)
    .reduce((total, line) => total + wordCount(line.text), 0) : 0;
  const remainingWords = Math.max(0, wordBudget(language, seconds) - otherWords);
  if (input.field === "dialogue" && !remainingWords) {
    return { reply: `The other lines already use the speech budget for this ${seconds.toFixed(1)}s scene (about ${wordBudget(language, seconds)} words total). Shorten those lines, split the scene, or choose a longer scene before adding more dialogue. Your draft is preserved.`, choices: [], value: null };
  }
  const guided = input.assist === "guided";
  const prompt = `You are a story director helping a writer at one specific point in their project. Respond in JSON ONLY: {"reply":"one short warm paragraph","choices":[{"label":"short specific title","description":"one or two sentences","message":"the complete value the writer would be choosing"}],"value":"a single proposed value, or null"}.

You are working on: ${input.field}${input.subject ? ` for ${JSON.stringify(input.subject)}` : ""}.
Current value: ${input.currentValue ? JSON.stringify(input.currentValue) : "(empty)"}.

${
  guided
    ? `Mode: GUIDED. Offer 2-4 concrete options for this decision BEFORE the writer types anything. Options must be real content they could accept as-is - an actual story premise with a named character and a hook, an actual appearance with hair, outfit, silhouette and a distinctive detail, an actual line of dialogue. Never offer category names, genre labels, or placeholders like "Option 1". Put the full usable content in each choice's "message". The writer can always type their own answer instead, so never imply the options are the only paths.`
    : `Mode: CUSTOM. The writer asked for something specific. Answer it directly and return your proposal in "value". Offer "choices" only if genuinely ambiguous. If the current value is empty, treat this as "write this for me".`
}
${input.message ? `The writer says: ${JSON.stringify(input.message)}` : "Suggest useful options for the selected field using the story already supplied."}

Anchor EVERY suggestion in the writer's original rough idea and existing script. Keep their named people, setting, conflict, culture and intent. Never substitute an unrelated story unless explicitly asked. For the idea field, refine the supplied rough idea; only invent new pitches when no story has been supplied. For other fields, propose ONLY that field's value, not a new premise. In guided mode, choices should be different directions within THIS story. Existing locked identities must be preserved. For wardrobe, change only clothing for this scene. For editAdvice, return concise actionable editing advice, never claim edits were executed. For overlayText, propose short editorial text, not an automatic transcript of speech.
${CREATIVE_FIDELITY_GUIDANCE}
${LOCATION_DIRECTION_GUIDANCE}
Keep each proposed value within the field limit: title/sceneTitle 160 characters, characterName 100, audience/purpose/tone/genre 500, timeOfDay 200, ending/motivation/relationships 1500, scene direction/wardrobe/background/expression 1000, visualStyle 4000. Choices.message is ONLY the field value, never instructions such as 'Use this title'.

${input.field === "dialogue" ? `Keep each proposed line to at most ${remainingWords} words so it fits a ${seconds.toFixed(1)}-second clip. Other lines already use ${otherWords} words of the scene's shared ${wordBudget(language, seconds)}-word speech budget. Never repeat a whole scene exchange in this one line. Dialogue is spoken by a named character; never write narration.` : ""}
${input.field === "visualAction" ? "Describe only what the camera sees. This is never spoken aloud." : ""}
${input.field === "background" ? "Describe who else is visible in this scene - extras, a crowd, or nobody - and what they are doing. Background people never speak." : ""}
${input.field === "expression" ? "Describe this one character's facial expression and body language in this scene only. Never change their face, age, hair or build." : ""}
${language === "ur" ? "Write audience-facing text in Urdu script, not Roman Urdu." : ""}

${capabilities(language, seconds)}
${INJECTION_GUARD}

Project so far: ${projectContext(input.state)}`;

  const schema = input.field === "dialogue" ? assistReplySchema.refine(reply =>
    [reply.value, ...(reply.choices ?? []).map(choice => choice.message)].every(value =>
      !value || wordCount(value) <= remainingWords), `Keep every proposed dialogue line to at most ${remainingWords} words; the other lines share the clip's speech budget.`) : assistReplySchema;
  const reply = await askTyped(schema, prompt);
  if (guided && !reply.choices?.length && !reply.value) {
    // Guided must open with something choosable; an empty turn is a failure.
    throw new StudioError(
      "The assistant did not return any options. Try again, or type your own answer.",
      502,
    );
  }
  return reply;
}

/**
 * Writes a generated script onto a project, preserving reviewed work.
 *
 * Extracted from the route so the landing page's preview runs exactly this
 * logic rather than an approximation of it. Mutates `state` and returns the
 * notices the user needs to see — a regeneration that cannot safely match a
 * character reports it instead of guessing.
 */
// Over-long answers are trimmed rather than rejected: a detail cut short is
// better than a whole "Let Omni do it" run failing on one wordy field.
const cue = (max: number) => z.string().trim().transform((value) => value.slice(0, max)).nullable().optional();
const DIRECTION_TEXT = ["location", "timeOfDay", "lighting", "props", "camera", "delivery", "music", "ambience", "soundEffects", "background"] as const;
const personName = z.string().trim().min(1).max(100);
const personCue = z.string().trim().min(1).transform((value) => value.slice(0, 1000));
const directionReplySchema = z.object({
  characters: z.array(z.object({ id: z.string(), appearance: z.string().trim().min(10).max(4000) })).max(12).optional(),
  scenes: z.array(z.object({
    id: z.string(),
    location: cue(1000), timeOfDay: cue(200), lighting: cue(1000), props: cue(1000), camera: cue(1000),
    delivery: cue(1000), music: cue(1000), ambience: cue(1000), soundEffects: cue(1000), background: cue(1000),
    wardrobe: z.array(z.object({ character: personName, outfit: personCue })).nullable().optional(),
    expression: z.array(z.object({ character: personName, look: personCue })).nullable().optional(),
  })).max(24),
});
export type DirectionReply = z.infer<typeof directionReplySchema>;
/** Filler the model writes for a field that does not apply; never worth storing. */
const PLACEHOLDER = /^(n\/?a|none|not applicable|-+)\.?$/i;

/**
 * "Let Omni do it": one model call that directs every scene at once, so
 * locations, props and wardrobe stay continuous across the story. It only
 * proposes; `fillSceneDirection` decides what is written.
 */
export async function directScenes(state: StudioState): Promise<DirectionReply> {
  const missingProfiles = state.characters.filter(character => !character.appearance.trim() && !character.locked && !characterReferences(character).length);
  const schema = directionReplySchema.refine(reply => missingProfiles.every(character => reply.characters?.some(item => item.id === character.id)),
    "Supply one reusable appearance for every existing character whose appearance is empty and has no references.")
    .refine(reply => reply.scenes.length === state.scenes.length &&
      new Set(reply.scenes.map(scene => scene.id)).size === state.scenes.length &&
      state.scenes.every(scene => reply.scenes.some(item => item.id === scene.id)),
    "Return every existing scene exactly once, with its existing ID; do not omit scenes or invent IDs.");
  const scenes = state.scenes.map((scene) => ({
    id: scene.id,
    cast: state.characters.filter((character) => scene.characterIds.includes(character.id)).map((character) => character.name),
    given: scene.direction ?? {},
  }));
  return askTyped(schema, `You are the director of this short story. For EVERY scene, decide the details the camera and sound team need. Respond in JSON ONLY matching: {"scenes":[{"id":"scene id","location":"...","timeOfDay":"...","lighting":"...","props":"...","camera":"...","delivery":"how the dialogue is spoken","music":"... or No music","ambience":"...","soundEffects":"...","background":"who else is in frame","wardrobe":[{"character":"name","outfit":"..."}],"expression":[{"character":"name","look":"face and body language"}]}]}.
Also return "characters":[{"id":"EXISTING character id","appearance":"one concrete, reusable fictional visual profile"}] for EVERY character whose appearance is empty and who has no uploaded references: ${JSON.stringify(missingProfiles.map(character => character.id))}. Include hair, build, practical clothing colours/materials and a distinguishing detail consistent with the writer's explicit facts and structured character details. Save one look for reuse, not a different invented face in every scene. Never change a nonempty appearance, invent a new character, or infer religion/nationality from a name or uploaded face.
${CREATIVE_FIDELITY_GUIDANCE}
${LOCATION_DIRECTION_GUIDANCE}
Rules:
- Stay true to the writer's original idea, setting, culture and people. Do not change the story.
- Keep continuity: a place, prop or outfit established in one scene stays the same in later scenes unless the story changes it.
- For image-to-video, keep the approved first-frame composition and identities; describe motion and sound rather than inventing a new visual scene. Without an approved image, use the written scene and profiles. Prefer one camera move and a few plausible actions. For intentional multi-shot scenes prefer two to four shots, explicit prose cuts, recurring subject descriptors and continuous audio. State the actual requested music, ambience, quoted dialogue and narration; never invent speech.
- Fields under "given" were set by the writer. Keep them and build around them; you may omit them from your answer.
- Preserve the scene action, exact dialogue, exclusions and every authored shot. Treat camera cuts as framing of that action, never as a replacement for it. Keep detail short enough for the requested scene length. Return every existing scene exactly once using its exact ID, even if all its fields are already given.
- Wardrobe and expression are only for that scene's cast, by name, and never change a character's face, age, hair or build.
- "background" is the extras or crowd in frame, or "Nobody else". Background people never speak.
- Omit a field that does not apply, such as "delivery" in a scene with neither dialogue nor narration. Never write "N/A".
- Be concrete and brief: one or two sentences per field. Write in English; this guides the picture and sound and is never spoken.
${INJECTION_GUARD}

Current project: ${projectContext(state)}
Scenes to direct: ${JSON.stringify(scenes)}`);
}

/**
 * Writes Omni's direction into EMPTY fields only. Anything the writer typed,
 * including a single wardrobe line, is left exactly as it was. Returns how
 * many fields were filled.
 */
export function fillSceneDirection(state: StudioState, reply: DirectionReply): number {
  const byName = new Map<string, string | null>();
  for (const character of state.characters) {
    const key = character.name.trim().toLowerCase();
    // An ambiguous name gets no wardrobe rather than the wrong person's.
    byName.set(key, byName.has(key) ? null : character.id);
  }
  let filled = 0;
  for (const proposal of reply.characters ?? []) {
    const character = state.characters.find(item => item.id === proposal.id);
    if (!character || character.appearance.trim() || character.locked || characterReferences(character).length || PLACEHOLDER.test(proposal.appearance)) continue;
    character.appearance = proposal.appearance;
    state.scenes.filter(scene => scene.characterIds.includes(character.id) && scene.takes.length).forEach(scene => { scene.outdated = true; });
    filled++;
  }
  for (const proposal of reply.scenes) {
    const scene = state.scenes.find((item) => item.id === proposal.id);
    if (!scene) continue;
    const direction = { ...scene.direction };
    let changed = 0;
    for (const field of DIRECTION_TEXT) {
      const value = proposal[field];
      if (value && !PLACEHOLDER.test(value) && !direction[field]?.trim()) { direction[field] = value; changed++; }
    }
    const perPerson = {
      wardrobe: proposal.wardrobe?.map((item) => [item.character, item.outfit] as const),
      expression: proposal.expression?.map((item) => [item.character, item.look] as const),
    };
    for (const key of ["wardrobe", "expression"] as const) {
      const map = { ...direction[key] };
      for (const [name, value] of perPerson[key] ?? []) {
        const id = byName.get(name.toLowerCase());
        if (id && scene.characterIds.includes(id) && !PLACEHOLDER.test(value) && !map[id]?.trim()) { map[id] = value; changed++; }
      }
      if (Object.keys(map).length) direction[key] = map;
    }
    if (!changed) continue;
    scene.direction = direction;
    // A take rendered before these details no longer matches the scene.
    if (scene.takes.length) scene.outdated = true;
    filled += changed;
  }
  return filled;
}

export function applyFilmScript(state: StudioState, script: FilmScript): string[] {
  const notices: string[] = [];
  state.roughIdea ??= state.premise;
  if (state.scenes.length) {
    state.scriptUndo = { kind: "rebuild", scenes: structuredClone(state.scenes), characters: structuredClone(state.characters),
      title: state.title, premise: state.premise, world: state.world };
    const archived = new Map((state.archivedScenes ?? []).map(scene => [scene.id, scene]));
    for (const scene of state.scenes) archived.set(scene.id, structuredClone(scene));
    state.archivedScenes = [...archived.values()];
    notices.push("The previous script and its takes are preserved. Undo rebuild restores it; timeline edits remain saved.");
  }
state.title = state.completedDecisions?.includes("setup:title") && state.title.trim() && state.title !== "Untitled story" ? state.title : script.title;
      state.premise = script.premise;
      if (script.world) state.world = script.world;

      // Identity lives in the character id, never in the name. A regenerated
      // script is matched back onto existing characters by name only where
      // that name identifies exactly one of them; anything ambiguous keeps its
      // own id and is reported rather than guessed at.
      const key = (name: string) => name.trim().toLowerCase();
      const occurrences = new Map<string, number>();
      for (const character of state.characters)
        occurrences.set(key(character.name), (occurrences.get(key(character.name)) ?? 0) + 1);
      const ambiguous = new Set(
        [...occurrences].filter(([, count]) => count > 1).map(([name]) => name),
      );
      const matchable = new Map(
        state.characters
          .filter((character) => !ambiguous.has(key(character.name)))
          .map((character) => [key(character.name), character]),
      );
      const claimed = new Set<string>();
      const named = new Set<string>();
      const rebuilt = script.characters.map((incoming) => {
        if (named.has(key(incoming.name)))
          throw new StudioError(
            `The regenerated script uses the name "${incoming.name}" for two characters. Names must identify one person; generate again.`,
            422,
          );
        named.add(key(incoming.name));
        const existing = matchable.get(key(incoming.name));
        if (existing && !claimed.has(existing.id)) {
          claimed.add(existing.id);
          // A locked appearance, one the writer typed, or one read from their
          // photo was reviewed by the user; the model only fills a blank.
          const reviewed = existing.locked || existing.origin === "user" || characterReferences(existing).length > 0;
          return {
            ...existing,
            appearance: reviewed && existing.appearance.trim() ? existing.appearance : incoming.appearance,
          };
        }
        return {
          id: randomUUID(),
          name: incoming.name,
          appearance: incoming.appearance,
          locked: false,
        };
      });
      // Reviewed work is never dropped by a regeneration, even if the new
      // script forgot the character or its name was ambiguous.
      const preserved = state.characters.filter(
        (character) =>
          !claimed.has(character.id) &&
          (character.locked || character.origin === "user" || characterReferences(character).length > 0),
      );
      for (const character of preserved)
        notices.push(
          ambiguous.has(key(character.name))
            ? `"${character.name}" names more than one character here, so the new script was not matched onto it. Its references are kept; rename to keep them apart.`
            : characterReferences(character).length
              ? `The new script does not include "${character.name}". Its reference views are kept, unused.`
              : `The new script does not include "${character.name}". They are kept; add them to a scene's cast in Step 2.`,
        );
      state.characters = [...rebuilt, ...preserved];

      // Cast is resolved against the rebuilt list, and only by unambiguous
      // name: an unresolvable name leaves the cast short and says so, rather
      // than silently attaching the wrong person's references.
      const rebuiltByName = new Map<string, string>();
      const rebuiltDuplicates = new Set<string>();
      for (const character of state.characters) {
        if (rebuiltByName.has(key(character.name))) rebuiltDuplicates.add(key(character.name));
        else rebuiltByName.set(key(character.name), character.id);
      }
      const unresolved = new Set<string>();
      state.scenes = script.scenes.map((scene, index) => {
        const dialogues = scene.dialogues.map((line, lineIndex) => {
          const names = line.speakers?.length ? line.speakers : [line.character];
          const ids = names.map(name => !rebuiltDuplicates.has(key(name)) ? rebuiltByName.get(key(name)) : undefined);
          if (line.speakers?.length && (ids.some(id => !id) || new Set(ids).size !== ids.length))
            throw new StudioError("The group dialogue includes an unknown or repeated speaker. Generate the script again.", 422);
          return { id: `scene-${index + 1}-line-${lineIndex + 1}`, character: names.join(" & "), text: line.text,
            ...(ids.every((id): id is string => !!id) ? { speakerIds: ids } : {}) };
        });
        const characterIds = [...new Set([...scene.characters, ...scene.dialogues.flatMap(line => line.speakers?.length ? line.speakers : [line.character])])]
          .map((name) => {
            if (rebuiltDuplicates.has(key(name))) {
              unresolved.add(name.trim());
              return undefined;
            }
            const id = rebuiltByName.get(key(name));
            if (!id) unresolved.add(name.trim());
            return id;
          })
          .filter((id): id is string => Boolean(id));
        return {
          id: randomUUID(),
          title: scene.title,
          description: scene.visualAction,
          visualAction: scene.visualAction,
          characterIds,
          dialogues,
          ...(scene.narration ? { narration: scene.narration } : {}),
          ...(scene.captionNarration !== undefined ? { captionNarration: scene.captionNarration } : {}),
          // The model assigns lines by position because it has no ids yet; the
          // stored beats address them by the stable id instead.
          ...(scene.shots?.length
            ? {
                beats: scene.shots.map((shot, shotIndex) => ({
                  id: `scene-${index + 1}-beat-${shotIndex + 1}`,
                  visualAction: shot.visualAction,
                  dialogueIds: shot.lines
                    .map((position) => dialogues[position - 1]?.id)
                    .filter((id): id is string => Boolean(id)),
                })),
              }
            : {}),
          takes: [],
        };
      });
      if (unresolved.size)
        notices.push(
          `${[...unresolved].map((name) => `"${name}"`).join(", ")} could not be matched to one character, so ${unresolved.size > 1 ? "those scenes are" : "that scene is"} missing cast. Set the cast in Step 2 before generating.`,
        );
        state.step = "script";
  return notices;
}
