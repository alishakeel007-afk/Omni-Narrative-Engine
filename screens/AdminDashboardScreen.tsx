"use client";

import { useMemo, useState } from "react";
import { Activity, AlertTriangle, BarChart3, CircleDollarSign, Clock3, Database, Film, RefreshCw, ShieldCheck, Users } from "lucide-react";
import type { AdminOverview, MetricDistribution } from "@/lib/admin/types";

type View = "overview" | "generation" | "quality" | "failures" | "usage" | "workspaces";

const number = new Intl.NumberFormat("en-US");
const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 4 });
const percent = (value: number | null) => value === null ? "Unavailable" : `${(value * 100).toFixed(1)}%`;
const score = (value: number | null) => value === null ? "Unavailable" : value.toFixed(3);
const duration = (value: number | null) => {
  if (value === null) return "Unavailable";
  if (value < 1000) return `${Math.round(value)} ms`;
  if (value < 60_000) return `${(value / 1000).toFixed(1)} s`;
  return `${(value / 60_000).toFixed(1)} min`;
};
const when = (value: string) => new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));

function Card({ label, value, note, icon }: { label: string; value: string | number; note: string; icon: React.ReactNode }) {
  return <article className="admin-card"><div className="admin-card-icon">{icon}</div><p>{label}</p><strong>{value}</strong><small>{note}</small></article>;
}

function Distribution({ title, data, note }: { title: string; data: MetricDistribution; note?: string }) {
  const entries = Object.entries(data.counts).sort((a, b) => b[1] - a[1]);
  return <section className="admin-panel"><header><div><p className="admin-kicker">Breakdown</p><h3>{title}</h3></div><strong>{number.format(data.total)}</strong></header>{note ? <p className="admin-muted">{note}</p> : null}<div className="admin-bars">{entries.length ? entries.map(([label, count]) => <div key={label} className="admin-bar-row"><div><span>{label.replaceAll("_", " ")}</span><strong>{count}</strong></div><span className="admin-bar-track"><i style={{ width: `${data.total ? Math.max(2, (count / data.total) * 100) : 0}%` }} /></span></div>) : <p className="admin-empty">No recorded data.</p>}</div></section>;
}

function Notice({ children }: { children: React.ReactNode }) { return <div className="admin-notice"><ShieldCheck size={18} aria-hidden /> <p>{children}</p></div>; }

export function AdminDashboardScreen({ initial }: { initial: AdminOverview }) {
  const [data, setData] = useState(initial);
  const [view, setView] = useState<View>("overview");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");

  const refresh = async () => {
    if (loading) return;
    setLoading(true); setError("");
    try {
      const response = await fetch("/api/admin/overview", { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Metrics could not be refreshed.");
      setData(payload);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Metrics could not be refreshed."); }
    finally { setLoading(false); }
  };
  const requests = useMemo(() => data.requests.filter(item => !query.trim() || [item.workspaceTitle, item.kind, item.target, item.provider, item.status, item.phase, item.error].some(value => value?.toLowerCase().includes(query.toLowerCase()))), [data.requests, query]);
  const generationRequests = requests.filter(item => !["shot-evaluation", "story-review", "export"].includes(item.target));
  const failures = requests.filter(item => ["failed", "blocked", "needs_attention"].includes(item.status));
  const tabs: [View, string][] = [["overview", "Overview"], ["generation", "Generation"], ["quality", "Consistency evidence"], ["failures", "Failures"], ["usage", "Cost & usage"], ["workspaces", "Workspaces"]];

  return <main className="admin-shell">
    <section className="admin-hero">
      <div><p className="admin-kicker">Omni operations</p><h1>Admin command center</h1><p>Generation health, evidence quality, provider usage and project throughput from the application’s durable records.</p></div>
      <button type="button" onClick={() => void refresh()} disabled={loading}><RefreshCw className={loading ? "animate-spin" : ""} size={17} aria-hidden /> {loading ? "Refreshing" : "Refresh data"}</button>
    </section>
    <div className="admin-meta"><span>Updated {when(data.generatedAt)}</span><span>{data.scope.workspacesLoaded} workspaces</span><span>{data.scope.jobsLoaded} of {data.scope.jobsTotal} jobs loaded</span>{data.scope.jobsTruncated ? <strong>Request detail is capped; headline job totals remain authoritative.</strong> : null}</div>
    {error ? <p className="admin-error" role="alert">{error}</p> : null}
    <nav className="admin-tabs" aria-label="Admin dashboard sections">{tabs.map(([id, label]) => <button key={id} type="button" aria-current={view === id ? "page" : undefined} onClick={() => setView(id)}>{label}</button>)}</nav>

    {view === "overview" ? <>
      <section className="admin-card-grid">
        <Card label="Active generation" value={data.generation.active} note="Queued, waiting or running" icon={<Activity />} />
        <Card label="Successful jobs" value={data.generation.successful} note={`${percent(data.generation.successRate)} of resolved success/failure outcomes`} icon={<Film />} />
        <Card label="Attention / failures" value={data.generation.failed} note="Failed, blocked or uncertain outcome" icon={<AlertTriangle />} />
        <Card label="End-to-end P50" value={duration(data.generation.latency.p50Ms)} note={`P95 ${duration(data.generation.latency.p95Ms)}`} icon={<Clock3 />} />
        <Card label="Independent videos" value={data.media.videos} note={`${data.media.selectedVideos} selected for projects`} icon={<BarChart3 />} />
        <Card label="Evaluation coverage" value={percent(data.evaluation.coverage)} note={`${data.evaluation.evaluatedVideos} of ${data.evaluation.totalVideos} takes evaluated`} icon={<ShieldCheck />} />
        <Card label="Recorded spend" value={money.format(data.usage.recordedCostUsd)} note={`${data.usage.jobsWithCost} requests reported cost`} icon={<CircleDollarSign />} />
        <Card label="Projects" value={data.media.workspaces} note={`${data.media.scenes} scenes · ${data.media.plannedShots} planned shots`} icon={<Database />} />
      </section>
      <div className="admin-two"><Distribution title="Job status" data={data.generation.jobs} /><Distribution title="Request target" data={data.generation.targets} /></div>
      <Notice>Success rate compares completed jobs with failed, blocked and uncertain outcomes. Stale or cancelled requests are excluded from that rate, and uncertain submissions remain visible for review.</Notice>
    </> : null}

    {view === "generation" ? <>
      <section className="admin-card-grid compact"><Card label="Storyboards" value={data.media.storyboards} note="Stored image versions" icon={<Film />} /><Card label="Videos" value={data.media.videos} note="Stored independent takes" icon={<Film />} /><Card label="Exports" value={data.media.exports} note="Archived MP4 outputs" icon={<Film />} /><Card label="Average end-to-end" value={duration(data.generation.latency.averageMs)} note={`${data.generation.latency.count} terminal records`} icon={<Clock3 />} /></section>
      <div className="admin-three"><Distribution title="Media kind" data={data.generation.kinds} /><Distribution title="Queue phase" data={data.generation.phases} /><Distribution title="Provider" data={data.generation.providers} note="Unreported means the durable job contains no provider identity." /></div>
      <RequestTable rows={generationRequests} query={query} setQuery={setQuery} />
    </> : null}

    {view === "quality" ? <>
      <section className="admin-card-grid compact"><Card label="Face evidence average" value={score(data.evaluation.faceSimilarity.average)} note={`${data.evaluation.faceSimilarity.count} compatible normalized scores; not accuracy`} icon={<Users />} /><Card label="Wardrobe evidence average" value={score(data.evaluation.wardrobeEvidenceScore.average)} note={`${data.evaluation.wardrobeEvidenceScore.count} recorded scores; semantics may vary`} icon={<ShieldCheck />} /><Card label="Evaluation coverage" value={percent(data.evaluation.coverage)} note={`${data.evaluation.evaluatedVideos} evaluated takes`} icon={<BarChart3 />} /><Card label="Evaluation P50" value={duration(data.evaluation.duration.p50Ms)} note={`P95 ${duration(data.evaluation.duration.p95Ms)}`} icon={<Clock3 />} /></section>
      <div className="admin-two"><Distribution title="Face identity verdicts" data={data.evaluation.face} note="Identity and wardrobe are evaluated independently." /><Distribution title="Shot-specific wardrobe verdicts" data={data.evaluation.wardrobe} note="Unavailable or insufficient evidence is not a mismatch." /></div>
      <div className="admin-two"><Distribution title="Evaluation records" data={data.evaluation.evaluations} /><Distribution title="Model versions" data={data.evaluation.modelVersions} /></div>
      <Notice>Similarity is a model score under the recorded policy, not model accuracy. Character consistency claims should cite coverage, match/mismatch/uncertain distributions, policy/model versions and calibrated validation evidence together.</Notice>
    </> : null}

    {view === "failures" ? <>
      <section className="admin-card-grid compact"><Card label="Needs investigation" value={failures.length} note="Within loaded operation history" icon={<AlertTriangle />} /><Card label="All terminal requests" value={data.generation.terminal} note="Includes complete, cancelled and stale" icon={<Activity />} /><Card label="Success rate" value={percent(data.generation.successRate)} note="Resolved success/failure outcomes" icon={<BarChart3 />} /><Card label="Active now" value={data.generation.active} note="Not treated as failed" icon={<Clock3 />} /></section>
      <RequestTable rows={failures} query={query} setQuery={setQuery} title="Failure and attention log" />
    </> : null}

    {view === "usage" ? <>
      <section className="admin-card-grid compact"><Card label="Recorded cost" value={money.format(data.usage.recordedCostUsd)} note={`${data.usage.jobsWithCost} requests`} icon={<CircleDollarSign />} /><Card label="Recorded credits" value={number.format(data.usage.recordedCredits)} note={`${data.usage.jobsWithCredits} requests`} icon={<CircleDollarSign />} /><Card label="Recorded tokens" value={number.format(data.usage.totalTokens)} note={`${data.usage.jobsWithTokens} requests`} icon={<BarChart3 />} /><Card label="Unreported cost" value={data.usage.unreportedCostJobs} note="No stored provider cost field" icon={<AlertTriangle />} /></section>
      <section className="admin-panel admin-balance"><p className="admin-kicker">Provider balance</p><h3>Unavailable from the current provider contracts</h3><p>{data.usage.balanceReason}</p><dl><div><dt>Input tokens</dt><dd>{number.format(data.usage.inputTokens)}</dd></div><div><dt>Output tokens</dt><dd>{number.format(data.usage.outputTokens)}</dd></div><div><dt>Total tokens</dt><dd>{number.format(data.usage.totalTokens)}</dd></div></dl></section>
      <Notice>Zero means zero recorded usage, not zero billable usage. Provider balance and per-request charges require those providers to return billing metadata or a separately authorized billing API integration.</Notice>
      <RequestTable rows={requests} query={query} setQuery={setQuery} title="Per-request usage" />
    </> : null}

    {view === "workspaces" ? <section className="admin-panel"><header><div><p className="admin-kicker">Project inventory</p><h3>Workspace production state</h3></div><strong>{data.workspaces.length}</strong></header><div className="admin-table-wrap"><table><thead><tr><th>Workspace</th><th>Revision</th><th>Scenes / shots</th><th>Boards / videos</th><th>Evaluations</th><th>Exports</th><th>Last edited</th></tr></thead><tbody>{data.workspaces.map(item => <tr key={item.id}><td><strong>{item.title}</strong><small>ID {item.id.slice(0, 8)} · owner {item.ownerId.slice(0, 8)}</small></td><td>{item.revision}</td><td>{item.scenes} / {item.plannedShots}</td><td>{item.storyboards} / {item.videos}</td><td>{item.evaluations}</td><td>{item.exports}</td><td>{when(item.updatedAt)}</td></tr>)}</tbody></table></div></section> : null}
  </main>;
}

function RequestTable({ rows, query, setQuery, title = "Request detail" }: { rows: AdminOverview["requests"]; query: string; setQuery: (value: string) => void; title?: string }) {
  return <section className="admin-panel admin-table-panel"><header><div><p className="admin-kicker">Durable queue</p><h3>{title}</h3></div><label><span className="sr-only">Filter requests</span><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Filter workspace, status, provider…" /></label></header><div className="admin-table-wrap"><table><thead><tr><th>Request</th><th>Status</th><th>Provider</th><th>Latency</th><th>Usage</th><th>Created</th></tr></thead><tbody>{rows.slice(0, 200).map(item => <tr key={item.id}><td><strong>{item.workspaceTitle}</strong><small>{item.target} · {item.kind} · {item.id.slice(0, 8)}</small>{item.error ? <em title={item.error}>{item.error}</em> : null}</td><td><span className={`admin-status is-${item.status}`}>{item.status}</span><small>{item.phase} · attempt {item.attempts}</small></td><td>{item.provider ?? "Unreported"}</td><td>{duration(item.latencyMs)}{item.executionSeconds !== null ? <small>{item.executionSeconds.toFixed(1)} s provider execution</small> : null}</td><td><span>{item.costUsd === null ? "Cost unreported" : money.format(item.costUsd)}</span><small>{item.totalTokens === null ? "Tokens unreported" : `${number.format(item.totalTokens)} tokens`}</small></td><td>{when(item.createdAt)}</td></tr>)}{!rows.length ? <tr><td colSpan={6} className="admin-empty">No matching requests.</td></tr> : null}</tbody></table></div>{rows.length > 200 ? <p className="admin-muted">Showing the newest 200 matching rows. Headline metrics use all {rows.length} loaded rows.</p> : null}</section>;
}

