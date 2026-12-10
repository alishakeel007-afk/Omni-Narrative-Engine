"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Loader2, Trash2, Upload, X } from "lucide-react";
import { useConfirmAction } from "@/components/ui/confirmation";
import { studioFetch } from "@/lib/auth/studio-fetch";

type TrainingImage = {
  id: string;
  ordinal: number;
  kind: string;
  variant: string | null;
  imageStatus: string;
  imageError: string | null;
  angle: string | null;
  caption: string | null;
  captionStatus: string;
  captionError: string | null;
  preprocessStatus: string;
  preprocessError: string | null;
  reviewStatus: string;
  width: number;
  height: number;
  previewUrl: string;
};

type CostEstimate = {
  computeUsd: number;
  maximumSeconds: number;
  disclaimer: string;
  fingerprint: string;
};

type TrainingJob = {
  id: string;
  characterName: string;
  status: string;
  phase: string;
  progress: number;
  currentStep: number | null;
  totalSteps: number | null;
  etaSeconds: number | null;
  expectedDuration: { seconds: number; basis: "completed-runs" | "configured" } | null;
  error: string | null;
  costEstimate: CostEstimate | null;
  prep: { status: string; phase: string; progress: number; error: string | null; maxViews: number };
  images: TrainingImage[];
  /** Set by the status endpoint when the worker has no record of a queued/running job. */
  workerRecordMissing?: boolean;
};

const MIN_IMAGES = 6;
const MAX_IMAGES = 100;
const ACTIVE = ["queued", "running"];

function duration(seconds: number | null | undefined) {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return null;
  if (seconds < 90) return "about a minute";
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return `about ${minutes} minutes`;
  return `about ${(minutes / 60).toFixed(1)} hours`;
}

type UploadItem = { key: string; name: string; status: "queued" | "uploading" | "done" | "failed"; previewUrl: string; file: File; error?: string };

async function readJson<T>(response: Response): Promise<T> {
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string"
      ? (body as { error: string }).error : `The request failed (HTTP ${response.status}).`;
    throw new Error(message);
  }
  return body as T;
}

const STAGES = [
  { id: "upload", label: "Upload" },
  { id: "prepare", label: "Crops and angles" },
  { id: "review", label: "Review" },
  { id: "training", label: "Training" },
  { id: "done", label: "Done" },
] as const;

function stageIndex(job: TrainingJob) {
  if (job.status === "completed") return 4;
  if (ACTIVE.includes(job.status)) return 3;
  if (job.prep.status === "complete") return 2;
  if (job.prep.status === "running" || job.prep.status === "failed") return 1;
  return 0;
}

/** Private character training. Lives in Character Studio, independent of any story. */
export function CharacterTrainingPanel({ onLibraryChange }: { onLibraryChange?: () => void } = {}) {
  const confirmAction = useConfirmAction();
  const base = "/api/studio/character-training";
  const [jobs, setJobs] = useState<TrainingJob[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [newName, setNewName] = useState("");
  const job = jobs.find(item => item.id === selectedId) ?? null;
  const setJob = useCallback((next: TrainingJob | null) => {
    if (!next) { setJobs(current => current.filter(item => item.id !== selectedId)); setSelectedId(""); return; }
    setJobs(current => current.some(item => item.id === next.id) ? current.map(item => item.id === next.id ? next : item) : [next, ...current]);
    setSelectedId(next.id);
  }, [selectedId]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [visionConsent, setVisionConsent] = useState(false);
  const [generateViews, setGenerateViews] = useState(false);
  const [maxViews, setMaxViews] = useState(3);
  const mounted = useRef(true);
  const resuming = useRef(false);
  const [uploadQueue, setUploadQueue] = useState<UploadItem[]>([]);
  const queueRef = useRef<UploadItem[]>([]);
  queueRef.current = uploadQueue;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      queueRef.current.forEach(item => URL.revokeObjectURL(item.previewUrl));
    };
  }, []);

  const load = useCallback(async () => {
    try {
      const { jobs: loaded } = await readJson<{ jobs: TrainingJob[] }>(await studioFetch(base, { cache: "no-store" }));
      if (!mounted.current) return;
      const visible = loaded.filter(item => item.status !== "deleting");
      setJobs(visible);
      setSelectedId(current => visible.some(item => item.id === current) ? current : visible[0]?.id ?? "");
      setError("");
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : "Training status could not be loaded.");
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [base]);

  useEffect(() => { void load(); }, [load]);

  // Reopening the page resumes a persisted preparation run from where it stopped.
  const resumePrep = useCallback(async (jobId: string) => {
    if (resuming.current) return;
    resuming.current = true;
    try {
      for (let attempt = 0; attempt < 200 && mounted.current; attempt += 1) {
        const { job: next } = await readJson<{ job: TrainingJob }>(await studioFetch(`${base}/${encodeURIComponent(jobId)}/prepare`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ resume: true }),
        }));
        if (!mounted.current) return;
        setJob(next);
        if (next.prep.status !== "running") break;
        await new Promise(resolve => setTimeout(resolve, 1500));
      }
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : "Dataset preparation could not continue.");
    } finally {
      resuming.current = false;
      if (mounted.current) setBusy(current => current === "prepare" ? "" : current);
    }
  }, [base]);

  useEffect(() => {
    if (job?.status === "draft" && job.prep.status === "running") void resumePrep(job.id);
  }, [job?.id, job?.status, job?.prep.status, resumePrep]);

  // Persisted training progress: poll while the worker run is active.
  // The list endpoint does not read worker progress; the per-job endpoint does.
  const refreshActive = useCallback(async (jobId: string) => {
    try {
      const { job: next } = await readJson<{ job: TrainingJob }>(await studioFetch(`${base}/${encodeURIComponent(jobId)}`, { cache: "no-store" }));
      if (!mounted.current) return;
      setJobs(current => current.map(item => item.id === next.id ? next : item));
      setError("");
      // A finished run adds the character to the library; ask the page to reload it.
      if (next.status === "completed") onLibraryChange?.();
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : "Training progress could not be loaded.");
    }
  }, [base, onLibraryChange]);

  const activeJobId = job && ACTIVE.includes(job.status) ? job.id : "";
  useEffect(() => {
    if (!activeJobId) return;
    void refreshActive(activeJobId);
    const timer = window.setInterval(() => void refreshActive(activeJobId), 10000);
    return () => window.clearInterval(timer);
  }, [activeJobId, refreshActive]);

  async function abandonRun() {
    if (!job) return;
    if (!(await confirmAction(
      "The worker has no record of this run. It will be marked failed so you can delete this dataset and submit a new run. Nothing is deleted or resubmitted automatically.",
      { title: "Mark run as failed", confirmLabel: "Mark as failed" },
    ))) return;
    setBusy("abandon"); setError(""); setNotice("");
    try {
      const { job: next } = await readJson<{ job: TrainingJob }>(await studioFetch(`${base}/${encodeURIComponent(job.id)}/abandon`, { method: "POST" }));
      setJob(next);
      setNotice("The run was marked as failed. You can now delete this dataset and start a new run.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The run could not be marked as failed.");
    } finally { setBusy(""); }
  }

  async function createDraft() {
    setBusy("create"); setError(""); setNotice("");
    try {
      const { job: created } = await readJson<{ job: TrainingJob }>(await studioFetch(base, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId: crypto.randomUUID(), name: newName.trim() }),
      }));
      setJob(created);
      setNewName("");
      setNotice("Private training dataset created. Add photos of this character.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The training workspace could not be created.");
    } finally { setBusy(""); }
  }

  async function upload(files: FileList | null) {
    if (!job || !files?.length) return;
    if (!visionConsent) { setError("Confirm that photos may be sent to the vision provider for automatic captions first."); return; }
    if (job.images.filter(image => image.kind === "uploaded").length + files.length > MAX_IMAGES) {
      setError(`A dataset can contain at most ${MAX_IMAGES} uploaded photos.`); return;
    }
    setBusy("upload"); setError(""); setNotice("");
    const batch = Array.from(files);
    const items: UploadItem[] = batch.map((file, index) => ({
      key: `${Date.now()}-${index}`,
      name: file.name,
      status: "queued",
      previewUrl: URL.createObjectURL(file),
      file,
    }));
    setUploadQueue(items);
    const patch = (key: string, change: Partial<UploadItem>) => {
      if (mounted.current) setUploadQueue(current => current.map(item => item.key === key ? { ...item, ...change } : item));
    };
    let done = 0;
    let failed = 0;
    const failedKeys = new Set<string>();
    // Photos are sent one at a time: the server assigns each image's number and
    // writes its description, so parallel requests would race on ordering.
    for (const [index, file] of batch.entries()) {
      const item = items[index];
      patch(item.key, { status: "uploading" });
      try {
        const form = new FormData();
        form.set("image", file);
        form.set("visionConsent", "true");
        await readJson(await studioFetch(`${base}/${encodeURIComponent(job.id)}/images`, { method: "POST", body: form }));
        done += 1;
        patch(item.key, { status: "done" });
      } catch (cause) {
        failed += 1;
        failedKeys.add(item.key);
        patch(item.key, { status: "failed", error: cause instanceof Error ? cause.message : "This photo could not be uploaded." });
      }
    }
    if (mounted.current) {
      if (failed) setError(`${done} of ${batch.length} photo${batch.length === 1 ? "" : "s"} uploaded. ${failed} failed, see the tiles below.`);
      else setNotice(`${done} photo${done === 1 ? "" : "s"} uploaded and described automatically.`);
      setBusy("");
    }
    await load();
    // Successful tiles are replaced by the real dataset images; failed ones stay until dismissed.
    for (const item of items) if (!failedKeys.has(item.key)) URL.revokeObjectURL(item.previewUrl);
    if (mounted.current) setUploadQueue(current => current.filter(item => item.status === "failed"));
  }

  async function retryUpload(key: string) {
    const item = queueRef.current.find(entry => entry.key === key);
    if (!job || !item || busy) return;
    if (!visionConsent) { setError("Confirm that photos may be sent to the vision provider for automatic captions first."); return; }
    if (job.images.filter(image => image.kind === "uploaded").length >= MAX_IMAGES) { setError(`A dataset can contain at most ${MAX_IMAGES} uploaded photos.`); return; }
    setBusy("upload"); setError(""); setNotice("");
    setUploadQueue(current => current.map(entry => entry.key === key ? { ...entry, status: "uploading", error: undefined } : entry));
    try {
      const form = new FormData();
      form.set("image", item.file);
      form.set("visionConsent", "true");
      await readJson(await studioFetch(`${base}/${encodeURIComponent(job.id)}/images`, { method: "POST", body: form }));
      URL.revokeObjectURL(item.previewUrl);
      if (mounted.current) { setUploadQueue(current => current.filter(entry => entry.key !== key)); setNotice(`${item.name} uploaded and described automatically.`); }
    } catch (cause) {
      if (mounted.current) setUploadQueue(current => current.map(entry => entry.key === key ? { ...entry, status: "failed", error: cause instanceof Error ? cause.message : "This photo could not be uploaded." } : entry));
    } finally {
      if (mounted.current) setBusy("");
      await load();
    }
  }

  function dismissUpload(key: string) {
    setUploadQueue(current => {
      current.filter(item => item.key === key).forEach(item => URL.revokeObjectURL(item.previewUrl));
      return current.filter(item => item.key !== key);
    });
  }

  async function prepare() {
    if (!job) return;
    if (!visionConsent) { setError("Confirm automatic captioning first."); return; }
    if (generateViews && !(await confirmAction(
      `Up to ${maxViews} missing angle${maxViews === 1 ? "" : "s"} will be generated from your photos using image-provider credits. They stay excluded from training until you accept them. Continue?`,
      { title: "Generate missing angles", confirmLabel: "Prepare dataset" },
    ))) return;
    setBusy("prepare"); setError(""); setNotice("");
    try {
      const { job: next } = await readJson<{ job: TrainingJob }>(await studioFetch(`${base}/${encodeURIComponent(job.id)}/prepare`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ visionConsent: true, generateViews, generationConsent: generateViews, maxViews: generateViews ? maxViews : 0 }),
      }));
      setJob(next);
      if (next.prep.status === "running") void resumePrep(next.id);
      else setBusy("");
    } catch (cause) {
      setBusy("");
      setError(cause instanceof Error ? cause.message : "The dataset could not be prepared.");
    }
  }

  async function review(body: { imageId: string; reviewStatus: "accepted" | "rejected" } | { acceptAllGenerated: true }) {
    if (!job) return;
    setBusy("review"); setError("");
    try {
      const { job: next } = await readJson<{ job: TrainingJob }>(await studioFetch(`${base}/${encodeURIComponent(job.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }));
      setJob(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The review could not be saved.");
    } finally { setBusy(""); }
  }

  async function retryCaption(image: TrainingImage) {
    if (!job) return;
    setBusy(`caption:${image.id}`); setError("");
    try {
      await readJson(await studioFetch(`${base}/${encodeURIComponent(job.id)}/images/${encodeURIComponent(image.id)}/caption`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ visionConsent: true }),
      }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The caption could not be generated.");
    } finally { setBusy(""); await load(); }
  }

  async function startTraining() {
    if (!job?.costEstimate) { setError("Training cannot start without a verified cost estimate."); return; }
    const estimate = job.costEstimate;
    const expected = duration(job.expectedDuration?.seconds);
    if (!(await confirmAction(
      `Training uses up to $${estimate.computeUsd.toFixed(2)} of GPU compute (maximum ${duration(estimate.maximumSeconds)}). ${expected ? `Expected time: ${expected}.` : "Expected time is not yet known."} Captioning and generated-view charges are separate. You can close the app and return; progress is saved.`,
      { title: "Start character training", confirmLabel: "Start training" },
    ))) return;
    setBusy("start"); setError("");
    try {
      const { job: next } = await readJson<{ job: TrainingJob }>(await studioFetch(`${base}/${encodeURIComponent(job.id)}/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmed: true, estimateFingerprint: estimate.fingerprint }),
      }));
      setJob(next);
      setNotice("Training started. You can close the app; progress is saved and shown here when you return.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Training could not be started.");
      await load();
    } finally { setBusy(""); }
  }

  async function remove() {
    if (!job) return;
    if (!(await confirmAction("This permanently deletes this private training dataset, captions, crops, generated views, progress and any private adapter output. It cannot be undone.", { title: "Delete training data", confirmLabel: "Delete", tone: "danger" }))) return;
    setBusy("delete"); setError("");
    try {
      await readJson(await studioFetch(`${base}/${encodeURIComponent(job.id)}`, { method: "DELETE" }));
      setJob(null); setNotice("Training data deleted.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The training data could not be deleted.");
    } finally { setBusy(""); }
  }

  const accepted = useMemo(() => job?.images.filter(image => image.reviewStatus === "accepted" && image.imageStatus === "complete" && image.captionStatus === "ready") ?? [], [job]);
  const uploadedCount = job?.images.filter(image => image.kind === "uploaded").length ?? 0;
  const pendingGenerated = job?.images.filter(image => image.kind === "synthetic" && image.reviewStatus === "pending" && image.imageStatus === "complete" && image.captionStatus === "ready").length ?? 0;
  const draft = job?.status === "draft";
  const preparing = job?.prep.status === "running" || busy === "prepare";
  const locked = Boolean(busy) || preparing;

  if (loading) return <p className="film-help mt-3" role="status"><Loader2 className="inline h-3.5 w-3.5 animate-spin" aria-hidden /> Loading training status…</p>;

  return (
    <section className="cs-training grid gap-4" aria-labelledby="cs-training-title">
      <div>
        <h2 id="cs-training-title">Train a new character</h2>
        <p className="film-help">Upload photos. Omni describes each one, prepares zoomed face and body crops, and can generate missing angles, then trains a private character model. Your photos stay private to your account.</p>
      </div>
      {error ? <p role="alert" className="film-help text-red-700">{error}</p> : null}
      {notice ? <p role="status" aria-live="polite" className="film-help">{notice}</p> : null}

      <form className="flex flex-wrap items-end gap-3" onSubmit={event => { event.preventDefault(); if (newName.trim().length >= 2) void createDraft(); }}>
        <label className="text-xs">Character name<input className="decision-input mt-1" value={newName} minLength={2} maxLength={60} placeholder="e.g. Ali" onChange={event => setNewName(event.target.value)} disabled={locked} /></label>
        <button type="submit" className="guest-pill" disabled={locked || newName.trim().length < 2}>
          {busy === "create" ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Upload className="h-3.5 w-3.5" aria-hidden />} Start a training dataset
        </button>
      </form>
      {jobs.length > 0 ? (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Your training datasets">
          {jobs.map(item => <button key={item.id} type="button" className={`guest-pill ${item.id === selectedId ? "active" : ""}`} aria-pressed={item.id === selectedId} onClick={() => setSelectedId(item.id)}>{item.characterName} · {item.status === "draft" ? "dataset" : item.status}</button>)}
        </div>
      ) : null}
      {!job ? (
        <p className="film-help">{jobs.length ? "Choose a dataset above." : "No training datasets yet. Enter a name to begin."}</p>
      ) : (
        <>
          <h3 className="text-base">{job.characterName}</h3>
          <ol className="flex flex-wrap gap-2 text-xs" aria-label="Training stages">
            {STAGES.map((stage, index) => (
              <li key={stage.id} aria-current={index === stageIndex(job) ? "step" : undefined} className={`rounded-full border border-[var(--line)] px-3 py-1 ${index === stageIndex(job) ? "bg-[var(--accent)] text-black" : index < stageIndex(job) ? "opacity-70" : "opacity-50"}`}>{index + 1}. {stage.label}</li>
            ))}
          </ol>

          {ACTIVE.includes(job.status) || job.status === "completed" || job.status === "failed" ? (
            <div className="rounded-xl border border-[var(--line)] p-3">
              <div className="flex justify-between text-xs"><span>{job.status === "completed" ? "Training complete" : job.status === "failed" ? "Training failed" : `Training: ${job.phase}`}</span><span>{job.status === "completed" ? 100 : job.progress}%</span></div>
              <div className="mt-1 h-2 overflow-hidden rounded-full bg-black/10" role="progressbar" aria-label="Character training progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={job.status === "completed" ? 100 : job.progress}>
                <div className="h-full bg-[var(--accent)] transition-all" style={{ width: `${job.status === "completed" ? 100 : job.progress}%` }} />
              </div>
              <p className="mt-1 text-xs text-[var(--muted)]">
                {job.currentStep !== null && job.totalSteps ? `Step ${job.currentStep} of ${job.totalSteps}. ` : ""}
                {ACTIVE.includes(job.status) ? (duration(job.etaSeconds) ? `About ${duration(job.etaSeconds)?.replace("about ", "")} remaining. ` : "Time remaining appears once training steps are measured. ") : ""}
                Progress is saved: you can close the app and come back.
              </p>
              {job.error ? <p role="alert" className="mt-1 text-xs text-red-700">{job.error}</p> : null}
              {job.status === "completed" ? (
                <p role="status" className="mt-2 text-xs">
                  {job.characterName} was added to your library above. Using a trained character in a story needs its video endpoint to be deployed for it.{" "}
                  <a className="underline" href="#cs-library-title">Go to the library</a>
                </p>
              ) : null}
              {job.workerRecordMissing && ACTIVE.includes(job.status) ? (
                <div role="alert" className="mt-2 rounded-lg border border-amber-700 p-2 text-xs">
                  <p>The training worker has no record of this run, so it is not progressing. This can happen when the worker was moved or redeployed.</p>
                  <button type="button" className="guest-pill mt-2" disabled={busy !== ""} onClick={() => void abandonRun()}>
                    {busy === "abandon" ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : null} Mark as failed and free this slot
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          {draft ? (
            <>
              <fieldset className="grid gap-2 rounded-xl border border-[var(--line)] p-3 text-sm" disabled={locked}>
                <legend className="px-1 text-xs font-semibold">1. Add photos</legend>
                <label className="flex gap-2 text-xs"><input type="checkbox" checked={visionConsent} onChange={event => setVisionConsent(event.target.checked)} /><span>I agree that each photo and generated image may be sent to the configured vision provider to write its description automatically. Descriptions cover pose, clothing, setting and lighting, not identity.</span></label>
                <label className="guest-pill w-fit cursor-pointer">
                  <Upload className="h-3.5 w-3.5" aria-hidden /> Choose photos ({uploadedCount} of {MAX_IMAGES})
                  <input type="file" accept="image/jpeg,image/png,image/webp" multiple className="sr-only" disabled={!visionConsent || locked} onChange={event => { void upload(event.target.files); event.target.value = ""; }} />
                </label>
                {uploadQueue.length > 0 ? (
                  <div aria-live="polite">
                    <div className="flex justify-between text-xs">
                      <span>{uploadQueue.some(item => item.status === "queued" || item.status === "uploading") ? "Uploading and describing photos…" : "Upload finished"}</span>
                      <span>{uploadQueue.filter(item => item.status === "done").length} of {uploadQueue.length} done</span>
                    </div>
                    <ul className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-6">
                      {uploadQueue.map(item => (
                        <li key={item.key} className={`relative overflow-hidden rounded-lg border ${item.status === "failed" ? "border-red-700" : "border-[var(--line)]"}`} title={item.error ?? item.name}>
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={item.previewUrl} alt="" className={`aspect-square w-full object-cover ${item.status === "queued" ? "opacity-40" : item.status === "uploading" ? "opacity-60" : ""}`} />
                          {item.status === "uploading" ? <span className="absolute inset-x-0 bottom-0 h-1 overflow-hidden bg-black/20"><span className="block h-full w-1/2 animate-pulse bg-[var(--accent)]" /></span> : null}
                          <span className="absolute inset-0 grid place-items-center text-xs font-semibold" role="status">
                            {item.status === "uploading" ? <Loader2 className="h-5 w-5 animate-spin text-[var(--ink)]" aria-label={`Uploading ${item.name}`} />
                              : item.status === "done" ? <span className="grid h-6 w-6 place-items-center rounded-full bg-green-700 text-white"><Check className="h-4 w-4" aria-label={`${item.name} uploaded`} /></span>
                              : item.status === "failed" ? <span className="rounded bg-red-700 px-1.5 py-0.5 text-white">Failed</span>
                              : <span className="rounded bg-black/50 px-1.5 py-0.5 text-white">Waiting</span>}
                          </span>
                          {item.status === "failed" ? (
                            <div className="p-1 text-[11px] leading-4 text-red-700">
                              <p className="line-clamp-3">{item.error}</p>
                              <div className="flex gap-2">
                                <button type="button" className="film-text-button" disabled={!visionConsent || locked} onClick={() => void retryUpload(item.key)}>Retry</button>
                                <button type="button" className="film-text-button" disabled={locked} onClick={() => dismissUpload(item.key)}>Dismiss</button>
                              </div>
                            </div>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                <p className="text-xs text-[var(--muted)]">JPG, PNG or WebP, up to 20 MB each. Photos are resized to at most 2048 px on the long side and saved as high-quality JPEG. Varied angles, lighting and outfits give better results.</p>
              </fieldset>

              <fieldset className="grid gap-2 rounded-xl border border-[var(--line)] p-3 text-sm" disabled={locked || uploadedCount === 0}>
                <legend className="px-1 text-xs font-semibold">2. Prepare the dataset automatically</legend>
                <p className="text-xs text-[var(--muted)]">Detects faces and crops them at three zoom levels, numbers every image, and keeps your originals untouched. Photos without a clear face are kept as they are.</p>
                <label className="flex gap-2 text-xs"><input type="checkbox" checked={generateViews} onChange={event => setGenerateViews(event.target.checked)} /><span>Also generate missing camera angles (front, three-quarter, profile, back). This uses image-provider credits; results wait for your approval.</span></label>
                {generateViews ? <label className="text-xs">Maximum generated angles <select className="decision-input mt-1 w-24" value={maxViews} onChange={event => setMaxViews(Number(event.target.value))}>{[1, 2, 3].map(count => <option key={count} value={count}>{count}</option>)}</select></label> : null}
                <button type="button" className="guest-pill w-fit" disabled={!visionConsent || uploadedCount === 0} onClick={() => void prepare()}>
                  {preparing ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : null} {job.prep.status === "complete" ? "Prepare again" : "Prepare dataset"}
                </button>
                {job.prep.status === "running" || job.prep.status === "complete" || job.prep.status === "failed" ? (
                  <div>
                    <div className="flex justify-between text-xs"><span>{job.prep.phase === "generating-angles" ? "Generating missing angles" : job.prep.phase === "review" ? "Ready for review" : "Cropping and zooming"}</span><span>{job.prep.progress}%</span></div>
                    <div className="mt-1 h-2 overflow-hidden rounded-full bg-black/10" role="progressbar" aria-label="Dataset preparation progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={job.prep.progress}><div className="h-full bg-[var(--accent)] transition-all" style={{ width: `${job.prep.progress}%` }} /></div>
                    {job.prep.status === "running" ? <p className="mt-1 text-xs text-[var(--muted)]" role="status">Working in the background. Leaving and returning resumes from the saved progress.</p> : null}
                    {job.prep.error ? <p role="alert" className="mt-1 text-xs text-amber-800">{job.prep.error}</p> : null}
                  </div>
                ) : null}
              </fieldset>
            </>
          ) : null}

          {job.images.length === 0 ? (draft ? <p className="film-help">No photos yet. Add at least {MIN_IMAGES} for training.</p> : null) : (
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <strong className="text-xs">3. Review ({accepted.length} included, {MIN_IMAGES}–{MAX_IMAGES} needed)</strong>
                {draft && pendingGenerated > 0 ? <button type="button" className="guest-pill" disabled={locked} onClick={() => void review({ acceptAllGenerated: true })}><Check className="h-3.5 w-3.5" aria-hidden /> Accept all generated views ({pendingGenerated})</button> : null}
              </div>
              <ul className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                {job.images.map(image => (
                  <li key={image.id} className={`rounded-xl border p-2 ${image.reviewStatus === "accepted" ? "border-[var(--ink)]" : "border-[var(--line)] opacity-80"}`}>
                    {image.imageStatus === "complete" ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={image.previewUrl} alt={`${image.kind === "synthetic" ? "Generated" : image.kind === "face-crop" ? "Cropped" : "Uploaded"} ${image.angle ?? ""} training image ${image.ordinal}`} className="aspect-square w-full bg-black/5 object-contain" loading="lazy" />
                    ) : <div className="grid aspect-square w-full place-items-center bg-black/5 text-xs">{image.imageStatus === "generating" ? "Generating…" : image.imageError || "Unavailable"}</div>}
                    <p className="mt-1 text-xs font-semibold">#{image.ordinal} · {image.kind === "face-crop" ? image.variant?.replace("-", " ") ?? "crop" : image.kind}{image.angle ? ` · ${image.angle}` : ""}</p>
                    {image.captionStatus === "ready" && image.caption ? <p className="mt-1 line-clamp-3 text-xs leading-5" title={image.caption}>{image.caption}</p> : <p className="mt-1 text-xs text-amber-800">{image.captionError || (image.captionStatus === "processing" ? "Describing…" : "Description not ready.")}</p>}
                    {image.kind === "uploaded" && image.preprocessStatus !== "not_requested" && image.preprocessStatus !== "ready" ? <p className="mt-1 text-xs text-[var(--muted)]">{image.preprocessStatus === "no_face" || image.preprocessStatus === "quality_gate_failed" ? image.preprocessError : image.preprocessStatus === "processing" ? "Preparing crops…" : "Crop preparation needs a retry."}</p> : null}
                    {draft ? (
                      <div className="mt-2 flex flex-wrap gap-2">
                        {image.captionStatus === "failed" && image.kind === "synthetic" ? <button type="button" className="film-text-button" disabled={locked || !visionConsent} onClick={() => void retryCaption(image)}>Retry description</button> : null}
                        {image.reviewStatus === "accepted"
                          ? <button type="button" className="film-text-button" disabled={locked} onClick={() => void review({ imageId: image.id, reviewStatus: "rejected" })}><X className="inline h-3 w-3" aria-hidden /> Exclude</button>
                          : <button type="button" className="guest-pill" disabled={locked || image.imageStatus !== "complete" || image.captionStatus !== "ready"} onClick={() => void review({ imageId: image.id, reviewStatus: "accepted" })}><Check className="h-3 w-3" aria-hidden /> Include</button>}
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {draft ? (
            <div className="rounded-xl border border-[var(--line)] p-3 text-sm">
              <strong className="text-xs">4. Cost and time</strong>
              <p className="mt-1 text-xs"><strong>Compute cost: up to {job.costEstimate ? `$${job.costEstimate.computeUsd.toFixed(2)}` : "unavailable"}</strong> (maximum {job.costEstimate ? duration(job.costEstimate.maximumSeconds) : "n/a"}).</p>
              <p className="mt-1 text-xs">{job.expectedDuration ? `Expected time: ${duration(job.expectedDuration.seconds)}, based on ${job.expectedDuration.basis === "completed-runs" ? "this app's earlier completed training runs" : "the configured training speed"}.` : "Expected time isn't known yet: it appears after the first completed run or once training reports measured steps."}</p>
              <p className="mt-1 text-xs text-[var(--muted)]">{job.costEstimate?.disclaimer || "Training cannot start without a verified cost estimate."}</p>
              <button type="button" className="guest-pill mt-3" disabled={locked || accepted.length < MIN_IMAGES || accepted.length > MAX_IMAGES || !job.costEstimate} onClick={() => void startTraining()}>
                {busy === "start" ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : null} Start training
              </button>
              {accepted.length < MIN_IMAGES ? <p className="mt-1 text-xs text-[var(--muted)]">Include at least {MIN_IMAGES} images to start.</p> : null}
            </div>
          ) : null}

          {!ACTIVE.includes(job.status) ? (
            <div><button type="button" className="film-text-button" disabled={locked} onClick={() => void remove()}><Trash2 className="inline h-3 w-3" aria-hidden /> Delete training data</button></div>
          ) : null}
        </>
      )}
    </section>
  );
}
