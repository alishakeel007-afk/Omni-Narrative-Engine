/**
 * The vision model is told not to identify anyone, so it opens captions with a
 * generic subject ("A person standing…"). The character's identity belongs to
 * its trigger word, which only our code knows, so it is injected here instead
 * of being requested from the model.
 *
 * The output always has the form `<trigger>, <rest>`. The training worker
 * strips a leading `<trigger>,` before it re-adds the trigger itself, so this
 * is safe to apply repeatedly and to captions saved before this existed.
 */
const GENERIC_SUBJECT = /^(?:an?|the|one)\s+(?:(?:young|older|adult|single|lone|solo)\s+)*(?:person|individual|figure|subject|character|man|woman|male|female|boy|girl|human|someone)\b(?:\s+(?:is|are|was|who is|who's|seen|shown))?[\s,:-]*/i;

const TRIGGER_FORMAT = /^[a-z][a-z0-9-]{2,31}$/;

export function applyTriggerWordToCaption(caption: string, triggerWord: string): string {
  const trigger = triggerWord.trim().toLowerCase();
  if (!TRIGGER_FORMAT.test(trigger)) throw new Error("The character trigger word is invalid.");
  let rest = caption.trim();
  const own = new RegExp(`^${trigger.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*,?\\s*`, "i");
  rest = rest.replace(own, "");
  rest = rest.replace(GENERIC_SUBJECT, "").replace(/^[\s,.:;-]+/, "");
  return rest ? `${trigger}, ${rest.charAt(0).toLowerCase()}${rest.slice(1)}` : trigger;
}
