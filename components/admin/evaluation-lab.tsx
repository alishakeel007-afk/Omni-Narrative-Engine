"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Download, FlaskConical, RefreshCw, ShieldCheck, Timer, Video } from "lucide-react";
import type { MetricDistribution } from "@/lib/admin/types";
import type { VideoLabReport, VideoLabRow } from "@/lib/admin/video-lab";

const pct = (value: number | null) => value === null ? "Unavailable" : `${(value * 100).toFixed(1)}%`;
const secs = (value: number | null, signed = false) => value === null ? "Unavailable" : `${signed && value > 0 ? "+" : ""}${value.toFixed(2)} s`;
const ms = (value: number | null) => value === null ? "Unavailable" : value < 60_000 ? `${(value / 1000).toFixed(1)} s` : `${(value / 60_000).toFixed(1)} min`;
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 4 });
const when = (value: string | null) => value ? new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value)) : "Unavailable";
const verdictLabel: Record<string, string> = { match: "Match", mismatch: "Mismatch", uncertain: "Uncertain", unavailable: "Unavailable", not_evaluated: "Not evaluated" };
const stateLabel = { attention: "Needs review", clear: "No issues found", unreviewed: "Not reviewed" } as const;
type Filter = "all" | VideoLabRow["state"];

function Bars({ title, data, note }: { title: string; data: MetricDistribution; note?: string }) {
  const entries = Object.entries(data.counts).sort((a, b) => b[1] - a[1]);
  return <section className="admin-panel"><header><div><p className="admin-kicker">Breakdown</p><h3>{title}</h3></div><strong>{data.total}</strong></header>{note ? <p className="admin-muted">{note}</p> : null}
    <div className="admin-bars">{entries.length ? entries.map(([label, count]) => <div key={label} className="admin-bar-row"><div><span>{verdictLabel[label] ?? label.replaceAll("_", " ")}</span><strong>{count}</strong></div><span className="admin-bar-track"><i style={{ width: `${data.total ? Math.max(2, (count / data.total) * 100) : 0}%` }} /></span></div>) : <p className="admin-empty">No recorded data.</p>}</div></section>;
}
function Stat({ label, value, note, icon }: { label: string; value: string | number; note: string; icon: React.ReactNode }) {
  return <article className="admin-card"><div className="admin-card-icon">{icon}</div><p>{label}</p><strong>{value}</strong><small>{note}</small></article>;
}

function csv(rows: VideoLabRow[]) {
  const header = ["video_id", "story", "scene", "shot", "created", "origin", "selected", "current", "cast", "trained_in_shot", "intended_s", "provider_s", "returned_s", "delta_s", "trim_review", "job_status", "attempts", "latency_ms", "cost_usd", "estimated_cost_usd", "evaluation", "face", "wardrobe", "face_score_avg", "model", "policy", "flags"];
  const cell = (value: unknown) => { const text = value === null || value === undefined ? "" : String(value); return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text; };
  const quote = (value: unknown) => `"${cell(value).replaceAll('"', '""')}"`;
  const lines = rows.map(row => [row.id, row.workspaceTitle, row.scene, row.shot, row.createdAt, row.origin, row.selected, row.current, row.cast.kind, row.cast.trained, row.duration.intended, row.duration.provider, row.duration.returned, row.duration.delta?.toFixed(3), row.duration.trimReview, row.generation.status, row.generation.attempts, row.generation.latencyMs, row.generation.costUsd, row.generation.estimatedCostUsd, row.evaluation?.status ?? "not_evaluated", row.evaluation?.face ?? "", row.evaluation?.wardrobe ?? "", row.evaluation?.faceAverage?.toFixed(3), row.evaluation?.modelVersion, row.evaluation?.policyVersion, row.flags.join("; ")].map(quote).join(","));
  return [header.join(","), ...lines].join("\r\n");
}

export function AdminEvaluationLab() {
  const [report, setReport] = useState<VideoLabReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController(); request.current = controller;
    const timer = setTimeout(() => controller.abort(), 40_000);
    setLoading(true); setError("");
    try {
      const response = await fetch("/api/admin/video-lab", { cache: "no-store", signal: controller.signal });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "The evaluation data could not be loaded.");
      if (request.current === controller) setReport(payload);
    } catch (failure) {
      if (request.current === controller) setError(controller.signal.aborted ? "The database took too long to respond. Try again." : failure instanceof Error ? failure.message : "The evaluation data could not be loaded.");
    } finally { clearTimeout(timer); if (request.current === controller) setLoading(false); }
  }, []);
  useEffect(() => { void load(); return () => request.current?.abort(); }, [load]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (report?.rows ?? []).filter(row => (filter === "all" || row.state === filter) && (!needle || `${row.workspaceTitle} ${row.scene} ${row.shot} ${row.id} ${row.flags.join(" ")}`.toLowerCase().includes(needle)));
  }, [report, filter, query]);

  const download = () => {
    const url = URL.createObjectURL(new Blob([csv(visible)], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a"); link.href = url; link.download = `video-evaluation-${new Date().toISOString().slice(0, 10)}.csv`; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return <section aria-label="Evaluation lab" aria-busy={loading}>
    <section className="admin-panel"><header><div><p className="admin-kicker">Evaluation lab</p><h3>How well are generated videos turning out?</h3></div>
      <button type="button" onClick={() => void load()} disabled={loading}><RefreshCw className={loading ? "animate-spin" : ""} size={16} aria-hidden /> {loading ? "Loading" : "Refresh"}</button></header>
      <p className="admin-muted">Every finished shot video is reviewed against what was planned: does it keep the right face and clothing, run as long as intended, and survive without regeneration. Results come only from checks the app has already recorded. Unavailable means not measured, never a pass.</p></section>
    {error ? <div className="admin-notice" role="alert"><AlertTriangle size={18} aria-hidden /> <p>{error}</p></div> : null}
    {!report && loading ? <p className="admin-empty" role="status">Loading evaluation data…</p> : null}
    {report && !report.totals.videos ? <section className="admin-panel"><h3>No generated videos yet</h3><p className="admin-empty">Once people create shot videos in Produce, their evaluation appears here.</p></section> : null}
    {report && report.totals.videos > 0 ? <>
      <section className="admin-card-grid" style={{ marginTop: 20 }}>
        <Stat label="Videos reviewed" value={report.totals.videos} note={`${report.totals.selected} chosen for films across ${report.scope.workspaces} stories`} icon={<Video />} />
        <Stat label="Quality checks run" value={pct(report.rates.coverage)} note={`${report.totals.evaluated} of ${report.totals.videos} videos evaluated`} icon={<ShieldCheck />} />
        <Stat label="Face matches" value={pct(report.rates.faceMatch)} note="Of videos with a clear face verdict. Uncertain results are left out." icon={<CheckCircle2 />} />
        <Stat label="Clothing matches" value={pct(report.rates.wardrobeMatch)} note="Of videos with a clear wardrobe verdict" icon={<CheckCircle2 />} />
        <Stat label="Length on target" value={pct(report.duration.withinToleranceRate)} note={`Within ${report.duration.toleranceSeconds}s of plan · average gap ${secs(report.duration.meanAbsoluteErrorSeconds)}`} icon={<Timer />} />
        <Stat label="Needs review" value={report.totals.needsAttention} note="Mismatch, too short or evaluation failed" icon={<AlertTriangle />} />
        <Stat label="Edited by description" value={report.totals.edited} note={`${pct(report.rates.edit)} of videos`} icon={<FlaskConical />} />
        <Stat label="Corrections requested" value={report.totals.corrected} note={`${pct(report.rates.correction)} of videos`} icon={<FlaskConical />} />
      </section>
      <div className="admin-two"><Bars title="Face identity" data={report.verdicts.face} note="One verdict per video: any mismatch counts as a mismatch." /><Bars title="Clothing" data={report.verdicts.wardrobe} note="Checked against the outfit planned for that shot." /></div>
      <div className="admin-two"><Bars title="Issues found" data={report.distributions.flags} /><Bars title="Where videos come from" data={report.distributions.origin} /></div>
      <section className="admin-panel"><header><div><p className="admin-kicker">Comparison</p><h3>Results by group</h3></div></header>
        <p className="admin-muted">Groups overlap with each other. Small groups are noisy, so read rates together with the number of videos.</p>
        <div className="admin-table-wrap"><table><thead><tr><th>Group</th><th>Videos</th><th>Evaluated</th><th>Face match</th><th>Clothing match</th><th>Shorter than plan</th><th>Typical time</th></tr></thead>
          <tbody>{report.groups.map(group => <tr key={group.label}><td><strong>{group.label}</strong></td><td>{group.videos}</td><td>{group.evaluated}</td><td>{pct(group.faceMatchRate)}</td><td>{pct(group.wardrobeMatchRate)}</td><td>{pct(group.shorterRate)}</td><td>{ms(group.medianLatencyMs)}</td></tr>)}</tbody></table></div></section>
      <div className="admin-two">
        <section className="admin-panel"><h3>Generation effort</h3><dl className="admin-facts"><div><dt>Typical time to finish</dt><dd>{ms(report.generation.latency.p50Ms)}</dd></div><div><dt>Slowest 5%</dt><dd>{ms(report.generation.latency.p95Ms)}</dd></div><div><dt>Average attempts</dt><dd>{report.generation.attemptsAverage === null ? "Unavailable" : report.generation.attemptsAverage.toFixed(2)}</dd></div><div><dt>Reported cost</dt><dd>{usd.format(report.generation.recordedCostUsd)}</dd></div><div><dt>Estimated cost</dt><dd>{usd.format(report.generation.estimatedCostUsd)}</dd></div></dl><p className="admin-muted">Cost is tracked request cost only, not total account spend.</p></section>
        <Bars title="Evaluation models" data={report.distributions.models} note="Which model produced each completed evaluation." />
      </div>
      <section className="admin-panel"><header><div><p className="admin-kicker">Videos</p><h3>Video by video</h3></div><strong>{visible.length}{report.scope.truncated ? ` of ${report.scope.videos}` : ""}</strong></header>
        <div className="admin-filters" role="group" aria-label="Filter videos">{(["all", "attention", "clear", "unreviewed"] as const).map(item => <button key={item} type="button" aria-pressed={filter === item} onClick={() => setFilter(item)}>{item === "all" ? "All" : stateLabel[item]}</button>)}
          <label className="sr-only" htmlFor="lab-search">Search videos</label><input id="lab-search" type="search" placeholder="Search story, scene or issue" value={query} onChange={event => setQuery(event.target.value)} />
          <button type="button" onClick={download} disabled={!visible.length}><Download size={15} aria-hidden /> Download CSV</button></div>
        {report.scope.truncated ? <p className="admin-muted">Showing the newest {report.scope.rowsShown} videos. Summary figures above cover all {report.scope.videos}.</p> : null}
        <div className="admin-table-wrap"><table><thead><tr><th>Video</th><th>Result</th><th>Face</th><th>Clothing</th><th>Length (planned → actual)</th><th>Created</th></tr></thead>
          <tbody>{visible.map(row => <tr key={`${row.workspaceId}:${row.id}`}>
            <td><strong>{row.workspaceTitle}</strong><small>{row.scene} · {row.shot} · {row.origin === "edit" ? "edited" : row.origin === "correction" ? "correction" : "first attempt"}{row.selected ? " · in film" : ""}</small>
              <button type="button" className="admin-link" aria-expanded={open === row.id} onClick={() => setOpen(open === row.id ? null : row.id)}>{open === row.id ? "Hide details" : "Show details"}</button>
              {open === row.id ? <dl className="admin-facts"><div><dt>Cast in shot</dt><dd>{row.cast.total ? `${row.cast.total} (${row.cast.trained} trained)` : "No visible character"}</dd></div><div><dt>Provider length</dt><dd>{secs(row.duration.provider)}{row.duration.trimReview ? " · trim review needed" : ""}</dd></div><div><dt>Job</dt><dd>{row.generation.status ?? "Unrecorded"} · {row.generation.attempts ?? "?"} attempt(s) · {ms(row.generation.latencyMs)}</dd></div><div><dt>Cost</dt><dd>{row.generation.costUsd !== null ? `${usd.format(row.generation.costUsd)} reported` : row.generation.estimatedCostUsd !== null ? `${usd.format(row.generation.estimatedCostUsd)} estimated` : "Unavailable"}</dd></div><div><dt>Evaluation</dt><dd>{row.evaluation ? `${row.evaluation.status} · ${row.evaluation.characters} character(s) · ${row.evaluation.evidenceFrames} frame(s) · ${when(row.evaluation.evaluatedAt)}` : "Not evaluated"}</dd></div><div><dt>Face score (average)</dt><dd>{row.evaluation?.faceAverage == null ? "Unavailable" : `${row.evaluation.faceAverage.toFixed(3)} (similarity, not accuracy)`}</dd></div><div><dt>Model</dt><dd>{row.evaluation?.modelVersion ?? "Unreported"}{row.evaluation?.policyVersion ? ` · policy ${row.evaluation.policyVersion}` : ""}</dd></div>{row.evaluation?.error ? <div><dt>Evaluation error</dt><dd>{row.evaluation.error}</dd></div> : null}</dl> : null}</td>
            <td><span className={`admin-status is-${row.state === "attention" ? "failed" : row.state === "clear" ? "complete" : "waiting"}`}>{stateLabel[row.state]}</span>{row.flags.length ? <small>{row.flags.join(" · ")}</small> : null}</td>
            <td>{verdictLabel[row.evaluation?.face ?? "not_evaluated"]}</td><td>{verdictLabel[row.evaluation?.wardrobe ?? "not_evaluated"]}</td>
            <td>{secs(row.duration.intended)} → {secs(row.duration.returned)}<small>{row.duration.delta === null ? "Not comparable" : `${secs(row.duration.delta, true)} from plan`}</small></td>
            <td>{when(row.createdAt)}</td></tr>)}{!visible.length ? <tr><td colSpan={6} className="admin-empty">No videos match.</td></tr> : null}</tbody></table></div></section>
      <div className="admin-notice"><ShieldCheck size={18} aria-hidden /> <p>This lab shows measurements, not verdicts on quality. Face and clothing scores are similarity evidence under the recorded policy and are not model accuracy. The video files and prompts stay private to their owners and are not shown here. Human ratings are not collected yet.</p></div>
      <p className="admin-muted">Updated {when(report.generatedAt)}. Data is cached for 30 seconds.</p>
    </> : null}
  </section>;
}
