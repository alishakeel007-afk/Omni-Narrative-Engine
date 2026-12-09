"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Loader2, Lock, MessageSquare, Star, Trash2, Unlock, Upload, UserRound } from "lucide-react";
import { FieldAssist, AssistedInput } from "./field-assist";
import { AssistPanel, useAssist, type AssistResult } from "./assist-panel";
import type { StudioCharacter, StudioState } from "@/types/studio";
import { CharacterReferenceBatch } from "./character-reference-batch";
import { PortraitPlaceholder } from "./stage-illustrations";
import { portraitReadyForReview } from "@/lib/film/portrait-readiness";
import { ReferenceImage } from "./reference-image";
import { characterVisualRole } from "@/lib/film/planned-shots";
import { CharacterDetailsEditor } from "./character-details-editor";
import { characterAppearanceText } from "@/lib/film/character-details";
import { useConfirmAction } from "@/components/ui/confirmation";

type Props = {
  projectId: string;
  characterId?: string;
  initialCharacterId?: string;
  selectionActive?: boolean;
  state: StudioState;
  /** Resolved server-side; the browser cannot read the deployment's limits. */
  onCharacter: (
    characterId: string,
    patch: { name: string; appearance: string; locked: boolean },
  ) => Promise<boolean>;
  onReference: (
    characterId: string,
    referenceId: string,
    operation: "primary" | "remove",
  ) => Promise<boolean>;
  /** Uploads a view and replaces state with the analysed result. */
  onUpload: (form: FormData) => Promise<string | null>;
  onAction: (body: Record<string, unknown>) => Promise<boolean>;
  onState?: (state: StudioState) => void;
};

const MAX_VIEWS = 6;
const MAX_CHARACTERS = 12;

/**
 * Characters for Step 2.
 *
 * Every write here is addressed by the character's stable id, never by its
 * name: a name is display text the user may edit or reuse, so using it as
 * identity is how one character's reference views end up attached to another.
 * The only name-addressed call left is creating a brand new character, where
 * no id exists yet.
 */
export function CharacterPanel({
  projectId,
  characterId,
  initialCharacterId,
  selectionActive = true,
  state,
  onCharacter,
  onReference,
  onUpload,
  onAction,
  onState,
}: Props) {
  const [adding, setAdding] = useState(false);
  const [selectedId, setSelectedId] = useState(characterId ?? state.characters[0]?.id ?? "");
  useEffect(() => { if (initialCharacterId && selectionActive) setSelectedId(initialCharacterId); }, [initialCharacterId, selectionActive]);
  useEffect(() => { if (!characterId && !state.characters.some(character => character.id === selectedId)) setSelectedId(state.characters[0]?.id ?? ""); }, [characterId, selectedId, state.characters]);

  return (
    <section>
      <div className="character-library-heading"><div><h3>Character library</h3><p>Build a consistent cast for your story.</p></div><span>{state.characters.length} {state.characters.length === 1 ? "character" : "characters"}</span></div>
      {!characterId && state.characters.length > 0 && <details className="character-audio-note"><summary>Prepare several characters at once (optional)</summary><CharacterReferenceBatch projectId={projectId} state={state} onAction={onAction} onUpload={onUpload} onState={onState} /></details>}
      {!characterId && state.characters.length ? <div className="character-library">{state.characters.map(character => { const latest = state.messages.filter(message => message.portraitCharacterId === character.id).at(-1); const status = character.locked ? "Identity locked" : character.referenceId ? "Reference approved; identity unlocked" : latest && portraitReadyForReview(latest) ? "Portrait ready for review" : latest?.imageError ? "Request needs attention" : latest ? "Portrait request pending or needs recovery" : characterVisualRole(state, character.id) === "offscreen" ? "Off-screen only in current plans; reference optional" : "Needs reference"; return <button type="button" key={character.id} className={`character-library-card ${selectedId === character.id ? "active" : ""}`} aria-pressed={selectedId === character.id} onClick={() => setSelectedId(character.id)}>
        <span className="character-library-portrait">{character.referenceId ? <ReferenceImage projectId={projectId} referenceId={character.referenceId} alt="" /> : <UserRound aria-hidden size={30} />}</span>
        <span><strong>{character.name}</strong><small>{status} · {Math.max(character.references?.length ?? 0, character.referenceId ? 1 : 0)} references</small></span>
      </button>; })}</div> : null}
      {state.characters.length === 0 ? <p className="film-help">No characters yet. Add one below, or build a script in Setup.</p> :
        <ul className="mt-3 grid gap-3">{state.characters.filter(character => !characterId || character.id === characterId).map(character => <CharacterCard key={character.id} active={Boolean(characterId) || selectedId === character.id} projectId={projectId} state={state} character={character} onCharacter={onCharacter} onReference={onReference} onUpload={onUpload} onAction={onAction} onState={onState} />)}</ul>}
      <details className="character-audio-note"><summary>About character voices</summary><p>{state.language === "ur" ? "Existing voice settings and media are preserved. Switch production to English in Setup before generating new clips." : "English speech is generated with each clip. Voice is not selectable in this version and may differ between clips."}</p></details>

      {!characterId || characterId === "new" ? <>
      <form className="mt-3 flex flex-wrap gap-2" onSubmit={async event => {
        event.preventDefault();
        const form = event.currentTarget;
        const name = String(new FormData(form).get("name") || "").trim();
        if (name && await onAction({ action: "createCharacter", name, expectedRevision: state.revision })) form.reset();
      }}>
        <input name="name" aria-label="New character name" required maxLength={100} placeholder="New character name" className="rounded-lg border border-[var(--line)] px-3 py-2 text-sm" />
        <button type="submit" className="guest-pill" disabled={state.characters.length >= MAX_CHARACTERS}>Add without a photo</button>
      </form>

      {adding ? (
        <AddCharacter
          revision={state.revision}
          onCancel={() => setAdding(false)}
          onUpload={onUpload}
          taken={state.characters.map((item) => item.name.trim().toLowerCase())}
        />
      ) : (
        <button
          type="button"
          onClick={() => setAdding(true)}
          disabled={state.characters.length >= MAX_CHARACTERS}
          className="mt-3 inline-flex items-center gap-1.5 rounded-full border border-[var(--line)] px-3 py-1.5 text-xs font-medium text-[var(--ink)] transition hover:bg-black/[0.04] disabled:opacity-50"
        >
          <Upload className="h-3.5 w-3.5" aria-hidden />
          Add a character from a photo
        </button>
      )}
      </> : null}
    </section>
  );
}

function CharacterCard({
  projectId,
  state,
  character,
  active,
  onCharacter,
  onReference,
  onUpload,
  onAction,
  onState,
}: {
  projectId: string;
  state: StudioState;
  character: StudioCharacter;
  active: boolean;
} & Pick<Props, "onCharacter" | "onReference" | "onUpload" | "onAction" | "onState">) {
  const confirmAction = useConfirmAction();
  const assist = useAssist(projectId);
  const [part, setPart] = useState<"identity" | "story" | "references">("identity");
  const [name, setName] = useState(character.name);
  const [appearance, setAppearance] = useState(character.appearance);
  const [wardrobeDefault, setWardrobeDefault] = useState(character.wardrobeDefault ?? "");
  const [temporaryAppearance, setTemporaryAppearance] = useState(character.temporaryAppearance ?? "");
  const editRevision = useRef(state.revision);
  useEffect(() => { setAppearance(character.appearance); }, [character.appearance]);
  useEffect(() => { setName(character.name); }, [character.name]);
  const [result, setResult] = useState<AssistResult | undefined>();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const portraitRequest = useRef<string | null>(null);
  const portraitInFlight = useRef(false);
  const [pendingPortrait, setPendingPortrait] = useState<string | null>(null);
  const [portraitStatus, setPortraitStatus] = useState("");
  useEffect(() => {
    try { setPendingPortrait(sessionStorage.getItem(`portrait-batch:${projectId}:${character.id}`)); }
    catch { setPortraitStatus("Browser request history is unavailable. Check saved requests and provider history before generation."); }
  }, [projectId, character.id, active]);
  const checkPreviousPortrait = async () => {
    const requestId = sessionStorage.getItem(`portrait-batch:${projectId}:${character.id}`);
    if (!requestId) { setPendingPortrait(null); return; }
    setBusy("check-portrait"); setPortraitStatus("");
    try {
      const response = await fetch(`/api/studio/${encodeURIComponent(projectId)}`, { cache: "no-store" });
      if (!response.ok) throw new Error("Could not check the saved portrait request. Your pending request is preserved.");
      const current = (await response.json()).state as StudioState;
      onState?.(current);
      const message = current.messages.find(item => item.requestId === requestId && item.portraitCharacterId === character.id);
      setPart("references");
      setPortraitStatus(message && portraitReadyForReview(message)
        ? "The portrait is saved. Review it in References before approving it."
        : message ? message.imageError || "The request is saved but publication is unconfirmed. Use Check and recover retained output; do not generate another portrait."
        : "No matching portrait request is saved in this workspace. Submission is unconfirmed; keep this pending marker and check the server/provider logs before allowing another paid request.");
    } catch (cause) { setPortraitStatus(cause instanceof Error ? cause.message : "Portrait status could not be checked. The pending request is preserved."); }
    finally { setBusy(""); }
  };
  const views = character.references ?? [];
  const dirty = name !== character.name || appearance !== character.appearance || wardrobeDefault !== (character.wardrobeDefault ?? "") || temporaryAppearance !== (character.temporaryAppearance ?? "");
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: Event) => event.preventDefault();
    const beforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("studio:unsaved-check", warn);
    window.addEventListener("beforeunload", beforeUnload);
    return () => { window.removeEventListener("studio:unsaved-check", warn); window.removeEventListener("beforeunload", beforeUnload); };
  }, [dirty]);
  const portraitDisabled = Boolean(busy) || characterAppearanceText({ ...character, appearance }).trim().length < 10 || dirty;
  useEffect(() => { if (!dirty) editRevision.current = state.revision; }, [dirty, state.revision]);

  const generatePortrait = async () => {
    setPart("references");
    if (portraitDisabled || portraitInFlight.current) return;
    if (sessionStorage.getItem(`portrait-batch:${projectId}:${character.id}`)) { setError("A batch portrait request needs review. Check its status before starting another."); return; }
    portraitInFlight.current = true;
    try {
      if (!await confirmAction(`Generate 1 reference portrait for ${character.name}? Existing references remain available. This request may incur a charge.`, { title: "Generate a reference portrait?", confirmLabel: "Generate portrait" })) return;
      setBusy("portrait");
      setError("");
      portraitRequest.current ??= crypto.randomUUID();
      const requestId = portraitRequest.current;
      sessionStorage.setItem(`portrait-batch:${projectId}:${character.id}`, requestId);
      setPendingPortrait(requestId);
      const ok = await onAction({
        action: "generatePortrait",
        characterId: character.id,
        requestId,
        expectedRevision: state.revision,
      });
      if (ok) {
        const response = await fetch(`/api/studio/${encodeURIComponent(projectId)}`, { cache: "no-store" });
        if (!response.ok) throw new Error("The portrait outcome could not be checked. Review the request before retrying.");
        const current = (await response.json()).state as StudioState;
        onState?.(current);
        const message = current.messages.find(item => item.requestId === requestId && item.portraitCharacterId === character.id);
        console.info("[studio-portrait-ui]", JSON.stringify({ event: "result_recognized", outcome: message && portraitReadyForReview(message) ? "ready" : message?.imageError ? "failed" : "unconfirmed" }));
        if (message && portraitReadyForReview(message)) { sessionStorage.removeItem(`portrait-batch:${projectId}:${character.id}`); portraitRequest.current = null; }
        else setError(message?.imageError || "Portrait storage is not confirmed. Check the request before trying again.");
      } else setError("The portrait request did not complete. Check the workspace error before retrying; no automatic retry was made.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The portrait request could not be completed.");
    } finally {
      portraitInFlight.current = false;
      setBusy("");
    }
  };

  const save = async (locked: boolean) => {
    setBusy(locked ? "lock" : "save");
    setError("");
    const ok = await onAction({ action: "character", characterId: character.id, name, appearance, locked, wardrobeDefault, temporaryAppearance, expectedRevision: editRevision.current });
    if (!ok) setError("That change was not saved. The project may have changed; reload before retrying.");
    setBusy("");
  };

  const upload = async (chosen: File, label: string) => {
    setBusy("upload");
    setError("");
    const form = new FormData();
    form.set("file", chosen);
    // Addressed by id so a rename, or two characters sharing a name, cannot
    // attach this view to the wrong person.
    form.set("characterId", character.id);
    form.set("name", character.name);
    form.set("view", label);
    form.set("expectedRevision", String(state.revision));
    const problem = await onUpload(form);
    if (problem) setError(problem);
    setBusy("");
  };

  const context = {
    field: "characterAppearance",
    language: state.language ?? "en",
    assist: state.assist ?? "guided",
    depends: `${character.id}:${character.name}`,
  } as const;

  return (
    <li className="character-editor" hidden={!active}>
      <div className="character-editor-layout"><aside className="character-editor-aside"><div className="character-editor-portrait">{character.referenceId ? <ReferenceImage projectId={projectId} referenceId={character.referenceId} alt={`Reference portrait of ${character.name}`} /> : <PortraitPlaceholder />}</div><strong>{character.name}</strong><p>{character.referenceId ? "Selected reference" : characterVisualRole(state, character.id) === "offscreen" ? "Off-screen only in the current shot plans; a visual reference is optional." : "Illustration only. Add a reference to guide this character's appearance."}</p><div className="character-reference-actions"><button type="button" className="guest-pill" onClick={() => setPart("references")}>{character.referenceId ? "Review references" : "Prepare reference"}</button></div></aside><div className="character-editor-fields">
      <input
        ref={file}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={(event) => {
          const chosen = event.target.files?.[0];
          event.target.value = "";
          if (chosen) void upload(chosen, views.length ? "Additional view" : "Primary");
        }}
      />
      <div className="mb-5 flex flex-wrap gap-2" role="group" aria-label="Character details">
        {([ ["identity", "Identity"], ["story", "Their story"], ["references", "References"] ] as const).map(([id, label]) => <button type="button" key={id} className={`guest-pill ${part === id ? "active" : ""}`} aria-pressed={part === id} onClick={() => { setError(""); setPart(id); }}>{label}</button>)}
      </div>
      {pendingPortrait && <button type="button" className="guest-pill mb-3" disabled={Boolean(busy)} onClick={() => void checkPreviousPortrait()}>Check previous portrait request</button>}
      {pendingPortrait && <p className="film-help mb-3">Pending portrait request: <code>{pendingPortrait}</code></p>}
      {portraitStatus && <p role="status" className="film-help mb-3">{portraitStatus}</p>}
      <div hidden={part !== "identity"}>
      <div className="flex flex-wrap items-start gap-3">
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          aria-label="Character name"
          disabled={character.locked}
          className="min-w-40 flex-1 border-b border-[var(--line)] bg-transparent pb-1 text-base font-semibold text-[var(--ink)] outline-none focus:border-[var(--ink)]"
        />
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--muted)]">
          {character.locked ? (
            <>
              <Lock className="h-3.5 w-3.5" aria-hidden />
              Locked
            </>
          ) : (
            <>
              <Unlock className="h-3.5 w-3.5" aria-hidden />
              Not locked
            </>
          )}
        </span>
      </div>

      <label className="mt-3 block">
        <span className="text-xs font-medium text-[var(--ink)]">Appearance</span>
        <span className="ml-2 text-xs text-[var(--muted)]">
          Face, hair, build and distinctive details. Choose scene outfits in Set the scene.
        </span>
        <textarea
          value={appearance}
          onChange={(event) => {
            setAppearance(event.target.value);
            assist.cancel();
          }}
          rows={3}
          disabled={character.locked}
          className="mt-1.5 w-full rounded-xl border border-[var(--line)] px-3 py-2.5 text-sm leading-6 text-[var(--ink)] outline-none focus:border-[var(--ink)] disabled:opacity-60"
        />
      </label>

      {!character.locked ? <FieldAssist projectId={projectId} state={state} field="characterName" characterId={character.id} label="suggest a name" value={name} onAccept={setName} /> : null}
      <label className="mt-4 block text-sm">Default wardrobe<input className="decision-input mt-2" value={wardrobeDefault} maxLength={1000} onChange={event => setWardrobeDefault(event.target.value)} /></label>
      <CharacterDetailsEditor character={character} onSave={details => onAction({ action: "characterDetails", characterId: character.id, details, expectedRevision: state.revision })} />
      {(name !== character.name || appearance !== character.appearance || wardrobeDefault !== (character.wardrobeDefault ?? "")) && state.scenes.some(scene => scene.plannedShots?.some(shot => shot.characterIds.includes(character.id) && (state.storyboards?.some(board => board.sceneId === scene.id && board.shotId === shot.id) || state.shotVideoTakes?.some(take => take.sceneId === scene.id && take.shotId === shot.id)))) && <p className="film-help">Changes to this character's identity or wardrobe may make their existing shot media outdated. The media remains saved; regeneration is a separate optional paid action.</p>}
      <label className="mt-4 block text-sm">Temporary appearance notes<input className="decision-input mt-2" value={temporaryAppearance} maxLength={1000} onChange={event => setTemporaryAppearance(event.target.value)} /></label>
      </div>
      <div hidden={part !== "story"}><p className="film-help mb-3">What drives this person, and how do they relate to the others?</p>{([ ["narrativeRole", "Narrative role"], ["personality", "Personality"], ["background", "Background"] ] as const).map(([field,label]) => character[field] ? <p className="film-help mb-2" key={field}><strong>{label}:</strong> {character[field]}</p> : null)}
        {(["motivation", "relationships"] as const).map(field => <div className="mb-5" key={field}>
          <AssistedInput projectId={projectId} state={state} field={field} characterId={character.id} label={`suggest ${field}`}
            inputLabel={field === "motivation" ? "Motivation" : "Relationships"} rows={2} value={character[field] ?? ""}
            onSave={async answer => { const ok = await onAction({ action: "character", characterId: character.id, name: character.name, appearance: character.appearance, locked: character.locked, expectedRevision: state.revision, [field]: answer }); if (!ok) setError("Story detail was not saved. Reload if the project changed."); return ok; }} />
        </div>)}
      </div>

      <div hidden={part !== "references"}>
      <div className="mt-3 flex flex-wrap gap-3">
        <button type="button" className="guest-pill" disabled={portraitDisabled} aria-busy={busy === "portrait"} title="Uses provider credits." onClick={() => void generatePortrait()}>
          {busy === "portrait" ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Star className="h-3.5 w-3.5" aria-hidden />}
          {busy === "portrait" ? "Generating concept portrait…" : character.referenceId ? "Generate another concept portrait" : "Generate concept portrait"}
        </button>
        <button type="button" className="film-text-button" onClick={async () => {
          if (await confirmAction("You must first remove this character from scene casts and dialogue. Undo script change restores the character and references.", { title: "Remove this character?", confirmLabel: "Remove character", tone: "danger" }))
            void onAction({ action: "removeCharacter", characterId: character.id, expectedRevision: state.revision });
        }}>Remove character</button>
      </div>
      {busy === "portrait" ? <p role="status" aria-live="polite" className="film-help">Omni is creating the portrait. This can take a few minutes; the request will not be retried automatically.</p> : null}
      <p className="film-help">{character.referenceId && character.locked ? "Identity is ready. You can manage references or optionally generate another portrait; generation uses provider credits." : "Portrait generation uses provider credits. Save the appearance first, then approve a result as a reference and lock the reviewed identity."}</p>
      {!state.messages.some(message => message.portraitCharacterId === character.id && portraitReadyForReview(message)) && state.messages.filter(message => message.portraitCharacterId === character.id && message.requestId && !portraitReadyForReview(message)).map(message => <button key={`recover-${message.id}`} type="button" className="guest-pill mt-2" disabled={Boolean(busy)} onClick={async () => { setBusy("recover"); setError(""); try { const ok = await onAction({ action: "recoverPortrait", characterId: character.id, requestId: message.requestId, expectedRevision: state.revision }); if (!ok) throw new Error("Recovery could not be confirmed. Check the project error and provider history."); if (sessionStorage.getItem(`portrait-batch:${projectId}:${character.id}`) === message.requestId) sessionStorage.removeItem(`portrait-batch:${projectId}:${character.id}`); } catch (cause) { setError(cause instanceof Error ? cause.message : "Recovery failed."); } finally { setBusy(""); } }}>Check and recover retained output</button>)}
      {state.messages.filter(message => message.portraitCharacterId === character.id).map(message => <div key={message.id} className="mt-3">
        {message.imageError || message.image?.error ? <p role="alert" className="film-help">{message.imageError || message.image?.error}</p> : null}
        {portraitReadyForReview(message) && message.image?.url ? <>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={message.image.url} alt={`Concept portrait of ${character.name}`} className="h-40 w-40 rounded-lg object-cover" />
          <button type="button" className="guest-pill mt-2" disabled={Boolean(busy) || views.length >= MAX_VIEWS} onClick={async () => {
            setBusy("approve"); setError("");
            try {
              const form = new FormData();
              if (message.image!.stored) form.set("portraitMessageId", message.id);
              else { let response: Response; try { response = await fetch(message.image!.url!); } catch { throw new Error("The legacy portrait could not be reached. Check your connection before approval."); } if (!response.ok) throw new Error("The legacy portrait could not be loaded for approval."); const blob = await response.blob(); form.set("file", new File([blob], "approved-portrait.png", { type: blob.type || "image/png" })); }
              form.set("characterId", character.id);
              form.set("name", character.name);
              form.set("view", "Approved generated portrait");
              form.set("skipAnalysis", "true");
              form.set("expectedRevision", String(state.revision));
              const problem = await onUpload(form);
              if (problem) throw new Error(problem);
            } catch (cause) { setError(cause instanceof Error ? cause.message : "The portrait could not be approved."); }
            setBusy("");
          }}>Approve and use as reference</button>
        </> : message.image && ["queued", "rendering"].includes(message.image.status) ?
          <button type="button" className="guest-pill" onClick={() => void onAction({ action: "poll" })}>Check portrait status</button> : null}
      </div>)}

      </div>
      <div hidden={part !== "identity"}>
      {character.locked ? (
        <p className="mt-1.5 text-xs leading-5 text-[var(--muted)]">
          Locked so generation keeps this appearance. Unlock to edit it — every
          scene this character appears in will need regenerating.
        </p>
      ) : (
        <>
          <FieldAssist projectId={projectId} state={state} field="characterAppearance" characterId={character.id} label={`describe ${name || "this character"}`} value={appearance} onAccept={setAppearance} />
        </>
      )}

      </div>
      <div hidden={part !== "references"}>
      <div className="mt-4">
        <span className="text-xs font-medium text-[var(--ink)]">
          Reference views ({views.length}/{MAX_VIEWS})
        </span>
        {views.length === 0 ? (
          <p className="mt-1.5 text-xs leading-5 text-[var(--muted)]">
            No reference views. Generation needs at least one, and the
            appearance above is written from them.
          </p>
        ) : (
          <ul className="mt-2 flex flex-wrap gap-2">
            {views.map((view) => {
              const primary = character.referenceId === view.id;
              return (
                <li key={view.id} className="w-28">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <ReferenceImage
                    projectId={projectId}
                    referenceId={view.id}
                    alt={`${character.name}: ${view.label}`}
                    className="h-28 w-28 rounded-xl border border-[var(--line)] object-cover"
                  />
                  <span className="mt-1 block truncate text-xs text-[var(--muted)]">
                    {view.label}
                  </span>
                  <div className="mt-1 flex gap-1">
                    <button
                      type="button"
                      disabled={primary}
                      aria-label={primary ? "Primary view" : "Make primary"}
                      onClick={() => void onAction({ action: "reference", characterId: character.id, referenceId: view.id, operation: "primary", expectedRevision: state.revision }).then(ok => { if (!ok) setError("Reference change failed. Reload if the project changed."); })}
                      className="rounded-full border border-[var(--line)] p-1 text-[var(--ink)] transition hover:bg-black/[0.04] disabled:bg-[var(--accent)] disabled:opacity-100"
                    >
                      <Star className="h-3 w-3" aria-hidden />
                    </button>
                    <button
                      type="button"
                      aria-label="Remove view"
                      onClick={async () => {
                        if (await confirmAction("The character will be unlocked and affected scenes will need review. Existing takes and timeline edits stay saved.", { title: "Remove this reference view?", confirmLabel: "Remove view", tone: "danger" }))
                          void onAction({ action: "reference", characterId: character.id, referenceId: view.id, operation: "remove", expectedRevision: state.revision }).then(ok => { if (!ok) setError("Reference change failed. Reload if the project changed."); });
                      }}
                      className="rounded-full border border-[var(--line)] p-1 text-[var(--ink)] transition hover:bg-black/[0.04]"
                    >
                      <Trash2 className="h-3 w-3" aria-hidden />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        <button
          type="button"
          disabled={views.length >= MAX_VIEWS || busy === "upload"}
          onClick={() => file.current?.click()}
          className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-[var(--line)] px-3 py-1.5 text-xs font-medium text-[var(--ink)] transition hover:bg-black/[0.04] disabled:opacity-50"
        >
          {busy === "upload" ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          ) : (
            <Upload className="h-3.5 w-3.5" aria-hidden />
          )}
          {busy === "upload" ? "Reading the photo…" : "Upload reference photo"}
        </button>
        {busy === "upload" ? (
          <p className="mt-1.5 text-xs text-[var(--muted)]">
            Every view is re-read together, so the appearance below may change.
            Review it before locking.
          </p>
        ) : null}
      </div>

      </div>
      {assist.error ? <p role="alert" className="mt-3 text-sm">{assist.error}</p> : null}
      {error ? (
        <p role="alert" className="mt-3 text-xs font-medium text-[var(--ink)]">
          {error}
        </p>
      ) : null}
      {dirty && <p role="status" className="film-help">Unsaved identity changes</p>}

      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={!dirty || busy !== ""}
          onClick={() => void save(character.locked)}
          className="inline-flex items-center gap-1.5 rounded-full border border-[var(--line)] px-4 py-2 text-xs font-semibold text-[var(--ink)] transition hover:bg-black/[0.04] disabled:opacity-50"
          hidden={part !== "identity"}
        >
          {busy === "save" ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          ) : (
            <Check className="h-3.5 w-3.5" aria-hidden />
          )}
          Save identity
        </button>
        {character.locked ? (
          <button
            type="button"
            disabled={busy !== ""}
            onClick={() => void save(false)}
            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--line)] px-4 py-2 text-xs font-semibold text-[var(--ink)] transition hover:bg-black/[0.04] disabled:opacity-50"
          >
            <Unlock className="h-3.5 w-3.5" aria-hidden />
            Unlock to edit
          </button>
        ) : (
          <button
            type="button"
            disabled={busy !== "" || views.length === 0}
            onClick={() => void save(true)}
            title={views.length === 0 ? "Add a reference view first" : undefined}
            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-[var(--ink)] transition hover:opacity-90 disabled:opacity-50"
          >
            {busy === "lock" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            ) : (
              <Lock className="h-3.5 w-3.5" aria-hidden />
            )}
            Lock identity
          </button>
        )}
      </div>
      </div></div>
    </li>
  );
}

/**
 * Creating a character.
 *
 * This is the one place a name is the address, because the character does not
 * exist yet and has no id. The name is checked against the ones already in the
 * project first, so an upload cannot merge into an existing character by
 * accident.
 */
function AddCharacter({
  taken,
  revision,
  onUpload,
  onCancel,
}: {
  taken: string[];
  revision: number;
  onUpload: Props["onUpload"];
  onCancel: () => void;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const clash = taken.includes(name.trim().toLowerCase());

  return (
    <div className="mt-3 rounded-xl border border-[var(--line)] p-4">
      <label className="block">
        <span className="text-xs font-medium text-[var(--ink)]">Name <span className="font-normal text-[var(--muted)]">Optional</span></span>
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Name them now, or later"
          className="mt-1.5 w-full rounded-lg border border-[var(--line)] px-3 py-2 text-sm text-[var(--ink)] outline-none placeholder:text-[var(--muted)] focus:border-[var(--ink)]"
        />
      </label>
      {clash ? (
        <p className="mt-1.5 text-xs font-medium text-[var(--ink)]">
          {name.trim()} is already in this project. Use a different name, or add
          a view to the existing character instead.
        </p>
      ) : null}
      <input
        ref={file}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={(event) => {
          const chosen = event.target.files?.[0];
          event.target.value = "";
          if (!chosen) return;
          void (async () => {
            setBusy(true);
            setError("");
            const form = new FormData();
            form.set("file", chosen);
            form.set("name", name.trim());
            form.set("view", "Primary");
            form.set("createCharacter", "true");
            form.set("expectedRevision", String(revision));
            const problem = await onUpload(form);
            setBusy(false);
            if (problem) setError(problem);
            else onCancel();
          })();
        }}
      />
      {error ? (
        <p role="alert" className="mt-2 text-xs font-medium text-[var(--ink)]">
          {error}
        </p>
      ) : null}
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          disabled={clash || busy}
          onClick={() => file.current?.click()}
          className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-[var(--ink)] transition hover:opacity-90 disabled:opacity-50"
        >
          {busy ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          ) : (
            <Upload className="h-3.5 w-3.5" aria-hidden />
          )}
          {busy ? "Omni is reading the photo…" : "Choose a photo"}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="rounded-full border border-[var(--line)] px-4 py-2 text-xs font-medium text-[var(--ink)] transition hover:bg-black/[0.04]"
        >
          Cancel
        </button>
      </div>
      <p className="mt-2 text-xs leading-5 text-[var(--muted)]">
        Upload a photo alone and Omni will extract an editable appearance. Add
        a name now or after reviewing it. The photo does not clone a voice,
        and a likeness is never guaranteed.
      </p>
    </div>
  );
}
