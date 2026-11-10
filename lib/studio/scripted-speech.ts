import { createHash } from "node:crypto";
import { generateUrduElevenLabsSpeech } from "@/lib/audio/elevenlabs-urdu-tts";
import { dialogueSpeakerIds, spokenDialogue, type StudioScene, type StudioState } from "@/types/studio";
import { StudioError } from "./store";

export type ScriptedSpeech = { key: string; audio_base64: string; group: number; text: string; speakerId: string; speakerName?: string; language: "en" | "ur" };

/** One group is one turn. Multiple speakers in that group speak in unison. */
export async function prepareScriptedSpeech(state: StudioState, scene: StudioScene, saved: ScriptedSpeech[] = [], onPrepared?: (assets: ScriptedSpeech[]) => Promise<void>) {
  const language = state.language ?? "en";
  // English is native audiovisual generation: never call a separate speech provider.
  if (language !== "ur") return [];
  const turns = scene.narration?.trim()
    ? [{ text: scene.narration.trim(), speakers: ["narrator"] }]
    : spokenDialogue(scene).map(line => ({ text: line.text, speakers: dialogueSpeakerIds(line, state.characters) }));
  if (turns.some(turn => !turn.speakers.length)) throw new StudioError("Assign each spoken line to a character before generating.");
  if (language === "ur" && turns.some(turn => !/[\u0600-\u06ff]/u.test(turn.text))) throw new StudioError("Use Urdu-script spoken lines when Urdu is selected. Your original script is saved.");
  if (turns.reduce((total, turn) => total + turn.speakers.length, 0) > 24)
    throw new StudioError("This scene needs more than 24 voice clips. Split it into scenes or assign fewer speakers to shared lines.");
  const assets: ScriptedSpeech[] = [];
  for (const [group, turn] of turns.entries()) for (const speakerId of turn.speakers) {
    const characterIndex = state.characters.findIndex(character => character.id === speakerId);
    const character = state.characters[characterIndex];
    const voice = character?.voice ?? { archetype: speakerId === "narrator" ? "narrator" : character?.details?.gender?.toLowerCase() === "female" ? "hero_female" : "hero_male", gender: "" };
    const speakerName = character?.name ?? "Off-screen narrator";
    const key = createHash("sha256").update(JSON.stringify({ language, text: turn.text, speakerId, group, voice })).digest("hex");
    const existing = saved.find(asset => asset.key === key);
    if (existing) { assets.push({ ...existing, speakerName }); continue; }
    const audio = (await generateUrduElevenLabsSpeech({ text: turn.text, voiceProfile: voice })).audioBuffer;
    if (audio.byteLength < 10 || audio.byteLength > 2 * 1024 * 1024) throw new StudioError("The speech provider returned an unusable audio clip. Retry this scene.", 502);
    assets.push({ key, audio_base64: Buffer.from(audio).toString("base64"), group, text: turn.text, speakerId, speakerName, language });
    if (assets.reduce((total, asset) => total + asset.audio_base64.length, 0) > 12_000_000)
      throw new StudioError("This scene's speech is too large. Shorten or split its spoken lines before generating.");
    // Persist every completed line before asking a provider for another one.
    await onPrepared?.([...assets]);
  }
  return assets;
}
