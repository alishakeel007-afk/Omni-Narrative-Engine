"use client";

import { useEffect, useRef, useState } from "react";
import type { AdminRequestPage } from "@/lib/admin/collection";
import type { AdminRequestRow } from "@/lib/admin/types";

export function AdminRequestHistory({ filter, renderRows, title }: {
  filter: "all" | "generation" | "failures";
  renderRows: (rows: AdminRequestRow[], details: (row: AdminRequestRow) => React.ReactNode) => React.ReactNode;
  title: string;
}) {
  const [data, setData] = useState<AdminRequestPage | null>(null);
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [detail, setDetail] = useState<{ id: string; loading: boolean; value?: Record<string, unknown>; error?: string } | null>(null);
  const detailRequest = useRef<AbortController | null>(null);
  useEffect(() => () => { detailRequest.current?.abort(); detailRequest.current = null; }, []);
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setLoading(true); setError(""); setDetail(null); detailRequest.current?.abort(); detailRequest.current = null;
    const timeout = setTimeout(() => controller.abort(), 40_000);
    fetch(`/api/admin/requests?page=${page}&filter=${filter}&q=${encodeURIComponent(search)}`, { cache: "no-store", signal: controller.signal })
      .then(async response => { const result = await response.json(); if (!response.ok) throw new Error(result.error || "History could not be loaded."); if (!controller.signal.aborted) setData(result); })
      .catch(failure => { if (active) setError(controller.signal.aborted ? "History took too long to load. Try again." : failure instanceof Error ? failure.message : "History could not be loaded."); })
      .finally(() => { clearTimeout(timeout); if (active) setLoading(false); });
    return () => { active = false; clearTimeout(timeout); controller.abort(); };
  }, [page, search, filter, retry]);

  async function openDetail(id: string) {
    if (detail?.id === id && !detail.error) { setDetail(null); return; }
    detailRequest.current?.abort();
    const controller = new AbortController(); detailRequest.current = controller;
    const timer = setTimeout(() => controller.abort(), 40_000);
    setDetail({ id, loading: true });
    try {
      const response = await fetch(`/api/admin/requests?id=${encodeURIComponent(id)}`, { cache: "no-store", signal: controller.signal });
      const value = await response.json();
      if (!response.ok) throw new Error(value.error || "Details could not be loaded.");
      if (detailRequest.current === controller) setDetail({ id, loading: false, value });
    } catch (failure) {
      if (detailRequest.current === controller) setDetail({ id, loading: false, error: controller.signal.aborted ? "Details took too long. Try again." : failure instanceof Error ? failure.message : "Details unavailable." });
    } finally { clearTimeout(timer); }
  }
  return <section className="admin-panel admin-table-panel" aria-busy={loading}>
    <header><div><p className="admin-kicker">Operation history</p><h3>{title}</h3></div>
      <form onSubmit={event => { event.preventDefault(); setPage(1); setSearch(query.trim()); setRetry(value => value + 1); }}>
        <label><span className="sr-only">Filter requests</span><input value={query} maxLength={200} onChange={event => setQuery(event.target.value)} placeholder="Workspace, status or provider" /></label><button type="submit">Search</button>
      </form>
    </header>
    {loading ? <p role="status">Loading request history...</p> : null}
    {error ? <p className="admin-error" role="alert">{error} <button type="button" onClick={() => setRetry(value => value + 1)}>Retry history</button></p> : null}
    {!loading && !error && data ? <>
      {renderRows(data.rows, row => <div className="admin-history-details">
        <button type="button" aria-expanded={detail?.id === row.id} onClick={() => void openDetail(row.id)}>{detail?.id === row.id ? "Close" : "View"} details: {row.workspaceTitle}, {row.target}, {row.id.slice(0, 8)}</button>
        {detail?.id === row.id ? <div>{detail.loading ? <p role="status">Loading details...</p> : detail.error ? <p role="alert">{detail.error} <button type="button" onClick={() => void openDetail(row.id)}>Retry details</button></p> : <dl>{Object.entries(detail.value ?? {}).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value === null ? "Not recorded" : typeof value === "object" ? JSON.stringify(value, null, 2) : String(value)}</dd></div>)}</dl>}</div> : null}
      </div>)}
      <div className="admin-pagination"><button type="button" disabled={page === 1} onClick={() => setPage(value => value - 1)}>Previous requests</button><span>Page {data.page} · 25 per page · Updated {new Date(data.generatedAt).toLocaleTimeString()}</span><button type="button" disabled={!data.hasMore} onClick={() => setPage(value => value + 1)}>Next requests</button><button type="button" onClick={() => setRetry(value => value + 1)}>Refresh history</button></div>
    </> : null}
  </section>;
}
