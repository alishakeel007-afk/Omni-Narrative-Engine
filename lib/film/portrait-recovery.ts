import type { StudioMessage } from "@/types/studio";

/** Recovery uses saved owner-scoped requests; session storage is not authoritative. */
export function latestRecoverablePortrait(messages: StudioMessage[], characterId: string): StudioMessage | undefined {
  return messages.filter(item => item.portraitCharacterId === characterId && !!item.requestId && !!item.imageRequest && !item.image?.stored).at(-1);
}
