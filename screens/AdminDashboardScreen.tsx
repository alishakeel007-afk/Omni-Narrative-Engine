"use client";

import { useEffect, useRef, useState } from "react";
import { Activity, AlertTriangle, BarChart3, CircleDollarSign, Clock3, Database, Film, RefreshCw, ShieldCheck, Users } from "lucide-react";
import type { AdminOverview, MetricDistribution } from "@/lib/admin/types";
import { AdminUsersPanel } from "@/components/admin/users-panel";
import { AdminRequestHistory } from "@/components/admin/request-history";
import { AdminEvaluationLab } from "@/components/admin/evaluation-lab";
import { buildAdminOverview } from "@/lib/admin/metrics";
import type { AdminSection, AdminSectionData } from "@/lib/admin/collection";

type View = "overview" | "generation" | "quality" | "lab" | "failures" | "usage" | "workspaces" | "users";

const number = new Intl.NumberFormat("en-US");
const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 4 });
const rateMoney = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 8 });
const percent = (value: number | null) => value === null ? "Unavailable" : `${(value * 100).toFixed(1)}%`;
const score = (value: number | null) => value === null ? "Unavailable" : value.toFixed(3);
const duration = (value: number | null) => {
  if (value === null) return "Unavailable";
  if (value < 1000) return `${Math.round(value)} ms`;
  if (value < 60_000) return `${(value / 1000).toFixed(1)} s`;
  return `${(value / 60_000).toFixed(1)} min`;
};
const when = (value: string) => new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));

function Card({ label, value, note, icon, ready = true }: { label: string; value: string | number; note: string; icon: React.ReactNode; ready?: boolean }) {
  return <article className="admin-card"><div className="admin-card-icon">{icon}</div><p>{label}</p><strong>{ready ? value : "Unavailable"}</strong><small>{ready ? note : "Waiting for this section's data"}</small></article>;
}

function Distribution({ title, data, note }: { title: string; data: MetricDistribution; note?: string }) {
  const entries = Object.entries(data.counts).sort((a, b) => b[1] - a[1]);
  return <section className="admin-panel"><header><div><p className="admin-kicker">Breakdown</p><h3>{title}</h3></div><strong>{number.format(data.total)}</strong></header>{note ? <p className="admin-muted">{note}</p> : null}<div className="admin-bars">{entries.length ? entries.map(([label, count]) => <div key={label} className="admin-bar-row"><div><span>{label.replaceAll("_", " ")}</span><strong>{count}</strong></div><span className="admin-bar-track"><i style={{ width: `${data.total ? Math.max(2, (count / data.total) * 100) : 0}%` }} /></span></div>) : <p className="admin-empty">No recorded data.</p>}</div></section>;
}

function Notice({ children }: { children: React.ReactNode }) { return <div className="admin-notice"><ShieldCheck size={18} aria-hidden /> <p>{children}</p></div>; }

export function AdminDashboardScreen({ initial }: { initial?: AdminOverview }) {
  const [data, setData] = useState(() => initial ?? buildAdminOverview([], []));
  const [view, setView] = useState<View>("overview");
  const [sections, setSections] = useState<Record<AdminSection, { loading: boolean; updated?: string; error?: string }>>(() => Object.fromEntries(["generation", "production", "usage"].map(section => [section, { loading: !initial, updated: initial?.generatedAt }])) as Record<AdminSection, { loading: boolean; updated?: string; error?: string }>);
  const controllers = useRef(new Map<AdminSection, AbortController>());
  const loading = Object.values(sections).some(section => section.loading);
  const ready = (section: AdminSection) => Boolean(sections[section].updated);

  const refreshSection = async (section: AdminSection) => {
    if (controllers.current.has(section)) return;
    const controller = new AbortController(); controllers.current.set(section, controller);
    const timer = setTimeout(() => controller.abort(), 40_000);
    setSections(previous => ({ ...previous, [section]: { ...previous[section], loading: true, error: undefined } }));
    try {
      const response = await fetch(`/api/admin/overview?section=${section}`, { cache: "no-store", signal: controller.signal });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Metrics could not be refreshed.");
      if (controllers.current.get(section) !== controller) return;
      setData(previous => ({ ...previous, ...payload as AdminSectionData }));
      setSections(previous => ({ ...previous, [section]: { loading: false, updated: payload.generatedAt } }));
    } catch (failure) {
      if (controllers.current.get(section) === controller) setSections(previous => ({ ...previous, [section]: { ...previous[section], loading: false, error: controller.signal.aborted ? "The database took too long to respond. Try again." : failure instanceof Error ? failure.message : "Metrics could not be refreshed." } }));
    } finally { clearTimeout(timer); if (controllers.current.get(section) === controller) controllers.current.delete(section); }
  };
  const refresh = () => { for (const section of ["generation", "production", "usage"] as const) void refreshSection(section); };
  useEffect(() => {
    if (!initial) refresh();
    const active = controllers.current;
    return () => { for (const controller of active.values()) controller.abort(); active.clear(); };
    // Only collect on entry or an explicit refresh, never continuously poll providers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const tabs: [View, string][] = [["overview", "Overview"], ["users", "Users"], ["generation", "Generation"], ["quality", "Consistency"], ["lab", "Evaluation lab"], ["failures", "Errors"], ["usage", "Usage"], ["workspaces", "Stories"]];

  return <main className="admin-shell">
    <section className="admin-hero">
      <div><p className="admin-kicker">Omni Narrative</p><h1>Administration</h1><p>Manage users, monitor generation and review results.</p></div>
      <button type="button" onClick={() => void refresh()} disabled={loading}><RefreshCw className={loading ? "animate-spin" : ""} size={17} aria-hidden /> {loading ? "Refreshing" : "Refresh data"}</button>
    </section>
    <div className="admin-meta"><span>Metrics are cached for 30 seconds. Refresh after that interval for new data.</span>{ready("production") ? <span>{data.media.workspaces} stories</span> : null}{ready("generation") ? <span>{data.scope.jobsLoaded} of {data.scope.jobsTotal} queue requests</span> : null}{data.scope.jobsTruncated ? <strong>Generation and cost metrics cover the latest {data.scope.jobsLoaded} queue requests. History pages can access older requests.</strong> : null}</div>
    <nav className="admin-tabs" aria-label="Admin dashboard sections">{tabs.map(([id, label]) => <button key={id} type="button" aria-current={view === id ? "page" : undefined} onClick={() => setView(id)}>{label}</button>)}</nav>
    {view === "users" ? <AdminUsersPanel /> : null}
    {view === "lab" ? <AdminEvaluationLab /> : null}
    {view !== "users" && view !== "lab" ? <div className="admin-section-status">{(["generation", "production", "usage"] as const).map(section => <div key={section}><strong>{section === "production" ? "Stories and consistency" : section === "usage" ? "Costs and usage" : "Generation"}</strong><span>{sections[section].loading ? "Loading..." : sections[section].updated ? `Last updated ${when(sections[section].updated!)}` : "Not loaded"}</span>{sections[section].error ? <p role="alert" className="admin-error">{sections[section].error}{sections[section].updated ? " Previously loaded data is shown." : ""} <button type="button" onClick={() => void refreshSection(section)}>Retry {section}</button></p> : null}</div>)}</div> : null}

    {view === "overview" ? <>
      <section className="admin-card-grid">
        <Card ready={ready("generation")} label="Active generation" value={data.generation.active} note="Queued, waiting or running" icon={<Activity />} />
        <Card ready={ready("generation")} label="Completed requests" value={data.generation.successful} note={`${percent(data.generation.successRate)} completion rate`} icon={<Film />} />
        <Card ready={ready("generation")} label="Needs attention" value={data.generation.failed} note="Failed, blocked or unconfirmed" icon={<AlertTriangle />} />
        <Card ready={ready("generation")} label="Typical completion time" value={duration(data.generation.latency.p50Ms)} note={`95% completed within ${duration(data.generation.latency.p95Ms)}`} icon={<Clock3 />} />
        <Card ready={ready("production")} label="Independent videos" value={data.media.videos} note={`${data.media.selectedVideos} selected for projects`} icon={<BarChart3 />} />
        <Card ready={ready("production")} label="Evaluation coverage" value={percent(data.evaluation.coverage)} note={`${data.evaluation.evaluatedVideos} of ${data.evaluation.totalVideos} takes evaluated`} icon={<ShieldCheck />} />
        <Card ready={ready("usage")} label="Tracked request cost" value={money.format(data.usage.recordedCostUsd + data.usage.estimatedCostUsd)} note={`${data.usage.jobsWithCost} reported, ${data.usage.jobsWithEstimatedCost} estimated. Not total account spend.`} icon={<CircleDollarSign />} />
        <Card ready={ready("production")} label="Projects" value={data.media.workspaces} note={`${data.media.scenes} scenes · ${data.media.plannedShots} planned shots`} icon={<Database />} />
      </section>
      {ready("generation") ? <div className="admin-two"><Distribution title="Job status" data={data.generation.jobs} /><Distribution title="Request target" data={data.generation.targets} /></div> : null}
      <Notice>Success rate compares completed jobs with failed, blocked and uncertain outcomes. Stale or cancelled requests are excluded from that rate, and uncertain submissions remain visible for review.</Notice>
    </> : null}

    {view === "generation" ? <>
      {ready("generation") ? <>
      <section className="admin-card-grid compact"><Card ready={ready("production")} label="Storyboards" value={data.media.storyboards} note="Stored image versions" icon={<Film />} /><Card ready={ready("production")} label="Videos" value={data.media.videos} note="Stored independent takes" icon={<Film />} /><Card ready={ready("production")} label="Exports" value={data.media.exports} note="Archived MP4 outputs" icon={<Film />} /><Card label="Average end-to-end" value={duration(data.generation.latency.averageMs)} note={`${data.generation.latency.count} terminal records`} icon={<Clock3 />} /></section>
      <div className="admin-three"><Distribution title="Media kind" data={data.generation.kinds} /><Distribution title="Queue phase" data={data.generation.phases} /><Distribution title="Provider" data={data.generation.providers} note="Unreported means the durable job contains no provider identity." /></div>
      </> : null}
      <RequestTable filter="generation" />
    </> : null}

    {view === "quality" && ready("production") ? <>
      <section className="admin-card-grid compact"><Card label="Face evidence average" value={score(data.evaluation.faceSimilarity.average)} note={`${data.evaluation.faceSimilarity.count} compatible normalized scores; not accuracy`} icon={<Users />} /><Card label="Wardrobe evidence average" value={score(data.evaluation.wardrobeEvidenceScore.average)} note={`${data.evaluation.wardrobeEvidenceScore.count} recorded scores; semantics may vary`} icon={<ShieldCheck />} /><Card label="Evaluation coverage" value={percent(data.evaluation.coverage)} note={`${data.evaluation.evaluatedVideos} evaluated takes`} icon={<BarChart3 />} /><Card label="Evaluation P50" value={duration(data.evaluation.duration.p50Ms)} note={`P95 ${duration(data.evaluation.duration.p95Ms)}`} icon={<Clock3 />} /></section>
      <div className="admin-two"><Distribution title="Face identity verdicts" data={data.evaluation.face} note="Identity and wardrobe are evaluated independently." /><Distribution title="Shot-specific wardrobe verdicts" data={data.evaluation.wardrobe} note="Unavailable or insufficient evidence is not a mismatch." /></div>
      <div className="admin-two"><Distribution title="Evaluation records" data={data.evaluation.evaluations} /><Distribution title="Model versions" data={data.evaluation.modelVersions} /></div>
      <section className="admin-panel"><h3>Where these results come from</h3><p>In Production, select a finished shot video and choose Evaluate in its review section. The evaluator samples the saved video and compares character evidence with the approved references and that shot’s expected wardrobe. Results are saved with the story, then counted here when you refresh.</p><p className="admin-muted">Face scores require a configured identity model. Wardrobe verdicts require the optional vision evaluator; it does not produce a numeric wardrobe score. No configured evaluator means unavailable evidence, not a failed character. Counts include evaluation history. Coverage counts distinct takes with completed evaluation records, even if an evaluator was unavailable. It is not a pass rate or model accuracy.</p></section>
      <Notice>Similarity is a model score under the recorded policy, not model accuracy. Use coverage, verdict counts, model versions and calibrated validation results together when presenting character consistency.</Notice>
    </> : null}

    {view === "failures" ? <>
      {ready("generation") ? <section className="admin-card-grid compact"><Card label="Generation needs investigation" value={data.generation.failed} note="Within the loaded generation window" icon={<AlertTriangle />} /><Card label="All terminal requests" value={data.generation.terminal} note="Includes complete, cancelled and stale" icon={<Activity />} /><Card label="Success rate" value={percent(data.generation.successRate)} note="Resolved success/failure outcomes" icon={<BarChart3 />} /><Card label="Active now" value={data.generation.active} note="Not treated as failed" icon={<Clock3 />} /></section> : null}
      <RequestTable filter="failures" title="Failure and attention log" />
    </> : null}

    {view === "usage" ? <>
      {ready("usage") ? <>
      <section className="admin-card-grid compact"><Card label="Reported cost" value={money.format(data.usage.recordedCostUsd)} note={`${data.usage.jobsWithCost} requests with provider charges`} icon={<CircleDollarSign />} /><Card label="Estimated video cost" value={money.format(data.usage.estimatedCostUsd)} note={`${data.usage.jobsWithEstimatedCost} requests with measured execution time`} icon={<Clock3 />} /><Card label="Recorded tokens" value={number.format(data.usage.totalTokens)} note={`${data.usage.jobsWithTokens} requests. GPU video cost is time-based.`} icon={<BarChart3 />} /><Card label="Cost unavailable" value={data.usage.unreportedCostJobs} note="No charge or usable execution measurement" icon={<AlertTriangle />} /></section>
      <section className="admin-panel"><h3>How video cost is estimated</h3><p>{data.usage.costEstimateNote}</p><p className="admin-muted">Startup and idle included for {data.usage.jobsWithLifecycleCost} estimated requests. Other costs allocated for {data.usage.jobsWithOtherCost}. Requests without these records have only a partial cost estimate.</p><p className="admin-muted">Provider usage checks: {data.usage.timingLookups.recovered} recovered, {data.usage.timingLookups.unavailable} unavailable, {data.usage.timingLookups.remaining} beyond the 20-request lookup limit. Checks do not generate videos.</p><a href="https://modal.com/pricing" target="_blank" rel="noreferrer">Modal pricing</a><p className="admin-muted">Recorded credits used: {number.format(data.usage.recordedCredits)} from {data.usage.jobsWithCredits} requests.</p></section>
      <section className="admin-panel admin-balance"><p className="admin-kicker">Provider balance</p><h3>Unavailable from the current provider contracts</h3><p>{data.usage.balanceReason}</p><dl><div><dt>Input tokens</dt><dd>{number.format(data.usage.inputTokens)}</dd></div><div><dt>Output tokens</dt><dd>{number.format(data.usage.outputTokens)}</dd></div><div><dt>Total tokens</dt><dd>{number.format(data.usage.totalTokens)}</dd></div></dl></section>
      <Notice>Reported charges take precedence over estimates and are never counted twice. Missing timing stays unavailable, not free. Failed generation can also incur compute cost. Remaining credits and final charges require billing data from Modal.</Notice>
      </> : null}
      <RequestTable filter="all" title="Per-request usage" />
    </> : null}

    {view === "workspaces" && ready("production") ? <section className="admin-panel"><header><div><p className="admin-kicker">Project inventory</p><h3>Workspace production state</h3></div><strong>{data.workspaces.length}</strong></header><div className="admin-table-wrap"><table><thead><tr><th>Workspace</th><th>Revision</th><th>Scenes / shots</th><th>Boards / videos</th><th>Evaluations</th><th>Exports</th><th>Last edited</th></tr></thead><tbody>{data.workspaces.map(item => <tr key={item.id}><td><strong>{item.title}</strong><small>ID {item.id.slice(0, 8)} · owner {item.ownerId.slice(0, 8)}</small></td><td>{item.revision}</td><td>{item.scenes} / {item.plannedShots}</td><td>{item.storyboards} / {item.videos}</td><td>{item.evaluations}</td><td>{item.exports}</td><td>{when(item.updatedAt)}</td></tr>)}</tbody></table></div></section> : null}
  </main>;
}

function RequestTable({ filter, title = "Request detail" }: { filter: "all" | "generation" | "failures"; title?: string }) {
  return <AdminRequestHistory key={filter} filter={filter} title={title} renderRows={(rows, details) => <>
    <div className="admin-table-wrap"><table>
      <thead><tr><th>Request</th><th>Status</th><th>Provider</th><th>Latency</th><th>Usage</th><th>Created</th></tr></thead>
      <tbody>{rows.map(item => <tr key={`${item.workspaceId}:${item.target}:${item.id}`}>
        <td><strong>{item.workspaceTitle}</strong><small>{item.target} · {item.kind} · {item.id.slice(0, 8)}</small>{item.error ? <em title={item.error}>{item.error}</em> : null}{details(item)}</td>
        <td><span className={`admin-status is-${item.status}`}>{item.status}</span><small>{item.phase} · attempt {item.attempts}</small></td>
        <td>{item.provider ?? "Unreported"}</td>
        <td>{duration(item.latencyMs)}{item.executionSeconds !== null ? <small>{item.executionSeconds.toFixed(1)} s provider execution</small> : null}</td>
        <td><RequestCost item={item} /><small>{item.totalTokens === null ? "Tokens unreported" : `${number.format(item.totalTokens)} tokens`}</small></td>
        <td>{when(item.createdAt)}</td>
      </tr>)}{!rows.length ? <tr><td colSpan={6} className="admin-empty">No matching requests.</td></tr> : null}</tbody>
    </table></div>
  </>} />;
}

function RequestCost({ item }: { item: AdminOverview["requests"][number] }) {
  if (item.costUsd !== null) return <span>{money.format(item.costUsd)} reported</span>;
  const estimate = item.costEstimate;
  if (!estimate) return <span>Cost unavailable</span>;
  const partial = estimate.startupSeconds === null || estimate.idleSeconds === null || estimate.otherUsd === null;
  return <details><summary>{money.format(estimate.costUsd)} {partial ? "partial estimate" : "estimated"} ({(estimate.costUsd * 100).toFixed(2)} cents)</summary>
    <small>Execution: {estimate.executionSeconds.toFixed(1)} s, {money.format(estimate.executionUsd)}</small>
    <small>Startup: {estimate.startupSeconds === null ? "unavailable" : `${estimate.startupSeconds.toFixed(1)} s, ${money.format(estimate.startupUsd!)}`}</small>
    <small>Idle: {estimate.idleSeconds === null ? "unavailable" : `${estimate.idleSeconds.toFixed(1)} s, ${money.format(estimate.idleUsd!)}`} {estimate.idleBasis === "configured-window" ? "(provisional tail)" : estimate.idleBasis === "observed" ? "(observed)" : ""}</small>
    <small>{estimate.allocatedSeconds.toFixed(1)} allocated seconds × {rateMoney.format(estimate.usdPerSecond)} per second</small>
    <small>Other charges: {estimate.otherUsd === null ? estimate.otherCostSource === "invalid-configuration" ? "invalid allocation setting" : "unavailable" : `${money.format(estimate.otherUsd)} configured allocation`}</small>
    <small>{estimate.gpu}, {estimate.cpuCores} CPU cores, {estimate.memoryGib} GiB RAM</small>
    <small>GPU {money.format(estimate.gpuUsd)}, CPU {money.format(estimate.cpuUsd)}, memory {money.format(estimate.memoryUsd)}</small>
    <small>{estimate.resourceSource === "provider" ? "Provider-reported allocation" : "Assumed deployment defaults"}. {estimate.rateVersion}</small>
  </details>;
}
