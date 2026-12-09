"use client";

import { useEffect, useRef, useState } from "react";
import { Clapperboard } from "lucide-react";
import { FrameDiagram } from "./stage-illustrations";
import type { PlannedShot, StudioScene, StudioState } from "@/types/studio";
import { clipLengthProblem, shotProviderDuration, type ClipCapability } from "@/lib/film/duration";
import { initialShotPlan, plannedShotProblem, visibleCastWarnings } from "@/lib/film/planned-shots";
import { selectShotReferences, resolveShotWardrobe } from "@/lib/film/shot-prompt";
import { runtimePlanSummary } from "@/lib/film/runtime-plan";
import { resolveShotVisualContext } from "@/lib/film/shot-visual-context";

export function PlannedShotsEditor({ projectId, scene, state, capability, save, initialShotId, onShotChange }: { projectId?: string; scene: StudioScene; state: StudioState; capability?: ClipCapability; save: (body: Record<string, unknown>) => Promise<boolean>; initialShotId?: string; onShotChange?: (shotId: string) => void }) {
  const options = capability?.options ?? [5];
  const [shots, setShots] = useState<PlannedShot[]>(() => structuredClone(scene.plannedShots ?? initialShotPlan(scene, scene.requestedSeconds ?? state.clipSeconds ?? options[0])));
  const [busy, setBusy] = useState(false);
  const [selectedShotId, setSelectedShotId] = useState(shots.find(shot => shot.id === initialShotId)?.id ?? shots[0]?.id ?? "");
  const baseRevision = useRef(state.revision);
  const lastSaved = useRef(JSON.stringify(shots));
  useEffect(() => {
    if (JSON.stringify(shots) !== lastSaved.current) return;
    baseRevision.current = state.revision;
    if (scene.plannedShots?.length && JSON.stringify(scene.plannedShots) !== lastSaved.current) {
      lastSaved.current = JSON.stringify(scene.plannedShots);
      setShots(structuredClone(scene.plannedShots));
      setSelectedShotId(current => scene.plannedShots?.some(shot => shot.id === current) ? current : scene.plannedShots?.[0]?.id ?? "");
    }
  }, [state.revision, scene.plannedShots, shots]);
  const [message, setMessage] = useState("");
  const update = (index: number, patch: Partial<PlannedShot>) => setShots(current => current.map((shot, i) => i === index ? { ...shot, ...patch } : shot));
  const problem = plannedShotProblem(scene, shots, options);
  const plannedSeconds = shots.reduce((total, shot) => total + shot.expectedSeconds, 0);
  const filmSeconds = state.scenes.reduce((total, item) => total + (item.id === scene.id ? plannedSeconds : (item.plannedShots ?? []).reduce((sum, shot) => sum + shot.expectedSeconds, 0)), 0);
  const runtimeNotice = runtimePlanSummary({ ...state, scenes: state.scenes.map(item => item.id === scene.id ? { ...item, plannedShots: shots } : item) }).notice;
  const isDraft = !scene.plannedShots?.length;
  const dirty = isDraft || JSON.stringify(shots) !== lastSaved.current;
  useEffect(() => {
    if (!dirty || isDraft && JSON.stringify(shots) === lastSaved.current) return;
    const warn = (event: Event) => event.preventDefault();
    const beforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("studio:unsaved-check", warn);
    window.addEventListener("beforeunload", beforeUnload);
    return () => { window.removeEventListener("studio:unsaved-check", warn); window.removeEventListener("beforeunload", beforeUnload); };
  }, [dirty, isDraft, shots]);
  const revision = [...(state.storyRevisions ?? [])].reverse().find(item => item.sceneIds.includes(scene.id));
  const before = revision?.before?.find(item => item.id === scene.id);
  const after = revision?.after?.find(item => item.id === scene.id);
  return <div className="space-y-5"><p className="film-help">{isDraft ? "Unsaved shot draft - save the plan to add these shots to your film." : "Select a shot to edit its direction and dialogue."} {isDraft ? "Draft duration" : "Planned duration"}: {plannedSeconds.toFixed(1)}s. Film plan: {filmSeconds.toFixed(1)}s{state.storyPlan?.targetSeconds ? `; target ${state.storyPlan.targetSeconds}s (difference ${(filmSeconds - state.storyPlan.targetSeconds).toFixed(1)}s)` : ""}.</p><p role="status" className="film-help">{busy ? "Saving shot plan..." : dirty ? "Unsaved shot changes" : "Shot plan saved"}</p>
    {runtimeNotice && <p role="status" className="film-help">{runtimeNotice}</p>}
    {dirty && (state.storyboards?.some(item => item.sceneId === scene.id) || state.shotVideoTakes?.some(item => item.sceneId === scene.id)) && <p className="film-help">Changes to this scene's shot plan, including a recipe upgrade, may make existing storyboards or videos outdated. Existing media remains saved; regeneration is a separate optional paid action.</p>}
    <div className="shot-strip">{shots.map((shot, index) => <button type="button" key={shot.id} className={`shot-strip-card ${selectedShotId === shot.id ? "active" : ""}`} aria-pressed={selectedShotId === shot.id} onClick={() => { setSelectedShotId(shot.id); onShotChange?.(shot.id); }}><span className="shot-strip-art">{projectId && state.selectedStoryboards?.[JSON.stringify([scene.id, shot.id])] ? <img src={`/api/studio/${encodeURIComponent(projectId)}/media?storyboardId=${encodeURIComponent(state.selectedStoryboards[JSON.stringify([scene.id, shot.id])])}`} alt="" /> : <FrameDiagram framing={/over.the.shoulder/i.test(shot.camera) ? "over" : /close/i.test(shot.camera) ? "close" : /medium/i.test(shot.camera) ? "medium" : "wide"} />}<small>{String(index + 1).padStart(2, "0")}</small></span><strong>Shot {index + 1}</strong><span>{shot.visualAction || "Describe this shot"}</span><small>{shot.camera || "Camera open"} - {shot.expectedSeconds}s - {scene.plannedShots?.some(item => item.id === shot.id) ? "Planned" : "Draft"}</small><small>{state.characters.filter(character => shot.characterIds.includes(character.id)).map(character => character.name).join(", ") || "No cast"}</small></button>)}</div>
    {shots.map((shot, index) => <section key={shot.id} hidden={selectedShotId !== shot.id} className="shot-detail rounded-xl border border-[var(--line)] p-4 space-y-3">
      <div className="flex flex-wrap items-center gap-3"><strong>Shot {index + 1}</strong>
        <button type="button" className="film-text-button" disabled={index === 0} onClick={() => setShots(current => { const next = [...current]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; return next; })}>Move up</button>
        <button type="button" className="film-text-button" disabled={index === shots.length - 1} onClick={() => setShots(current => { const next = [...current]; [next[index + 1], next[index]] = [next[index], next[index + 1]]; return next; })}>Move down</button>
        <button type="button" className="film-text-button" disabled={shots.length === 1 || shot.dialogueIds.length > 0} onClick={() => { setShots(current => current.filter(item => item.id !== shot.id)); setSelectedShotId(shots[index === 0 ? 1 : index - 1]?.id ?? ""); }}>Remove</button></div>
      <label className="block text-sm">Visual action<textarea className="decision-input mt-2" value={shot.visualAction} onChange={event => update(index, { visualAction: event.target.value })} /></label>
      {shot.narrativeReview && <div role="status" className="film-help"><p>The scene narrative or assigned dialogue changed. Compare the shot with the revised scene, edit it if needed, then mark it reviewed and save the plan.</p>{before && after && <details><summary>See the latest narrative change</summary><p>Before: {before.visualAction}</p><p>After: {after.visualAction}</p>{before.title !== after.title && <p>Scene title: {before.title} â†’ {after.title}</p>}{before.dialogues.map((line, i) => line.text !== after.dialogues[i]?.text ? <p key={line.id}>{line.character}: {line.text} â†’ {after.dialogues[i]?.text}</p> : null)}{before.narrativeEvents?.map((event, i) => JSON.stringify(event) !== JSON.stringify(after.narrativeEvents?.[i]) ? <p key={event.id}>Story event {event.entityId} ({event.attribute}): {event.after} â†’ {after.narrativeEvents?.[i]?.after}</p> : null)}</details>}<p>Existing storyboard versions and approvals remain saved. An approval may become stale when its requirements change; review its status in Generate Video. No media is regenerated automatically.</p></div>}
      {shot.narrativeReview && <button type="button" className="guest-pill" onClick={() => update(index, { narrativeReview: false })}>Mark this shot reviewed</button>}
      {shot.durationReview && <p role="status" className="film-help">The planner did not provide a shot duration. Review and confirm the estimate before production.</p>}
      {shot.durationReview && <button type="button" className="guest-pill" onClick={() => update(index, { durationReview: false })}>Confirm shot duration</button>}
      {shot.castReview && <p role="status" className="film-help">Review who is actually visible. Dialogue speakers and people mentioned in the action may be off-camera.</p>}
      {shot.castReview && <button type="button" className="guest-pill" onClick={() => update(index, { castReview: false })}>Confirm visible cast</button>}
      {shot.promptRecipe !== "film-bible-9" && <button type="button" className="guest-pill" onClick={() => update(index, { promptRecipe: "film-bible-9" })}>Review updated visual direction for this shot</button>}
      {shot.promptRecipe === "film-bible-9" && (() => { const context=resolveShotVisualContext(state,scene,shot); return <div className="film-help"><p>Effective location ({context.locationSource}): {context.location || "Not resolved"}.</p><p>Time: {context.timeOfDay || "Not specified"}; lighting: {context.lighting || "Not specified"}.</p><p>Continuity ({shot.continuity?.trim() ? "shot notes" : "inherited guidance"}): {context.continuity}</p>{context.warnings.map(warning=><p role="status" key={warning}>{warning}</p>)}<p>Saving an upgraded shot changes its requirements; review its storyboard approval before generating.</p></div>; })()}
      {(shot.promptRecipe === "film-bible-5" || shot.promptRecipe === "film-bible-6" || shot.promptRecipe === "film-bible-7" || shot.promptRecipe === "film-bible-8" || shot.promptRecipe === "film-bible-9") && <label className="block text-sm">Starting frame (describe the single initial moment)<textarea className="decision-input mt-2" value={shot.startingFrame ?? ""} onChange={event => update(index, { startingFrame: event.target.value })} /><span className="film-help">Leave empty to use the visual action; describe the starting moment separately when the action unfolds over time.</span></label>}
      {(shot.promptRecipe === "film-bible-5" || shot.promptRecipe === "film-bible-6" || shot.promptRecipe === "film-bible-7" || shot.promptRecipe === "film-bible-8" || shot.promptRecipe === "film-bible-9") && <label className="block text-sm">Shot location override (optional)<input className="decision-input mt-2" value={shot.locationOverride ?? ""} onChange={event => update(index, { locationOverride: event.target.value })} /></label>}
      {shot.promptRecipe === "film-bible-9" && <details className="shot-advanced"><summary>Shot environment and essential text</summary>{([["locationId","Recurring location ID"],["location","Planned location"],["timeOfDay","Time of day"],["lighting","Lighting"],["weather","Weather"],["transition","Intentional transition"],["essentialText","Essential exact text for editorial overlay"]] as const).map(([key,label])=><label key={key} className="block text-sm">{label}<input className="decision-input mt-2" value={shot.visualContext?.[key] ?? ""} onChange={event=>update(index,{visualContext:{...shot.visualContext,[key]:event.target.value}})}/></label>)}<p className="film-help">Exact text is kept for editorial reference. Add it to the editor as an overlay; it is not automatically tracked onto a moving screen.</p></details>}
      <label className="block text-sm">Camera direction<input className="decision-input mt-2" value={shot.camera} onChange={event => update(index, { camera: event.target.value })} /></label>
      <label className="block text-sm">Intended shot duration (seconds)<input aria-label="Shot duration" type="number" min={0.5} max={180} step={0.5} className="decision-input mt-2" value={shot.expectedSeconds} onChange={event => update(index, { expectedSeconds: event.target.value === "" ? 0 : Number(event.target.value) })} /></label>
      {shot.recommendedSeconds !== undefined && <p className="film-help">AI recommendation: {shot.recommendedSeconds}s. {shot.durationRationale || "Review the pacing and dialogue."}</p>}
      {shot.expectedSeconds > 0 && clipLengthProblem(shot.expectedSeconds, capability) && <p role="status" className="film-help">{shotProviderDuration(shot.expectedSeconds, capability)?.requiresTrimReview ? `A ${shotProviderDuration(shot.expectedSeconds, capability)!.providerSeconds}s provider request may be confirmed for this shorter shot; inspect and trim the result manually.` : `This intended duration is not currently supported for video generation: ${clipLengthProblem(shot.expectedSeconds, capability)} Review provider limits or split at a meaningful boundary.`} No automatic trimming or generation will occur.</p>}
      {scene.dialogues.filter(line => line.id && !/^(narrator|voiceover|voice over|narration)$/i.test(line.character.trim())).map(line => <label key={line.id} className="block text-sm"><input type="checkbox" checked={shot.dialogueIds.includes(line.id!)} onChange={event => setShots(current => current.map((item, i) => ({ ...item, dialogueIds: i === index && event.target.checked ? [...item.dialogueIds.filter(id => id !== line.id), line.id!] : item.dialogueIds.filter(id => id !== line.id) })))} /> {line.character}: {line.text}</label>)}
      <fieldset className="shot-cast"><legend>Characters in this shot</legend>{state.characters.filter(character => scene.characterIds.includes(character.id)).map(character => <label key={character.id}><input type="checkbox" checked={shot.characterIds.includes(character.id)} onChange={event => update(index, { characterIds: event.target.checked ? [...shot.characterIds, character.id] : shot.characterIds.filter(id => id !== character.id), wardrobe: event.target.checked ? shot.wardrobe : Object.fromEntries(Object.entries(shot.wardrobe).filter(([id]) => id !== character.id)), wardrobeResetIds: event.target.checked ? shot.wardrobeResetIds : shot.wardrobeResetIds?.filter(id => id !== character.id) })} /> {character.name}</label>)}</fieldset>
      {visibleCastWarnings(shot, state.characters).map(warning => <p key={warning} role="status" className="film-help">{warning}</p>)}
      <details className="shot-advanced"><summary>Advanced Shot Settings</summary>
      {shot.characterIds.map(id => <label key={id} className="block text-sm">{state.characters.find(character => character.id === id)?.name ?? id} wardrobe<input className="decision-input mt-2" value={shot.wardrobe[id] ?? ""} onChange={event => update(index, { wardrobe: { ...shot.wardrobe, [id]: event.target.value } })} /></label>)}
      {shot.characterIds.map(id => <label key={`reset-${id}`} className="block text-sm"><input type="checkbox" checked={shot.wardrobeResetIds?.includes(id) ?? false} onChange={event => update(index, { wardrobeResetIds: event.target.checked ? [...(shot.wardrobeResetIds ?? []).filter(item => item !== id), id] : (shot.wardrobeResetIds ?? []).filter(item => item !== id) })} /> Start a new wardrobe continuity for {state.characters.find(character => character.id === id)?.name ?? id}</label>)}
      <p className="film-help">Expected clothing: {Object.entries(resolveShotWardrobe(state, scene, shot)).map(([id, value]) => `${state.characters.find(character => character.id === id)?.name ?? id}: ${value}`).join("; ") || "Not specified"}.</p>
      {(() => { const selected = selectShotReferences(shot.characterIds.flatMap(id => state.characters.find(character => character.id === id) ?? []), 4, shot.referenceIds); return <div className="film-help"><p>FLUX reference preview (up to four): {selected.mapping.map(item => state.characters.find(character => character.id === item.characterId)?.name ?? item.characterId).join(", ") || "None"}. Actual inputs depend on the configured provider.</p></div>; })()}</details>
      {selectShotReferences(shot.characterIds.flatMap(id => state.characters.find(character => character.id === id) ?? []), 4, shot.referenceIds).limitations.map(item => <p key={item} className="film-help">{item}</p>)}
    </section>)}
    <button type="button" className="guest-pill" disabled={shots.length >= 8} onClick={() => { const id = crypto.randomUUID(); setShots(current => [...current, { id, sceneId: scene.id, visualAction: scene.visualAction ?? scene.description, dialogueIds: [], characterIds: [...scene.characterIds], expectedSeconds: options[0], camera: "", wardrobe: { ...scene.direction?.wardrobe }, referenceIds: [], promptRecipe: "film-bible-8", castReview: true }]); setSelectedShotId(id); onShotChange?.(id); }}>Add planned shot</button>
    <p className="film-help">Move dialogue to another shot before removing its current shot.</p>
    {problem && <p role="status" className="film-help">{problem}</p>}
    {message && <p role="status" className="film-help">{message}</p>}
    <button type="button" className="decision-next" disabled={Boolean(problem) || busy} onClick={async () => { setBusy(true); setMessage(""); try { const ok = await save({ action: "plannedShots", sceneId: scene.id, shots, expectedRevision: baseRevision.current }); if (ok) { baseRevision.current += 1; lastSaved.current = JSON.stringify(shots); } setMessage(ok ? "Shot plan saved." : "Could not save the shot plan. Reload if the project changed."); } finally { setBusy(false); } }}>Save shot plan</button>
  </div>;
}
