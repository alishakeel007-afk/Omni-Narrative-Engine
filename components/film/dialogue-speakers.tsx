"use client";

import { useEffect, useState } from "react";
import type { StudioCharacter } from "@/types/studio";
import { ErrorNotice } from "@/components/ui/error-notice";

/** IDs keep speakers separate even when names change or happen to match. */
export function DialogueSpeakers({ characters, selected, onChange, disabled = false }: {
  characters: StudioCharacter[];
  selected: string[];
  onChange: (ids: string[]) => void | Promise<unknown>;
  disabled?: boolean;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState(selected);
  const selectedKey = JSON.stringify(selected);
  useEffect(() => { if (!saving) setDraft(JSON.parse(selectedKey)); }, [selectedKey, saving]);
  const choose = async (ids: string[]) => {
    setDraft(ids); setSaving(true); setError("");
    try { if (await onChange(ids) === false) throw new Error(); }
    catch { setDraft(selected); setError("The speakers could not be saved. Please try again."); }
    finally { setSaving(false); }
  };
  return <fieldset disabled={disabled || saving} className="min-w-0 w-full">
    <legend className="text-xs font-semibold">Who says this line?</legend>
    <div className="mt-2 flex flex-wrap items-center gap-3">
      {characters.map(character => <label key={character.id} className="inline-flex items-center gap-2 text-sm">
        <input type="checkbox" checked={draft.includes(character.id)} disabled={draft.length === 1 && draft.includes(character.id)}
          onChange={event => void choose(event.target.checked ? [...draft, character.id] : draft.filter(id => id !== character.id))} />
        {character.name}
      </label>)}
      {characters.length > 1 ? <button type="button" className="guest-pill" onClick={() => void choose(characters.map(character => character.id))}>All characters in this scene</button> : null}
    </div>
    {draft.length > 1 ? <p className="film-help">These characters say this line together, in unison. Add separate lines for a back-and-forth conversation.</p> : null}
    {saving ? <p role="status" className="film-help">Saving speakers…</p> : null}
    {error ? <ErrorNotice message={error} /> : null}
  </fieldset>;
}
