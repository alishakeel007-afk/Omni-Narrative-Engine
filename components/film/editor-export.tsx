"use client";

import { studioFetch as fetch } from "@/lib/auth/studio-fetch";
import { ErrorNotice } from "@/components/ui/error-notice";

import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Download, Loader2 } from "lucide-react";
import { markStaleClips, filmDuration, clipSource } from "@/lib/film/edit";
import type { StudioState } from "@/types/studio";
/** Export, and its polling. Only a Supabase-archived MP4 counts as a result. */
export function EditorExport({
  projectId,
  state,
  problem,
  onState,
  onSubtitles,
  busy = false,
}: {
  projectId: string;
  state: StudioState;
  problem: string | null;
  onState: (state: StudioState) => void;
  onSubtitles?: (mode: "with" | "without") => Promise<boolean>;
  busy?: boolean;
}) {
  const pending = state.renderJobs?.findLast(item => !["complete", "error"].includes(item.status));
  const [requestId, setRequestId] = useState<string | null>(pending?.requestId ?? null);
  const [status, setStatus] = useState(pending?.status ?? "");
  const [error, setError] = useState("");
  const job = state.renderJobs?.find(item => item.requestId === requestId);
  useEffect(() => {
    if (!requestId || !job || ["complete", "error", "needs_attention"].includes(job.status)) return;
    const timer = setInterval(() => {
      void (async () => {
        try {
          const response = await fetch(`/api/studio/${projectId}/render?requestId=${encodeURIComponent(requestId)}`, {
            cache: "no-store"
          });
          const body = await response.json();
          if (!response.ok) throw new Error(body.error || "The export status is unavailable.");
          onState(body.state);
          setStatus(body.job?.status || "");
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : "The export status is unavailable.");
        }
      })();
    }, 5000);
    return () => clearInterval(timer);
  }, [projectId, requestId, job, onState]);
  const submitting = useRef(false);
  const start = async () => {
    if (submitting.current) return;
    submitting.current = true;
    const id = requestId && !job ? requestId : crypto.randomUUID();
    setRequestId(id);
    setError("");
    setStatus("submitting");
    try {
      const response = await fetch(`/api/studio/${projectId}/render`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          requestId: id
        })
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "The export could not start.");
      setRequestId(id);
      onState(body.state);
      setStatus(body.job?.status || "queued");
    } catch (cause) {
      setStatus("");
      setError(cause instanceof Error ? cause.message : "The export could not start.");
    } finally {
      submitting.current = false;
    }
  };
  const currentStatus = job?.status || status;
  const running = currentStatus && !["complete", "error", "needs_attention"].includes(currentStatus);
  const clips = markStaleClips(state, state.clips ?? []);
  const duration = filmDuration(clips);
  const hasCaptions = clips.some(clip => clip.texts?.some(text => text.role !== "editorial"));
  const hasAudio = clips.some(clip => Boolean(clipSource(state, clip)?.take.nativeAudio || state.scenes.find(scene => scene.id === clip.sceneId)?.musicUrl));
  const changeSubtitles = async (mode: "with" | "without") => {
    setError("");
    try { if (!await onSubtitles?.(mode)) setError("The subtitle preference was not saved. Your previous captions remain. Check the workspace error and retry."); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "The subtitle preference could not be saved."); }
  };
  return <div className="editor-export-panel">
      <div className="editor-export-preview" aria-hidden="true">
      <span>MP4</span>
      <div>
        <i />
        <i />
        <i />
      </div>
    </div>
      <div className="editor-export-main">
        <p className="edit-eyebrow">{problem || job?.status === "needs_attention" ? "REVIEW REQUIRED" : running ? "EXPORT IN PROGRESS" : "READY TO EXPORT"}</p>
        <h3>{running ? "Preparing your film" : "Export your finished film"}</h3>
        <dl className="editor-export-summary">
          <div>
          <dt>Film</dt>
          <dd>{state.title || "Untitled film"}</dd>
        </div>
          <div>
          <dt>Duration</dt>
          <dd>{duration.toFixed(3)}s</dd>
        </div>
          <div>
          <dt>Subtitles</dt>
          <dd>{onSubtitles ? <select aria-label="Film subtitles" value={state.filmSubtitles ?? (hasCaptions ? "" : "without")} disabled={busy || Boolean(running)} onChange={event => void changeSubtitles(event.target.value as "with" | "without")}><option value="" disabled>Saved captions (choose preference)</option><option value="with">With subtitles</option><option value="without">Without subtitles</option></select> : hasCaptions ? "Included" : "None added"}</dd>
        </div>
        </dl>
        {state.filmSubtitles === "with" && <p>Planned dialogue across the edited film; estimated timing, not transcription. Saved manual captions take priority within their clips. Review the preview before export.</p>}
        <p>{hasAudio ? "Native audio included at saved levels." : "Audio follows the saved source and volume settings."}</p>
        {running ? <div className="editor-export-progress" role="status">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
        <span>{currentStatus === "rendering" ? "Rendering your film" : currentStatus === "queued" ? "Render queued" : "Preparing your film"}</span>
        <small>Actual progress appears only if the renderer provides it.</small>
      </div> : null}
        {job?.status === "complete" && job.url ? <div className="editor-export-success" role="status">
        <CheckCircle2 className="h-5 w-5" aria-hidden />
        <span>
          <strong>Export completed</strong>
          <small>The MP4 is ready to download.</small>
        </span>
      </div> : null}
      </div>
      <div className="editor-export-action">
        <button type="button" disabled={busy || Boolean(problem) || Boolean(running) || job?.status === "needs_attention"} onClick={() => void start()} title={problem ?? undefined} className="editor-export-button">
          {running ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Download className="h-4 w-4" aria-hidden />}
          {running ? "Exporting…" : "Export MP4"}
        </button>
      </div>
      {job?.status === "needs_attention" && <p role="alert">This export has an uncertain outcome. Resolve the existing job before submitting another render.</p>}
      <Exports state={state} projectId={projectId} />
      {problem ? <p className="mt-2 text-xs leading-5 text-[var(--muted)]">{problem}</p> : null}
      {error ? <ErrorNotice className="mt-2" message={error} /> : null}
      {job?.error ? <ErrorNotice className="mt-2" message={job.error} /> : null}
    </div>;
}
function Exports({
  state,
  projectId
}: {
  state: StudioState;
  projectId: string;
}) {
  if (!state.exports?.length) return null;
  return <div className="border-t border-[var(--line)] pt-6">
      <h3 className="text-sm font-semibold text-[var(--ink)]">Exports</h3>
      <ul className="mt-2 space-y-2">
        {[...state.exports].reverse().map(item => <li key={item.id} className="editor-export-result">
            <span>
          <strong>{item.name}</strong>
          <small>MP4 export · created {new Date(item.createdAt).toLocaleString()}</small>
        </span>
            <a href={`/api/studio/${encodeURIComponent(projectId)}/media?exportId=${encodeURIComponent(item.id)}&download=1`} download rel="noreferrer" className="editor-download-button">
              <Download className="h-4 w-4" aria-hidden />Download Film
            </a>
          </li>)}
      </ul>
    </div>;
}
