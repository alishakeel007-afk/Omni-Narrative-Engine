"use client";

import { useEffect, useRef, useState } from "react";
import type { AdminUserList, AdminUserRow } from "@/lib/admin/account-contract";

type DeletionResult = { userId: string; deleted: boolean; error?: string };
const allowance = (value: number | null) => value === null ? "Unlimited" : String(value);
const fields = [["dailyVideos", "Videos per day"], ["dailyImages", "Images per day"], ["dailyStories", "Stories per day"], ["maxProjects", "Saved projects"]] as const;

async function directory(page: number, signal?: AbortSignal): Promise<AdminUserList> {
  const response = await fetch(`/api/admin/users?page=${page}`, { cache: "no-store", signal: signal ?? AbortSignal.timeout(25000) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Users could not be loaded.");
  return result;
}
async function mutate(body: unknown) {
  const response = await fetch("/api/admin/users", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(180000) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "The account change could not be confirmed. Refresh before trying again.");
  return result;
}

export function AdminUsersPanel() {
  const [data, setData] = useState<AdminUserList | null>(null);
  const [page, setPage] = useState(1);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<AdminUserRow[]>([]);
  const [editing, setEditing] = useState<AdminUserRow | null>(null);
  const [deleting, setDeleting] = useState<AdminUserRow[] | null>(null);
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [results, setResults] = useState<DeletionResult[]>([]);
  const active = useRef(false);
  const modal = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError(""); setSelected([]);
    directory(page, controller.signal).then(setData).catch(error => { if (!controller.signal.aborted) { setError(error.message); setData(null); } }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [page, reload]);
  useEffect(() => { if (editing || deleting) modal.current?.showModal(); else modal.current?.close(); }, [editing, deleting]);
  const close = () => { if (!active.current) { setEditing(null); setDeleting(null); setConfirmation(""); } };

  const save = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editing || active.current) return;
    const form = new FormData(event.currentTarget);
    const policy = { blocked: form.get("blocked") === "on", ...Object.fromEntries(fields.map(([key]) => [key, form.get(key) === "" ? null : Number(form.get(key))])) };
    active.current = true; setBusy(true); setError(""); setMessage("");
    try {
      const result = await mutate({ action: "update", userId: editing.id, version: editing.version, name: form.get("name"), policy });
      setMessage(result.message); setEditing(null); setReload(value => value + 1);
    } catch (error) { setError(error instanceof Error ? error.message : "The account could not be updated."); }
    finally { active.current = false; setBusy(false); }
  };
  const deleteUsers = async () => {
    if (!deleting || confirmation !== "DELETE SELECTED USERS" || active.current) return;
    const targets = [...deleting];
    active.current = true; setBusy(true); setError(""); setResults([]);
    const outcomes: DeletionResult[] = [];
    try {
      for (let offset = 0; offset < targets.length; offset += 5) {
        const result = await mutate({ action: "delete", userIds: targets.slice(offset, offset + 5).map(user => user.id), confirmation });
        outcomes.push(...result.results); setResults([...outcomes]);
        setMessage(`Processed ${outcomes.length} of ${targets.length} accounts.`);
      }
      setMessage(`${outcomes.filter(item => item.deleted).length} accounts removed. Stories and media are retained.`);
      setDeleting(null); setSelected([]); setReload(value => value + 1);
    } catch (error) { setError(error instanceof Error ? error.message : "Deletion could not be confirmed. Refresh and review the results."); setDeleting(null); setReload(value => value + 1); }
    finally { active.current = false; setBusy(false); setConfirmation(""); }
  };
  const selectEveryone = async () => {
    if (active.current) return;
    active.current = true; setBusy(true); setError("");
    try {
      const users: AdminUserRow[] = [];
      for (let index = 1; index <= 200; index++) {
        const chunk = await directory(index);
        users.push(...chunk.users.filter(user => !user.protected && !user.deleted));
        if (!chunk.hasMore) { setSelected(users); setMessage(`${users.length} accounts selected across the directory.`); return; }
      }
      throw new Error("The directory exceeds 10,000 accounts. Select accounts by page.");
    } catch (error) { setError(error instanceof Error ? error.message : "The directory could not be selected."); }
    finally { active.current = false; setBusy(false); }
  };
  const rows = data?.users.filter(user => `${user.email} ${user.name}`.toLowerCase().includes(query.toLowerCase())) ?? [];

  return <section className="admin-panel admin-users" aria-labelledby="admin-users-title">
    <header><div><h2 id="admin-users-title">Users</h2><p className="admin-muted">Manage access and generation allowances. Daily limits reset at midnight UTC.</p></div><button type="button" disabled={loading || busy} onClick={() => setReload(value => value + 1)}>Refresh users</button></header>
    {error && <p role="alert" className="admin-error">{error}</p>}
    {message && <p role="status" className="admin-feedback">{message}</p>}
    {data && !data.controlsEnabled && <p className="admin-notice">Account controls need setup. Apply the account-controls database migration and enable STUDIO_ACCOUNT_CONTROLS_ENABLED on the web server and worker. Editing is disabled until then.</p>}
    <div className="admin-user-toolbar"><label>Find users on this page<input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Name or email" /></label><div className="admin-user-actions"><button type="button" disabled={!data?.controlsEnabled || busy || loading} onClick={() => setSelected(rows.filter(user => !user.protected && !user.deleted))}>Select this page</button><button type="button" disabled={!data?.controlsEnabled || busy || loading} onClick={() => void selectEveryone()}>Select all users</button><button type="button" className="admin-danger" disabled={!data?.controlsEnabled || !selected.length || busy} onClick={() => { setDeleting(selected); setConfirmation(""); }}>Delete selected ({selected.length})</button></div></div>
    {loading ? <p role="status" className="admin-empty">Loading users...</p> : !data ? <p className="admin-empty">The user directory is unavailable. Use Refresh users to try again.</p> : <>
      <p className="admin-table-hint">Scroll across the table to see limits and account actions.</p>
      <div className="admin-table-wrap" role="region" aria-label="User accounts" tabIndex={0}><table className="admin-users-table"><thead><tr><th>Select</th><th>User</th><th>Access</th><th>Today</th><th>Allowances</th><th>Projects</th><th>Actions</th></tr></thead><tbody>{rows.map(user => <tr key={user.id}>
        <td><input aria-label={`Select ${user.email}`} type="checkbox" disabled={user.protected || user.deleted || busy || !data.controlsEnabled} checked={selected.some(item => item.id === user.id)} onChange={event => setSelected(value => event.target.checked ? [...value.filter(item => item.id !== user.id), user] : value.filter(item => item.id !== user.id))} /></td>
        <td><strong>{user.name}</strong><small>{user.email}</small><details><summary>Account details</summary><small>ID: {user.id}</small><small>Joined: {new Date(user.createdAt).toLocaleDateString()}</small><small>Last sign-in: {user.lastSignInAt ? new Date(user.lastSignInAt).toLocaleString() : "Never"}</small></details></td>
        <td><span className="admin-status">{user.deleted ? "Removed" : user.protected ? "Administrator" : user.blocked ? "Blocked" : "Active"}</span></td>
        <td>{data.controlsEnabled ? <><span>{user.today.videos} videos</span><small>{user.today.images} images</small><small>{user.today.stories} stories</small></> : <span>Not tracked</span>}</td>
        <td><span>{allowance(user.dailyVideos)} videos</span><small>{allowance(user.dailyImages)} images</small><small>{allowance(user.dailyStories)} stories</small></td>
        <td>{user.projects}<small>Limit: {allowance(user.maxProjects)}</small></td>
        <td><button type="button" disabled={user.protected || user.deleted || busy || !data.controlsEnabled} onClick={() => { setError(""); setEditing(user); }}>Edit account</button></td>
      </tr>)}{!rows.length && <tr><td colSpan={7} className="admin-empty">No users found on this page.</td></tr>}</tbody></table></div>
      <div className="admin-pagination"><button type="button" disabled={page <= 1 || busy} onClick={() => setPage(value => value - 1)}>Previous</button><span>Page {page}</span><button type="button" disabled={!data.hasMore || busy} onClick={() => setPage(value => value + 1)}>Next</button></div>
    </>}
    {!!results.length && <details className="admin-delete-results" open={results.some(item => !item.deleted)}><summary>Deletion results</summary><ul>{results.map(item => <li key={item.userId}>{item.userId}: {item.deleted ? "Removed" : item.error}</li>)}</ul></details>}
    <dialog ref={modal} className="admin-dialog" onCancel={event => { event.preventDefault(); close(); }}>
      {editing && <form onSubmit={event => void save(event)}><header><h2>Edit account</h2><button type="button" aria-label="Close account editor" disabled={busy} onClick={close}>Close</button></header><p className="admin-muted">{editing.email}</p>{error && <p role="alert" className="admin-error">{error}</p>}<label>Display name<input name="name" defaultValue={editing.name} required maxLength={100} disabled={busy} /></label><label className="admin-checkbox"><input type="checkbox" name="blocked" defaultChecked={editing.blocked} disabled={busy} />Block access to the studio</label><p className="admin-muted">Blocked accounts cannot use the studio or start new jobs. Accepted provider jobs can finish so their results are preserved.</p><div className="admin-policy-fields">{fields.map(([key, label]) => <label key={key}>{label}<input type="number" name={key} defaultValue={editing[key] ?? ""} min={0} max={100000} step={1} placeholder="Unlimited" disabled={busy} /></label>)}</div><p className="admin-muted">Leave a limit blank for unlimited access. Set it to 0 to disable that activity. Submitted requests count even if the provider fails.</p><footer><button type="button" disabled={busy} onClick={close}>Cancel</button><button className="admin-primary" type="submit" disabled={busy}>{busy ? "Saving..." : "Save account"}</button></footer></form>}
      {deleting && <div><header><h2>Delete {deleting.length} accounts?</h2><button type="button" disabled={busy} onClick={close}>Cancel</button></header><p>Selected users will lose access. Their stories and media will remain in the project inventory. Administrator accounts are protected.</p><details><summary>Review selected accounts</summary><ul>{deleting.map(user => <li key={user.id}>{user.email}</li>)}</ul></details><label>Type DELETE SELECTED USERS to continue<input autoComplete="off" value={confirmation} disabled={busy} onChange={event => setConfirmation(event.target.value)} /></label><footer><button type="button" disabled={busy} onClick={close}>Keep accounts</button><button type="button" className="admin-danger" disabled={confirmation !== "DELETE SELECTED USERS" || busy} onClick={() => void deleteUsers()}>{busy ? "Deleting accounts..." : "Delete accounts"}</button></footer></div>}
    </dialog>
  </section>;
}
