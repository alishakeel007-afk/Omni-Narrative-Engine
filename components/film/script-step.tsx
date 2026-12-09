"use client";

import { DialogueSpeakers } from "./dialogue-speakers";
import { dialogueSpeakerIds, dialogueSpeakerLabel } from "@/types/studio";
import { ErrorNotice } from "@/components/ui/error-notice";
import { useConfirmAction } from "@/components/ui/confirmation";
import { Select } from "@/components/ui/select";
import { SpeechGuidance } from "./speech-guidance";
import { wordCount } from "@/lib/film/dialogue";

import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Plus, Scissors, MessageSquare, Trash2, BookOpen, ClipboardCheck, Users, Clapperboard, SlidersHorizontal, MoveHorizontal, Focus, MoveRight, CircleDot } from "lucide-react";
import { previewPreparationRepair } from "@/lib/film/preparation-repair";
import { VisualBibleEditor } from "./visual-bible-editor";
import { CharacterPanel } from "./character-panel";
import { ReferenceImage } from "./reference-image";
import { PlannedShotsEditor } from "./planned-shots-editor";
import { StoryQualityReview } from "./story-quality-review";
import { ProductionPlanReview } from "./production-plan-review";
import type { DecisionPage } from "./decision-flow";
import { FieldAssist, AssistedInput } from "./field-assist";
import { sceneDecisionPages } from "./creative-decisions";
import { dialogueFit, estimateSpokenSeconds, sceneSpeechFit, speechBudgetSeconds } from "@/lib/film/dialogue";
import type { ClipCapability } from "@/lib/film/duration";
import { MAX_BEATS } from "@/lib/film/shots";
import type { FilmBeat, StudioScene, StudioState } from "@/types/studio";
import { FrameDiagram, LightingDiagram } from "./stage-illustrations";

type Props = {
  projectId: string;
  state: StudioState;
  onState: (state: StudioState) => void;
  capability?: ClipCapability;
  onScenePatch: (sceneId: string, patch: Record<string, unknown>) => Promise<boolean>;
  onDialogue: (sceneId: string, operation: Record<string, unknown>) => Promise<boolean>;
  onBeats: (sceneId: string, beats: FilmBeat[] | null) => Promise<boolean>;
  onCharacter: (
    characterId: string,
    patch: { name: string; appearance: string; locked: boolean },
  ) => Promise<boolean>;
  onReference: (
    characterId: string,
    referenceId: string,
    operation: "primary" | "remove",
  ) => Promise<boolean>;
  onUpload: (form: FormData) => Promise<string | null>;
  onAction: (body: Record<string, unknown>) => Promise<boolean>;
  onContinue: () => void;
  onEditSetup: () => void;
  /** "Let Omni do it": fills empty scene details, then opens Generate. */
  onAutoDirect: () => Promise<boolean>;
  /** "I'll direct": the writer walks the scene pages themselves. */
  onDirect: () => Promise<boolean>;
  directing: boolean;
  saveState?: "idle" | "saving" | "saved" | "failed";
  initialSection?: "overview" | "characters" | "scenes";
  initialSceneId?: string;
  initialShotId?: string;
  onShotNavigation?: (sceneId: string, shotId?: string) => void;
};

/** The clip length a scene will actually be generated at. */
function sceneSeconds(scene: StudioScene, state: StudioState, capability?: ClipCapability) {
  return scene.requestedSeconds ?? state.clipSeconds ?? capability?.options[0] ?? 5;
}

export function ScriptStep({
  projectId,
  state,
  onState,
  capability,
  onScenePatch,
  onDialogue,
  onBeats,
  onCharacter,
  onReference,
  onUpload,
  onAction,
  onContinue,
  onEditSetup,
  onAutoDirect,
  onDirect,
  directing,
  saveState = "idle",
  initialSection = "overview",
  initialSceneId,
  initialShotId,
  onShotNavigation,
}: Props) {
  const confirmAction = useConfirmAction();
  const mode = state.directionMode;
  const [directionView, setDirectionView] = useState<"assisted" | "manual">("manual");
  const [editingOverview, setEditingOverview] = useState(false);
  const [overviewCharacterId, setOverviewCharacterId] = useState<string>();
  const [directionCategory, setDirectionCategory] = useState<"camera" | "environment" | "performance" | "sound">("camera");
  const [planning, setPlanning] = useState(false);
  const planningGuard = useRef(false);
  const [planningMessage, setPlanningMessage] = useState("");
  const [section, setSection] = useState<"overview" | "quality" | "characters" | "scenes" | "directing">(initialSection);
  const [selectedSceneId, setSelectedSceneId] = useState(initialSceneId ?? state.scenes[0]?.id ?? "");
  const [title, setTitle] = useState(state.title);
  const [premise, setPremise] = useState(state.premise);
  const [savingOverview, setSavingOverview] = useState(false);
  const [overviewMessage, setOverviewMessage] = useState("");
  const navigateSection = async (next: typeof section) => {
    if (next === section) return true;
    if (!window.dispatchEvent(new Event("studio:unsaved-check", { cancelable: true })) && !await confirmAction("You have unsaved changes. Continue without saving them?", { title: "Unsaved changes", confirmLabel: "Continue without saving" })) return false;
    setSection(next);
    return true;
  };
  useEffect(() => setTitle(state.title), [state.title]);
  useEffect(() => setPremise(state.premise), [state.premise]);
  useEffect(() => {
    if (title === state.title && premise === state.premise) return;
    const warn = (event: Event) => event.preventDefault();
    const beforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("studio:unsaved-check", warn);
    window.addEventListener("beforeunload", beforeUnload);
    return () => { window.removeEventListener("studio:unsaved-check", warn); window.removeEventListener("beforeunload", beforeUnload); };
  }, [title, premise, state.title, state.premise]);
  useEffect(() => {
    if (!state.scenes.some(scene => scene.id === selectedSceneId)) {
      setSelectedSceneId(state.scenes[0]?.id ?? "");
    }
  }, [selectedSceneId, state.scenes]);

  const saveOverview = async () => {
    setSavingOverview(true);
    setOverviewMessage("");
    try {
      const saved = await onAction({
        action: "workflow",
        expectedRevision: state.revision,
        patch: { title: title.trim() || "Untitled story", premise },
      });
      setOverviewMessage(saved ? "Story overview saved." : "Story overview was not saved. Reload before retrying.");
    } finally {
      setSavingOverview(false);
    }
  };
  const characterHandlers = { onCharacter, onReference, onUpload, onAction };
  const directingScenes = state.scenes.map((scene, index) => ({
    scene,
    index,
    pages: sceneDecisionPages({
      projectId,
      scene,
      state,
      onSave: patch => onScenePatch(scene.id, patch),
    }),
  }));
  const selectedSceneIndex = state.scenes.findIndex(scene => scene.id === selectedSceneId);
  const selectedScene = selectedSceneIndex < 0 ? undefined : state.scenes[selectedSceneIndex];
  const selectedCameraChoices = new Set((selectedScene?.direction?.camera ?? "").split(",").map(value => value.trim().toLowerCase()).filter(Boolean));
  const plannedFilmSeconds = state.scenes.reduce(
    (total, scene) => total + (scene.plannedShots ?? []).reduce((sceneTotal, shot) => sceneTotal + shot.expectedSeconds, 0),
    0,
  );
  const plannedScenes = state.scenes.filter(scene => scene.plannedShots?.length).length;
  const missingScenes = state.scenes.length - plannedScenes;
  const savedShots = state.scenes.reduce((sum, scene) => sum + (scene.plannedShots?.length ?? 0), 0);
  const planMissing = async (sceneId?: string) => {
    if (planningGuard.current) return;
    planningGuard.current = true;
    setPlanning(true); setPlanningMessage("");
    try {
      const ok = await onAction({ action: "planMissingShots", sceneId, expectedRevision: state.revision });
      setPlanningMessage(ok ? "Shot planning finished. Review the per-scene results in Workspace updates." : "Shot planning stopped. Read the error above and correct the listed scene details before retrying.");
    } finally { planningGuard.current = false; setPlanning(false); }
  };

  return <div className="script-refined space-y-5">
    {state.scenes.length > 0 && <ProductionPlanReview projectId={projectId} state={state} onState={onState} />}
    <nav aria-label="Script workspace sections" className="script-section-nav">
      {([
        ["overview", "Story Overview", BookOpen],
        ["quality", "Story Review (optional)", ClipboardCheck],
        ["characters", `Characters (${state.characters.length})`, Users],
        ["scenes", `Scenes & Shots (${state.scenes.length})`, Clapperboard],
        ["directing", "Advanced Directing (optional)", SlidersHorizontal],
      ] as const).map(([id, label, Icon]) => <button key={id} type="button" className={`script-tab ${section === id ? "active" : ""}`} aria-pressed={section === id} onClick={() => navigateSection(id)}><Icon size={17} aria-hidden />{label}</button>)}
    </nav>

    <section className="story-overview" hidden={section !== "overview"}>
      <div className="story-overview-grid"><div className="story-overview-hero">
        <div className="story-overview-eyebrow"><Clapperboard size={17} /> Your film in development</div>
        <h3>{state.title || "Untitled story"}</h3>
        <p>{state.premise || "Your story synopsis will appear here."}</p>
        <div className="story-overview-meta">{state.creativeBrief?.genre && <span>{state.creativeBrief.genre}</span>}<span>{state.scenes.length} {state.scenes.length === 1 ? "scene" : "scenes"}</span><span>{state.characters.length} {state.characters.length === 1 ? "character" : "characters"}</span>{plannedFilmSeconds > 0 ? <span>{plannedFilmSeconds.toFixed(1)}s {missingScenes ? "partial estimate" : "planned"}</span> : null}</div>
        <button type="button" className="story-hero-button" onClick={() => setEditingOverview(value => !value)}>{editingOverview ? "Close editor" : "Edit Story"}</button>
      </div><aside className="studio-guidance" aria-label="Story preparation"><h3>Before production</h3><ul><li>{state.scenes.length} saved scenes</li><li>{state.characters.filter(character => character.referenceId).length} of {state.characters.length} characters have a reference</li><li>{plannedScenes} of {state.scenes.length} scenes have shot plans</li></ul><p>Review identities and shot assignments. Story review and advanced directing are optional.</p><button type="button" className="film-text-button" onClick={() => navigateSection("quality")}>Review Story (optional)</button></aside></div>
      <div hidden={!editingOverview} className="story-overview-edit">
        <label className="block text-sm">Story title<input className="decision-input mt-2" maxLength={160} value={title} onChange={event => setTitle(event.target.value)} /></label>
        <label className="block text-sm">Story synopsis<textarea className="decision-input mt-2" maxLength={5000} rows={4} value={premise} onChange={event => setPremise(event.target.value)} /></label>
        {overviewMessage ? <p role="status" className="film-help">{overviewMessage}</p> : null}
        <button type="button" className="decision-next" disabled={savingOverview || (title === state.title && premise === state.premise)} onClick={() => void saveOverview()}>{savingOverview ? "Saving story..." : "Save story"}</button>
      </div>
      {state.characters.some(character => !character.referenceId) ? <p className="film-help">Next: {state.characters.filter(character => !character.referenceId).length} characters need references for identity conditioning. <button type="button" className="film-text-button" onClick={() => setSection("characters")}>Prepare references</button></p> : missingScenes ? <p className="film-help">Next: plan the remaining scenes. <button type="button" className="film-text-button" onClick={() => setSection("scenes")}>Open scenes and shots</button></p> : state.scenes.length > 0 ? <p className="film-help">Story and references are ready to review. <button type="button" className="film-text-button" onClick={onContinue}>Continue to production</button></p> : null}
      {state.roughIdea && state.roughIdea !== state.premise && <details className="story-original"><summary>Original story idea</summary><p className="film-help">{state.roughIdea}</p></details>}
      {(() => { const repair = previewPreparationRepair(state); return repair.synopsis || repair.shots.length ? <details className="story-original"><summary>Review preparation fixes</summary><p className="film-help">These suggestions use existing scene descriptions and explicit framing words. Shots with media or active jobs are skipped on save.</p>{repair.synopsis && <p className="film-help">Suggested synopsis: {repair.synopsis}</p>}{repair.shots.map(item => <p className="film-help" key={`${item.sceneId}:${item.shotId}`}>{state.scenes.find(scene => scene.id === item.sceneId)?.title ?? "Scene"}, shot {(state.scenes.find(scene => scene.id === item.sceneId)?.plannedShots?.findIndex(shot => shot.id === item.shotId) ?? -1) + 1}: set framing to {item.framing}.</p>)}<button type="button" className="guest-pill" onClick={() => void onAction({action:"repairPreparation",expectedRevision:state.revision})}>Apply these preparation fixes</button></details> : null; })()}
      <div className="story-outline-heading"><h4>Your cast ({state.characters.length})</h4><button type="button" className="film-text-button" onClick={() => navigateSection("characters")}>Manage characters / Add character</button></div>
      <div className="story-cast-strip">{state.characters.map(character => <button type="button" className="story-cast-card" key={character.id} onClick={async () => { if (await navigateSection("characters")) setOverviewCharacterId(character.id); }}><span className="story-cast-portrait">{character.referenceId ? <ReferenceImage projectId={projectId} referenceId={character.referenceId} alt={`Saved reference for ${character.name}`} /> : <Users size={28} aria-hidden />}</span><span><strong>{character.name}</strong><small>{character.locked ? "Identity locked" : "Identity unlocked"}</small><small>{character.referenceId ? "Reference selected" : "Needs reference"}</small><span className="film-text-button">Edit character</span></span></button>)}</div>
      <div className="story-outline-heading"><div><h4>Scene outline</h4><p>{plannedFilmSeconds > 0 ? `${plannedFilmSeconds.toFixed(1)}s ${missingScenes ? "partial estimate" : "estimated"} from planned shots` : "Film length will appear after your shots are planned."}</p></div></div>
      {state.scenes.length ? <ol className="story-scene-cards">{state.scenes.map((scene, index) => <li key={scene.id}>
        <div className="story-scene-art"><Clapperboard size={21} /><span>{String(index + 1).padStart(2, "0")}</span></div>
        <div className="story-scene-copy"><strong>{scene.title || `Scene ${index + 1}`}</strong><p>{scene.visualAction || scene.description || "No scene action written yet."}</p><small>{scene.plannedShots?.length ?? 0} shots{scene.plannedShots?.length ? ` - ${scene.plannedShots.reduce((sum, shot) => sum + shot.expectedSeconds, 0).toFixed(1)}s` : ""}{scene.characterIds.length ? ` - ${state.characters.filter(character => scene.characterIds.includes(character.id)).map(character => character.name).join(", ")}` : ""}</small><details className="story-shot-outline"><summary>Planned shots ({scene.plannedShots?.length ?? 0})</summary><ol>{scene.plannedShots?.map((shot, shotIndex) => <li key={shot.id}><strong>Shot {shotIndex + 1} · {shot.expectedSeconds}s planned</strong><p>{shot.visualAction}</p>{scene.dialogues.filter(line => shot.dialogueIds.includes(line.id ?? "")).map(line => <p key={line.id}>{line.character}: {line.text}</p>)}</li>)}</ol>{!scene.plannedShots?.length && <p>No shot plan yet. Open this scene to plan its shots.</p>}</details></div>
        <button type="button" onClick={() => { setSelectedSceneId(scene.id); setSection("scenes"); }}>Open scene</button>
      </li>)}</ol> : <p className="film-help">Build the story structure in Setup before planning shots.</p>}
      {state.sourceScript?.trim() ? <details className="story-original"><summary>Original user-authored script</summary><pre className="mt-3 whitespace-pre-wrap text-sm">{state.sourceScript}</pre><button type="button" className="film-text-button mt-2" onClick={onEditSetup}>Edit source script in Setup</button></details> : null}
    </section>
    <section className="space-y-3" hidden={section !== "quality"}>
      <StoryQualityReview projectId={projectId} state={state} onState={onState} onViewScene={(id) => { setSelectedSceneId(id); setSection("scenes"); }} />
    </section>

    <section className="character-workspace" hidden={section !== "characters"}>
      <CharacterPanel projectId={projectId} state={state} onState={onState} initialCharacterId={overviewCharacterId} selectionActive={section === "characters"} {...characterHandlers} />
    </section>

    <section className="space-y-4" hidden={section !== "scenes"}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h3 className="font-semibold">Scenes and independent cinematic shots</h3><p className="film-help">Edit scenes in story order. Each scene can contain multiple planned shots with separate storyboards and video takes.</p></div>
        <div className="flex flex-wrap gap-2"><button type="button" className="guest-pill" onClick={() => void onAction({ action: "sceneList", operation: "add" })}>Add scene</button>{state.scriptUndo ? <button type="button" className="film-text-button" onClick={() => void onAction({ action: "undoScript" })}>Undo script change</button> : null}</div>
      </div>
      {!state.scenes.length ? <p className="rounded-xl border border-[var(--line)] p-4 text-sm text-[var(--muted)]">No scenes yet. Build a script in Setup or add a scene here.</p> : null}
      <p className="script-duration-note">
        {plannedScenes} of {state.scenes.length} scenes planned · {savedShots} saved shots · {missingScenes} unplanned{plannedFilmSeconds > 0 ? ` · ${plannedFilmSeconds.toFixed(1)}s ${missingScenes ? "partial estimate" : "estimated"}` : ""}
      </p>
      {missingScenes > 0 && <button type="button" className="decision-next" disabled={planning} onClick={() => void planMissing()}>{planning ? "Planning shots..." : `Plan All Missing Shots (${missingScenes})`}</button>}
      {planningMessage && <p role="status" className="film-help">{planningMessage}</p>}
      {selectedScene ? <div className="script-scene-workspace">
        <aside className="script-scene-navigator" aria-label="Scenes">
          <div className="script-scene-navigator-heading"><strong>Scenes</strong><span>{state.scenes.length}</span></div>
          <ol>{state.scenes.map((scene, index) => <li key={scene.id}>
            <button type="button" className={selectedScene.id === scene.id ? "active" : ""} aria-current={selectedScene.id === scene.id ? "step" : undefined} onClick={() => { setSelectedSceneId(scene.id); onShotNavigation?.(scene.id); }}>
              <span>{String(index + 1).padStart(2, "0")}</span><strong>{scene.title || `Scene ${index + 1}`}</strong><small>{scene.plannedShots?.length ? `${scene.plannedShots.length} ${scene.plannedShots.length === 1 ? "shot" : "shots"} · ${scene.plannedShots.reduce((sum, shot) => sum + shot.expectedSeconds, 0)}s` : "Needs shot plan"}</small>
            </button>
            <div className="script-scene-actions">
              <button type="button" className="film-text-button" aria-label={`Move scene ${index + 1} up`} disabled={!index} onClick={() => void onAction({ action: "sceneList", operation: "move", sceneId: scene.id, toIndex: index - 1 })}><ArrowUp size={15} aria-hidden /></button>
              <button type="button" className="film-text-button" aria-label={`Move scene ${index + 1} down`} disabled={index === state.scenes.length - 1} onClick={() => void onAction({ action: "sceneList", operation: "move", sceneId: scene.id, toIndex: index + 1 })}><ArrowDown size={15} aria-hidden /></button>
              <button type="button" className="film-text-button" aria-label={`Remove scene ${index + 1}`} onClick={async () => { if (await confirmAction("Remove this scene? Its takes and timeline edits are preserved.", { title: "Remove scene", confirmLabel: "Remove scene", tone: "danger" })) void onAction({ action: "sceneList", operation: "remove", sceneId: scene.id }); }}><Trash2 size={15} aria-hidden /></button>
            </div>
          </li>)}</ol>
        </aside>
        <div>{state.scenes.map((scene, index) => <div key={scene.id} hidden={scene.id !== selectedSceneId}><SceneWorkspace
          projectId={projectId}
          state={state}
          scene={scene}
          initialShotId={scene.id === initialSceneId ? initialShotId : undefined}
          onShotNavigation={onShotNavigation}
          index={index}
          capability={capability}
          onScenePatch={onScenePatch}
          onDialogue={onDialogue}
          onBeats={onBeats}
          onAction={onAction}
          onPlan={() => void planMissing(scene.id)}
          planning={planning}
        /></div>)}</div>
      </div> : null}
    </section>

    {section === "directing" ? <section className="director-workspace">
      <div><h3>Director's Workspace</h3><p className="film-help">Shape each scene, or ask Omni to fill missing details without replacing your choices.</p></div><VisualBibleEditor key={state.visualBible ? "saved" : "default"} state={state} onAction={onAction} />
      <div className="director-modes">
        <button type="button" className={directionView === "assisted" ? "active" : ""} aria-pressed={directionView === "assisted"} onClick={() => setDirectionView("assisted")}><strong>AI-Assisted Direction</strong><span>Review and fill missing scene details.</span></button>
        <button type="button" className={directionView === "manual" ? "active" : ""} aria-pressed={directionView === "manual"} onClick={() => setDirectionView("manual")}><strong>Manual Direction</strong><span>Choose your own creative details.</span></button>
      </div>
      {directionView === "assisted" ? <div className="director-assist"><p>Omni can fill missing details while keeping existing choices. This action may use provider credits.</p><button type="button" className="decision-next" disabled={directing || !state.scenes.length} onClick={async () => { if (await confirmAction(`Ask AI to fill missing direction for the film? This may incur provider charges. Existing choices are preserved.${(state.storyboards?.length || state.shotVideoTakes?.length) ? " Direction changes may make existing storyboards or videos outdated. Media remains saved; regeneration is a separate optional paid action." : ""}`, { title: "Fill missing direction", confirmLabel: "Ask AI" })) void onAutoDirect(); }}>{directing ? "Directing scenes..." : "Fill missing direction"}</button></div> : <button type="button" className="film-text-button" disabled={directing || mode === "director"} onClick={() => void onDirect()}>{mode === "director" ? "Manual direction selected" : "Use manual direction"}</button>}
      {selectedScene ? <div className="script-scene-workspace">
        <aside className="script-scene-navigator"><div className="script-scene-navigator-heading"><strong>Scenes</strong><span>{state.scenes.length}</span></div><ol>{state.scenes.map((scene, index) => <li key={scene.id}><button type="button" className={selectedScene.id === scene.id ? "active" : ""} onClick={() => { setSelectedSceneId(scene.id); onShotNavigation?.(scene.id); }}><span>{String(index + 1).padStart(2, "0")}</span><strong>{scene.title}</strong><small>{scene.plannedShots?.length ?? 0} shots</small></button></li>)}</ol></aside>
        <div className="director-fields"><h4>Scene {selectedSceneIndex + 1} - {selectedScene.title}</h4><p className="film-help">Presets are creative guidance; results depend on the generation provider.</p>{(state.storyboards?.some(item => item.sceneId === selectedScene.id) || state.shotVideoTakes?.some(item => item.sceneId === selectedScene.id)) && <p className="film-help">Changes to this scene's direction may make its existing storyboards or videos outdated. The media remains saved; regeneration is a separate optional paid action.</p>}
          <div className="director-category-tabs" role="group" aria-label="Direction categories">{(["camera", "environment", "performance", "sound"] as const).map(category => <button type="button" key={category} className={directionCategory === category ? "active" : ""} aria-pressed={directionCategory === category} onClick={() => setDirectionCategory(category)}>{category[0].toUpperCase() + category.slice(1)}</button>)}</div>
          {directionCategory === "camera" && <><div className="director-presets"><strong>Camera framing</strong><div className="director-visual-presets">{([ ["Wide shot", "wide"], ["Medium shot", "medium"], ["Close-up", "close"], ["Over-the-shoulder", "over"] ] as const).map(([value, framing]) => <button type="button" key={value} aria-pressed={selectedCameraChoices.has(value.toLowerCase())} onClick={() => void onScenePatch(selectedScene.id, { direction: { camera: value } })}><FrameDiagram framing={framing} /><span>{value}</span></button>)}</div></div><div className="director-presets"><strong>Camera movement</strong><div>{([["Static", CircleDot], ["Pan", MoveHorizontal], ["Dolly", Focus], ["Tracking", MoveRight]] as const).map(([value, Icon]) => <button type="button" key={value} aria-pressed={selectedCameraChoices.has(value.toLowerCase())} onClick={() => void onScenePatch(selectedScene.id, { direction: { camera: [selectedScene.direction?.camera, value].filter(Boolean).join(", ") } })}><Icon size={17} aria-hidden /> {value}</button>)}</div></div></>}
          {directionCategory === "environment" && <div className="director-presets"><strong>Lighting</strong><div className="director-visual-presets">{["Natural", "Soft cinematic", "Low-key", "Dramatic"].map(value => <button type="button" key={value} aria-pressed={(selectedScene.direction?.lighting ?? "").trim().toLowerCase() === value.toLowerCase()} onClick={() => void onScenePatch(selectedScene.id, { direction: { lighting: value } })}><LightingDiagram kind={value}/><span>{value}</span></button>)}</div></div>}
          {directionCategory === "sound" && <p className="film-help">Sound and music are creative prompt guidance; separate audio tracks are not guaranteed.</p>}
          {directingScenes.find(item => item.scene.id === selectedScene.id)?.pages.filter(page => {
            const field = page.id.slice(selectedScene.id.length + 1).split(":")[0];
            return ({ camera: ["camera"], environment: ["location", "timeOfDay", "lighting", "props", "background"], performance: ["delivery", "wardrobe", "expression"], sound: ["music", "ambience", "soundEffects"] } as const)[directionCategory].includes(field as never);
          }).map(page => <div key={page.id} className="director-category-field"><h5>{page.title.replace(/^Scene \d+ . /, "")}</h5><p className="film-help">{page.description}</p>{page.content}</div>)}
        </div>
      </div> : <p className="film-help">Add a scene to start directing.</p>}
    </section> : null}

    <div className="script-action-bar">
      <div><strong>{section === "overview" ? "Your story is ready to review." : section === "quality" ? "Quality review is optional." : section === "characters" ? "Shape your cast and references." : section === "scenes" && missingScenes ? `${missingScenes} ${missingScenes === 1 ? "scene needs" : "scenes need"} shot plans.` : section === "scenes" ? "Your shot plans are ready to review." : "Review your direction before production."}</strong>{(savingOverview || planning || saveState === "saving" || saveState === "failed" || (section === "overview" && (title !== state.title || premise !== state.premise))) && <p role="status">{savingOverview || planning || saveState === "saving" ? "Saving..." : saveState === "failed" ? "Save failed. Check the error and retry." : "Unsaved story changes"}</p>}</div>
      <div className="flex flex-wrap gap-2">{section === "overview" && <button type="button" className="guest-pill" onClick={() => navigateSection("quality")}>Review Story (optional)</button>}{section === "scenes" && missingScenes > 0 && <button type="button" className="film-text-button" onClick={onContinue}>Open Production</button>}<button type="button" className="decision-next" disabled={((section === "scenes" || section === "directing") && !state.scenes.length) || planning} onClick={() => { if (section === "overview" || section === "quality") navigateSection("characters"); else if (section === "characters") navigateSection("scenes"); else if (section === "scenes" && missingScenes) void planMissing(); else onContinue(); }}>{section === "overview" || section === "quality" ? "Review Characters" : section === "characters" ? "Plan Shots" : section === "scenes" && missingScenes ? "Complete Missing Shot Plans" : "Open Production"}</button></div>
    </div>
  </div>;
}

function SceneWorkspace({
  projectId,
  state,
  scene,
  index,
  capability,
  onScenePatch,
  onDialogue,
  onBeats,
  onAction,
  onPlan,
  planning,
  initialShotId,
  onShotNavigation,
}: {
  projectId: string;
  state: StudioState;
  scene: StudioScene;
  index: number;
  capability?: ClipCapability;
  onScenePatch: Props["onScenePatch"];
  onDialogue: Props["onDialogue"];
  onBeats: Props["onBeats"];
  onAction: Props["onAction"];
  onPlan: () => void;
  planning: boolean;
  initialShotId?: string;
  onShotNavigation?: (sceneId: string, shotId?: string) => void;
}) {
  return <section className="script-selected-scene">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><span className="text-xs font-medium uppercase tracking-wide text-[var(--muted)]">Scene {index + 1}</span><h4 className="font-semibold">{scene.title}</h4></div>
    </div>
    {!scene.plannedShots?.length && <button type="button" className="guest-pill" disabled={planning} onClick={onPlan}>Plan Shots for This Scene</button>}
    <SceneCard key={`${scene.id}:action`} projectId={projectId} state={state} capability={capability} scene={scene} index={index} part="action" onScenePatch={onScenePatch} onDialogue={onDialogue} onBeats={onBeats} />
    <details className="rounded-lg border border-[var(--line)] p-3"><summary className="cursor-pointer font-medium">{scene.plannedShots?.length ? "Scene cast" : "Cast and scene duration"}</summary><div className="mt-3"><SceneCard key={`${scene.id}:cast`} projectId={projectId} state={state} capability={capability} scene={scene} index={index} part="cast" onScenePatch={onScenePatch} onDialogue={onDialogue} onBeats={onBeats} /></div></details>
    <details className="rounded-lg border border-[var(--line)] p-3"><summary className="cursor-pointer font-medium">Dialogue ({scene.dialogues.length} lines)</summary><div className="mt-3"><SceneCard key={`${scene.id}:dialogue`} projectId={projectId} state={state} capability={capability} scene={scene} index={index} part="dialogue" onScenePatch={onScenePatch} onDialogue={onDialogue} onBeats={onBeats} /></div></details>
    <details className="rounded-lg border border-[var(--line)] p-3" open><summary className="cursor-pointer font-medium">Edit shot plan ({scene.plannedShots?.length ?? 0} saved)</summary><div className="mt-3"><PlannedShotsEditor key={scene.id} projectId={projectId} scene={scene} state={state} capability={capability} save={onAction} initialShotId={initialShotId} onShotChange={id => onShotNavigation?.(scene.id, id)} /></div></details>
    {(scene.takes.some(take => take.kind === "video") || (!scene.plannedShots?.length && Boolean(scene.beats?.length))) ? <details className="rounded-lg border border-[var(--line)] p-3"><summary className="cursor-pointer font-medium">Legacy cuts inside one scene video ({scene.beats?.length ?? 0})</summary><p className="film-help mt-2">These are cuts within a single legacy scene video, not independently generated shots.</p><div className="mt-3"><SceneCard key={`${scene.id}:beats`} projectId={projectId} state={state} capability={capability} scene={scene} index={index} part="shots" onScenePatch={onScenePatch} onDialogue={onDialogue} onBeats={onBeats} /></div></details> : null}
  </section>;
}

function SceneCard({
  projectId,
  state,
  capability,
  scene,
  index,
  part,
  onScenePatch,
  onDialogue,
  onBeats,
}: {
  projectId: string;
  state: StudioState;
  capability?: ClipCapability;
  scene: StudioScene;
  index: number;
  part: "action" | "cast" | "dialogue" | "shots";
  onScenePatch: Props["onScenePatch"];
  onDialogue: Props["onDialogue"];
  onBeats: Props["onBeats"];
}) {
  const language = state.language ?? "en";
  const rtl = language === "ur";
  const [title, setTitle] = useState(scene.title);
  useEffect(() => setTitle(scene.title), [scene.title]);
  const [visualAction, setVisualAction] = useState(scene.visualAction ?? scene.description ?? "");
  const [narration, setNarration] = useState(scene.narration ?? "");
  useEffect(() => setNarration(scene.narration ?? ""), [scene.narration]);
  useEffect(() => { setVisualAction(scene.visualAction ?? scene.description ?? ""); }, [scene.visualAction, scene.description]);
  const [adding, setAdding] = useState(false);
  const [dialogueDrafts, setDialogueDrafts] = useState<Record<string, string>>({});
  useEffect(() => {
    setDialogueDrafts(current => {
      const next = { ...current };
      let changed = false;
      scene.dialogues.forEach((line, at) => {
        const key = line.id ?? String(at);
        if (next[key] === line.text) { delete next[key]; changed = true; }
      });
      return changed ? next : current;
    });
  }, [scene.dialogues]);
  const draftScene = { ...scene, ...(scene.narration !== undefined ? { narration } : {}), dialogues: scene.dialogues.map((line, at) => {
    const draft = dialogueDrafts[line.id ?? String(at)];
    return draft !== undefined ? { ...line, text: draft } : line;
  }) };

  const seconds = sceneSeconds(scene, state, capability);
  const fit = sceneSpeechFit(draftScene, language, seconds);
  const speechHelpId = `scene-speech-${scene.id}`;
  const beats = scene.beats ?? [];
  const plannedShots = scene.plannedShots ?? [];
  const shotSpeechOverBudget = plannedShots.some(shot => draftScene.dialogues.filter(line => line.id && shot.dialogueIds.includes(line.id)).reduce((sum, line) => sum + estimateSpokenSeconds(line.text), 0) > speechBudgetSeconds(shot.expectedSeconds));

  const cast = state.characters.filter((character) => scene.characterIds.includes(character.id));
  const speakers = cast.length ? cast : state.characters;

  return (
    <div className="rounded-2xl border border-[var(--line)] p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <span className="text-xs font-medium uppercase tracking-wide text-[var(--muted)]">
          Scene {index + 1}{scene.plannedShots?.length ? ` - ${scene.plannedShots.length} ${scene.plannedShots.length === 1 ? "shot" : "shots"} - ${scene.plannedShots.reduce((sum, shot) => sum + shot.expectedSeconds, 0).toFixed(1)}s planned` : scene.takes.some(take => take.kind === "video") ? ` - historical scene video ${seconds.toFixed(1)}s` : " - shot planning needed"}
        </span>
        {scene.outdated ? (
          <span className="text-xs font-medium text-[var(--ink)]">Needs review</span>
        ) : null}
      </div>

      {part === "action" ? <>
      <input
        value={title}
        onChange={event => setTitle(event.target.value)}
        onBlur={() => { if (title !== scene.title) void onScenePatch(scene.id, { title }); }}
        dir={rtl ? "rtl" : "ltr"}
        aria-label="Scene title"
        className="mt-1 w-full border-none bg-transparent text-lg font-semibold text-[var(--ink)] outline-none"
      />

      <label className="mt-4 block">
        <span className="text-xs font-medium text-[var(--ink)]">Visual action</span>
        <span className="ml-2 text-xs text-[var(--muted)]">
          Guides the picture — never spoken aloud
        </span>
        <textarea
          aria-label="Visual action"
          value={visualAction}
          onChange={(event) => {
            setVisualAction(event.target.value);
          }}
          onBlur={() => { if (visualAction !== (scene.visualAction ?? scene.description)) void onScenePatch(scene.id, { visualAction }); }}
          rows={3}
          dir={rtl ? "rtl" : "ltr"}
          className="mt-1.5 w-full rounded-xl border border-[var(--line)] px-3 py-2.5 text-sm leading-6 text-[var(--ink)] outline-none focus:border-[var(--ink)]"
        />
      </label>
      <p className="film-help">This action must unfold within {seconds}s. Keep it focused on a clear moment; split changes of location or a longer sequence into separate scenes. Descriptions are not spoken and do not use the dialogue word budget.</p>
      <FieldAssist projectId={projectId} state={state} sceneId={scene.id} field="sceneTitle" label="name this scene" value={title} onAccept={title => onScenePatch(scene.id, { title })} />
      <FieldAssist projectId={projectId} state={state} sceneId={scene.id} field="visualAction" label="describe the action" value={visualAction} onAccept={answer => { setVisualAction(answer); return onScenePatch(scene.id, { visualAction: answer }); }} />
      </> : null}
      {part === "cast" ? <>
      <fieldset className="mt-4"><legend className="text-xs font-medium">Cast in this scene</legend>
        <p className="film-help">Select every named person who should appear. Photos are optional; review and lock any photos you upload. Remove or reassign their dialogue before removing them from the cast.</p>
        <div className="mt-2 flex flex-wrap gap-3">{state.characters.map(character => <label key={character.id} className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={scene.characterIds.includes(character.id)}
            onChange={event => void onScenePatch(scene.id, { characterIds: event.target.checked ? [...scene.characterIds, character.id] : scene.characterIds.filter(id => id !== character.id) })} />
          {character.name}
        </label>)}</div>
        {!state.characters.length ? <p className="film-help">No cast is needed for a landscape or other scene without people. Add characters above when the scene needs them.</p> : null}
      </fieldset>

      </> : null}
      {part === "dialogue" && scene.narration !== undefined ? <><label className="mt-4 block text-sm">Off-screen narration
        <textarea aria-label="Off-screen narration" className="decision-input mt-2" rows={3} maxLength={500} value={narration} onChange={event => setNarration(event.target.value)} onBlur={() => { if (narration !== scene.narration) void onScenePatch(scene.id, { narration }); }} />
        <span className="film-help">This line is spoken by the narrator. Its matching text is added when you assemble the video.</span>
      </label><SpeechGuidance scene={draftScene} language={language} seconds={seconds} options={capability?.options} /></> : null}
      {(part === "cast" || part === "dialogue") && !plannedShots.length && capability ? (
        <label className="mt-4 block">
          <span className="text-xs font-medium text-[var(--ink)]">This scene&apos;s length</span>
          <Select aria-label="This scene's length"
            value={scene.requestedSeconds ?? ""}
            onChange={(event) =>
              void onScenePatch(scene.id, {
                requestedSeconds: event.target.value ? Number(event.target.value) : null,
              })
            }
            className="mt-1.5 block rounded-lg border border-[var(--line)] px-3 py-2 text-sm text-[var(--ink)] outline-none focus:border-[var(--ink)]"
          >
            <option value="">
              Use the project default ({(state.clipSeconds ?? capability.options[0]).toFixed(1)}s)
            </option>
            {capability.choices.map((option) => (
              <option key={option.seconds} value={option.seconds} disabled={!option.available}>
                {option.seconds}s{option.available ? "" : " — coming soon"}
              </option>
            ))}
          </Select>
        </label>
      ) : null}

      {part === "dialogue" && scene.narration === undefined ? <div className="mt-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="text-xs font-medium text-[var(--ink)]">Dialogue</span>
        </div>
        {plannedShots.length ? <p id={speechHelpId} className="film-help">Dialogue timing follows its assigned shots. {shotSpeechOverBudget ? "Some assigned dialogue may exceed its shot speech budget; review its assignment and duration." : "Review each shot duration and dialogue assignment."}</p> : <SpeechGuidance id={speechHelpId} scene={draftScene} language={language} seconds={seconds} options={capability?.options} />}

        {scene.dialogues.length === 0 ? (
          <p className="mt-1.5 text-xs leading-5 text-[var(--muted)]">
            No dialogue here. That is fine — it will be generated as a silent
            shot with ambience and no speech of any kind.
          </p>
        ) : (
          <ul className="mt-2 space-y-2">
            {scene.dialogues.map((line, lineIndex) => {
              const draftText = draftScene.dialogues[lineIndex].text;
              const speakerLabel = dialogueSpeakerLabel(line, state.characters);
              return (
                <li key={line.id} className="rounded-xl border border-[var(--line)] p-3">
                  <div className="flex flex-wrap items-start gap-2">
                    <DialogueSpeakers characters={speakers} selected={dialogueSpeakerIds(line, state.characters)}
                      onChange={speakerIds => onDialogue(scene.id, { kind: "update", dialogueId: line.id, speakerIds })} />
                    <span className="flex-1" />
                    {([-1, 1] as const).map(delta => <button type="button" key={delta}
                      aria-label={delta < 0 ? "Move dialogue up" : "Move dialogue down"}
                      disabled={lineIndex + delta < 0 || lineIndex + delta >= scene.dialogues.length}
                      className="film-text-button" onClick={() => {
                        const ids = scene.dialogues.map(item => item.id as string);
                        [ids[lineIndex], ids[lineIndex + delta]] = [ids[lineIndex + delta], ids[lineIndex]];
                        void onDialogue(scene.id, { kind: "reorder", dialogueIds: ids });
                      }}>{delta < 0 ? "Up" : "Down"}</button>)}
                    <button
                      type="button"
                      aria-label="Delete line"
                      onClick={() => void onDialogue(scene.id, { kind: "remove", dialogueId: line.id })}
                      className="rounded-full border border-[var(--line)] p-1.5 text-[var(--ink)] transition hover:bg-black/[0.04]"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden />
                    </button>
                  </div>
                  <AssistedInput projectId={projectId} state={state} sceneId={scene.id} dialogueId={line.id} field="dialogue"
                    label={`rewrite ${speakerLabel}’s line`} inputLabel={`${speakerLabel}’s dialogue`} value={line.text} rows={2}
                    describedBy={speechHelpId} invalid={!plannedShots.length && fit.overBudget}
                    onDraftChange={text => setDialogueDrafts(current => ({ ...current, [line.id ?? String(lineIndex)]: text }))}
                    onSave={text => onDialogue(scene.id, { kind: "update", dialogueId: line.id, text })} />
                  <p className="mt-1.5 text-xs text-[var(--muted)]">
                    {wordCount(draftText)} words · about {estimateSpokenSeconds(draftText, language).toFixed(1)}s (estimated). All lines share the scene&apos;s speech budget.
                  </p>
                </li>
              );
            })}
          </ul>
        )}

        {adding ? (
          <AddLine
            projectId={projectId} state={state} scene={plannedShots.length ? {...draftScene, requestedSeconds: plannedShots.reduce((sum, shot) => sum + shot.expectedSeconds, 0)} : draftScene} capability={capability}
            speakers={speakers}
            onCancel={() => setAdding(false)}
            onAdd={async (speakerIds, text) => {
              const ok = await onDialogue(scene.id, { kind: "add", speakerIds, text });
              if (ok) setAdding(false);
              return ok;
            }}
          />
        ) : (
          <button
            type="button"
            onClick={() => setAdding(true)}
            disabled={!speakers.length || scene.dialogues.length >= 12}
            className="mt-3 inline-flex items-center gap-1.5 rounded-full border border-[var(--line)] px-3 py-1.5 text-xs font-medium text-[var(--ink)] transition hover:bg-black/[0.04] disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden />
            Add a line
          </button>
        )}
      </div> : null}

      {part !== "shots" ? null : (
        <ShotSequence projectId={projectId} state={state} scene={scene} onBeats={onBeats} />
      )}
    </div>
  );
}

/**
 * Legacy camera cuts inside a scene-level video.
 *
 * This does not create more videos. One generation still produces one source
 * file; the cuts live inside it, and Step 4 can split that file at them.
 */
function ShotSequence({
  projectId,
  state,
  scene,
  onBeats,
}: {
  projectId: string;
  state: StudioState;
  scene: StudioScene;
  onBeats: Props["onBeats"];
}) {
  const beats = scene.beats ?? [];
  const [error, setError] = useState("");

  const write = async (next: FilmBeat[] | null) => {
    setError("");
    const ok = await onBeats(scene.id, next);
    if (!ok) setError("Those shots were not saved.");
    return ok;
  };

  const start = () => {
    // Every line must belong to exactly one shot, so the first split puts them
    // all in shot one and the writer moves them from there.
    void write([
      {
        id: `${scene.id}-beat-1`,
        visualAction: scene.visualAction ?? scene.description ?? "",
        dialogueIds: scene.dialogues.map((line) => line.id).filter((id): id is string => Boolean(id)),
      },
      { id: `${scene.id}-beat-2`, visualAction: `Cut closer within the same scene: ${scene.visualAction ?? scene.description}`, dialogueIds: [] },
    ]);
  };

  if (!beats.length) {
    return (
      <div className="mt-5 border-t border-[var(--line)] pt-4">
        <p className="text-xs leading-5 text-[var(--muted)]">
          This legacy scene video has no internal camera cuts. Add cuts within
          the same video here, or plan independently generated shots above.
        </p>
        <button
          type="button"
          onClick={start}
          disabled={!(scene.visualAction ?? scene.description).trim()}
          className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-[var(--line)] px-3 py-1.5 text-xs font-medium text-[var(--ink)] transition hover:bg-black/[0.04]"
        >
          <Scissors className="h-3.5 w-3.5" aria-hidden />
          Add camera cuts to legacy video
        </button>
      </div>
    );
  }

  const assigned = new Set(beats.flatMap((beat) => beat.dialogueIds ?? []));

  return (
    <div className="mt-5 border-t border-[var(--line)] pt-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-xs font-medium text-[var(--ink)]">
          Legacy camera cuts inside one video
        </span>
        <button
          type="button"
          onClick={() => void write(null)}
          className="text-xs font-medium text-[var(--muted)] transition hover:text-[var(--ink)]"
        >
          Back to one continuous scene video
        </button>
      </div>

      <ol className="mt-2 space-y-2">
        {beats.map((beat, position) => (
          <li key={beat.id} className="rounded-xl border border-[var(--line)] p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium uppercase tracking-wide text-[var(--muted)]">
                Cut {position + 1}
              </span>
              <button
                type="button"
                aria-label="Remove shot"
                disabled={beats.length <= 2}
                onClick={() => {
                  // Its lines move to the previous shot so none is orphaned.
                  const target = position === 0 ? 1 : position - 1;
                  const next = beats
                    .map((item, itemIndex) =>
                      itemIndex === target
                        ? {
                            ...item,
                            dialogueIds: [
                              ...(item.dialogueIds ?? []),
                              ...(beat.dialogueIds ?? []),
                            ],
                          }
                        : item,
                    )
                    .filter((_, itemIndex) => itemIndex !== position);
                  void write(next.length > 1 ? next : null);
                }}
                className="rounded-full border border-[var(--line)] p-1.5 text-[var(--ink)] transition hover:bg-black/[0.04] disabled:opacity-40"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden />
              </button>
            </div>
            <textarea
              key={beat.visualAction}
              defaultValue={beat.visualAction}
              placeholder="What the camera sees during this cut"
              onBlur={(event) =>
                void write(
                  beats.map((item) =>
                    item.id === beat.id ? { ...item, visualAction: event.target.value } : item,
                  ),
                )
              }
              rows={2}
              className="mt-2 w-full rounded-lg border border-[var(--line)] px-3 py-2 text-sm leading-6 text-[var(--ink)] outline-none placeholder:text-[var(--muted)] focus:border-[var(--ink)]"
            />
            <FieldAssist projectId={projectId} state={state} sceneId={scene.id} field="visualAction" label={`describe camera cut ${position + 1}`} value={beat.visualAction}
              onAccept={visualAction => write(beats.map(item => item.id === beat.id ? { ...item, visualAction } : item))} />
            {scene.dialogues.length ? (
              <fieldset className="mt-2">
                <legend className="text-xs text-[var(--muted)]">Lines spoken here</legend>
                <div className="mt-1 flex flex-wrap gap-2">
                  {scene.dialogues.map((line) => {
                    const mine = (beat.dialogueIds ?? []).includes(line.id!);
                    const elsewhere = !mine && assigned.has(line.id!);
                    return (
                      <label
                        key={line.id}
                        className={`inline-flex max-w-full items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs ${
                          mine
                            ? "border-[var(--accent)] bg-[var(--accent)]"
                            : "border-[var(--line)]"
                        } ${elsewhere ? "opacity-50" : ""}`}
                      >
                        <input
                          type="checkbox"
                          checked={mine}
                          disabled={elsewhere}
                          onChange={() =>
                            void write(
                              beats.map((item) =>
                                item.id === beat.id
                                  ? {
                                      ...item,
                                      dialogueIds: mine
                                        ? (item.dialogueIds ?? []).filter((id) => id !== line.id)
                                        : [...(item.dialogueIds ?? []), line.id!],
                                    }
                                  : item,
                              ),
                            )
                          }
                          className="h-3 w-3 accent-[var(--ink)]"
                        />
                        <span className="truncate text-[var(--ink)]">
                          {line.character}: {line.text.slice(0, 40) || "(empty)"}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            ) : null}
          </li>
        ))}
      </ol>

      {error ? (
        <p role="alert" className="mt-2 text-xs font-medium text-[var(--ink)]">
          {error}
        </p>
      ) : null}

      <button
        type="button"
        disabled={beats.length >= MAX_BEATS}
        onClick={() =>
          void write([
            ...beats,
            { id: `${scene.id}-beat-${beats.length + 1}-${Date.now()}`, visualAction: `Continue from a different angle: ${scene.visualAction ?? scene.description}`, dialogueIds: [] },
          ])
        }
        className="mt-3 inline-flex items-center gap-1.5 rounded-full border border-[var(--line)] px-3 py-1.5 text-xs font-medium text-[var(--ink)] transition hover:bg-black/[0.04] disabled:opacity-50"
      >
        <Plus className="h-3.5 w-3.5" aria-hidden />
        Add a camera cut
      </button>
      <p className="mt-2 text-xs leading-5 text-[var(--muted)]">
        These cuts remain inside one scene-video generation. Each dialogue line
        belongs to one cut, and the soundtrack carries across the cuts.
      </p>
    </div>
  );
}

function AddLine({
  projectId,
  state,
  scene,
  capability,
  speakers,
  onAdd,
  onCancel,
}: {
  projectId: string;
  state: StudioState;
  scene: StudioScene;
  capability?: ClipCapability;
  speakers: StudioState["characters"];
  onAdd: (speakerIds: string[], text: string) => Promise<boolean>;
  onCancel: () => void;
}) {
  const [speakerIds, setSpeakerIds] = useState<string[]>(speakers[0] ? [speakers[0].id] : []);
  const character = dialogueSpeakerLabel({ character: "", speakerIds }, state.characters);
  const [text, setText] = useState("");
  const seconds = sceneSeconds(scene, state, capability);
  const preview = { dialogues: [...scene.dialogues, { character, text }] };
  const helpId = `new-dialogue-speech-${scene.id}`;
  return (
    <div className="mt-3 rounded-xl border border-[var(--line)] p-3">
      <DialogueSpeakers characters={speakers} selected={speakerIds} onChange={setSpeakerIds} />
      <textarea
        aria-label="New dialogue"
        aria-describedby={helpId}
        aria-invalid={sceneSpeechFit(preview, state.language ?? "en", seconds).overBudget || undefined}
        value={text}
        onChange={(event) => setText(event.target.value)}
        rows={2}
        placeholder="What do they say?"
        className="mt-2 w-full rounded-lg border border-[var(--line)] px-3 py-2 text-sm text-[var(--ink)] outline-none placeholder:text-[var(--muted)] focus:border-[var(--ink)]"
      />
      <SpeechGuidance id={helpId} scene={preview} language={state.language ?? "en"} seconds={seconds} options={capability?.options} />
      <div className="mt-2 flex gap-2">
        <button
          type="button"
          disabled={!speakerIds.length || !text.trim()}
          onClick={() => void onAdd(speakerIds, text)}
          className="rounded-full bg-[var(--accent)] px-4 py-1.5 text-xs font-semibold text-[var(--ink)] transition hover:opacity-90 disabled:opacity-50"
        >
          Add
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="rounded-full border border-[var(--line)] px-4 py-1.5 text-xs font-medium text-[var(--ink)] transition hover:bg-black/[0.04]"
        >
          Cancel
        </button>
      </div>
      <FieldAssist projectId={projectId} state={state} sceneId={scene.id} characterId={state.characters.find(item => item.name === character)?.id}
        field="dialogue" label={`write ${character}’s line`} value={text} onAccept={setText} />
    </div>
  );
}
