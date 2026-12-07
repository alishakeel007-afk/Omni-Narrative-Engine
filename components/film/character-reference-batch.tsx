"use client";

import { characterAppearanceText } from "@/lib/film/character-details";
import { useEffect, useRef, useState } from "react";
import type { StudioState } from "@/types/studio";
import { portraitReadyForReview } from "@/lib/film/portrait-readiness";
import { latestRecoverablePortrait } from "@/lib/film/portrait-recovery";
import { BatchDialog } from "./film-production-batch";
import { characterVisualRole } from "@/lib/film/planned-shots";

type Props = { projectId: string; state: StudioState; onAction: (body: Record<string, unknown>) => Promise<boolean>; onUpload: (form: FormData) => Promise<string | null>; onState?: (state: StudioState) => void };
export function CharacterReferenceBatch({ projectId, state, onAction, onUpload, onState }: Props) {
  const [selected, setSelected] = useState<string[]>([]); const [status, setStatus] = useState<Record<string,string>>({});
  const [dialog, setDialog] = useState<"generate"|"approve"|"lock"|null>(null); const [resolveId,setResolveId]=useState<string|null>(null); const [overrides,setOverrides]=useState<string[]>([]); const [busy,setBusy] = useState(false); const guard = useRef(false); const mounted=useRef(true); const [pendingIds,setPendingIds]=useState<string[]>([]);
  useEffect(()=>{mounted.current=true;setPendingIds(state.characters.filter(c=>sessionStorage.getItem(`portrait-batch:${projectId}:${c.id}`)).map(c=>c.id));return()=>{mounted.current=false;};},[projectId]);
  const unresolved = (id: string) => !state.messages.some(m => m.portraitCharacterId === id && portraitReadyForReview(m)) && state.messages.some(m => m.portraitCharacterId === id && !portraitReadyForReview(m));
  const eligible = state.characters.filter(c => !c.referenceId && characterAppearanceText(c).trim().length >= 10 && (!unresolved(c.id) || overrides.includes(c.id)) && !state.messages.some(m => m.portraitCharacterId === c.id && m.image?.status === "complete" && m.image.url));
  const available = eligible.filter(c=>!pendingIds.includes(c.id));
  const requested = selected.length ? available.filter(c => selected.includes(c.id)) : available.filter(c => characterVisualRole(state, c.id) !== "offscreen");
  const reviewable = state.characters.filter(c => selected.includes(c.id) && !c.referenceId && (c.references?.length ?? 0) < 6 && state.messages.some(m => m.portraitCharacterId === c.id && portraitReadyForReview(m)));
  const lockable = state.characters.filter(c => selected.includes(c.id) && c.referenceId && !c.locked);
  const key = (id: string) => `portrait-batch:${projectId}:${id}`;
  const latest = async (): Promise<StudioState> => { const response = await fetch(`/api/studio/${encodeURIComponent(projectId)}`, {cache:"no-store"}); if (!response.ok) throw new Error("Could not refresh the workspace. Stop and check its status."); const current = (await response.json()).state as StudioState; onState?.(current); return current; };
  const run = async () => {
    if (!dialog || guard.current) return; guard.current=true; setBusy(true);
    try {
      if (dialog === "generate") for (const [index, character] of requested.entries()) {
        const stopRemaining = () => setStatus(previous => { const next = { ...previous }; for (const item of requested.slice(index + 1)) if (!sessionStorage.getItem(key(item.id))) next[item.id] = "Not submitted: batch stopped before this character."; return next; });
        if (!mounted.current) break;
        let currentBefore: StudioState;
        try { currentBefore=await latest(); } catch { setStatus(x=>({...x,[character.id]:"Could not check the workspace. Batch stopped before submission."})); stopRemaining(); break; }
        const beforePerson=currentBefore.characters.find(c=>c.id===character.id);
        if (!beforePerson || beforePerson.referenceId || beforePerson.appearance !== character.appearance || currentBefore.messages.some(m=>m.portraitCharacterId===character.id && m.image?.status === "complete" && m.image.url)) { setStatus(x=>({...x,[character.id]:"Character or reference changed. Skipped; review the latest workspace."})); continue; }
        if (!overrides.includes(character.id) && currentBefore.messages.some(m=>m.portraitCharacterId===character.id && (!m.image || m.image.status !== "complete" || !m.image.url))) { setStatus(x=>({...x,[character.id]:"A previous request needs review before another submission."})); continue; }
        const previous = sessionStorage.getItem(key(character.id));
        if (previous) { setStatus(x => ({...x,[character.id]:"Previous request needs review. Check the portrait and provider before starting another."})); continue; }
        const requestId = crypto.randomUUID(); setOverrides(ids=>ids.filter(id=>id!==character.id)); sessionStorage.setItem(key(character.id),requestId); setPendingIds(ids=>[...ids,character.id]); setStatus(x=>({...x,[character.id]:"Generating..."}));
        try {
          const response=await fetch(`/api/studio/${encodeURIComponent(projectId)}`, {method:"POST",headers:{"Content-Type":"application/json"},signal:AbortSignal.timeout(300000),body:JSON.stringify({action:"generatePortrait",characterId:character.id,requestId,expectedRevision:currentBefore.revision})});
          const result=await response.json(); if (result.state) onState?.(result.state as StudioState);
          if (!response.ok || result.error) {
            if(result.portraitSubmission === "not_submitted") { sessionStorage.removeItem(key(character.id));setPendingIds(ids=>ids.filter(id=>id!==character.id));setStatus(x=>({...x,[character.id]:`Not submitted. ${result.error || "Check the project and try again."}`})); }
            else setStatus(x=>({...x,[character.id]:`${result.error || "Request outcome unknown."} Check before retrying; the batch stopped.`}));
            stopRemaining(); break;
          }
        } catch { setStatus(x=>({...x,[character.id]:"Request outcome unknown. Batch stopped; check before retrying."})); stopRemaining(); break; }
        try { const current=await latest(); const message=current.messages.find(m=>m.requestId===requestId && m.portraitCharacterId===character.id); const ready=!!message && portraitReadyForReview(message); console.info("[studio-portrait-ui]", JSON.stringify({event:"result_recognized",outcome:ready?"ready":message?.imageError?"failed":"unconfirmed"})); if (ready) { sessionStorage.removeItem(key(character.id)); setPendingIds(ids=>ids.filter(id=>id!==character.id)); setStatus(x=>({...x,[character.id]:"Ready for review"})); } else { setStatus(x=>({...x,[character.id]:message?.imageError || (message?.image ? "Portrait storage is not confirmed. Batch stopped; check its status before continuing." : "Outcome not confirmed. Batch stopped; check before retrying.")})); stopRemaining(); break; } }
        catch { setStatus(x=>({...x,[character.id]:"Could not verify the result. Batch stopped; check before retrying."})); stopRemaining(); break; }
      }
      else if (dialog === "lock") for (const character of lockable) {
        if (!mounted.current) break;
        try { const current=await latest(); const person=current.characters.find(c=>c.id===character.id); if (!person?.referenceId) throw new Error("Reference is no longer available."); const ok=await onAction({action:"character",characterId:person.id,name:person.name,appearance:person.appearance,locked:true,expectedRevision:current.revision}); if (!ok) throw new Error("Lock failed. Refresh and review this character."); setStatus(x=>({...x,[character.id]:"Identity locked"})); }
        catch(e) { setStatus(x=>({...x,[character.id]:e instanceof Error?e.message:"Lock failed."})); }
      }
      else for (const character of reviewable) {
        if (!mounted.current) break;
        setStatus(x=>({...x,[character.id]:"Approving..."}));
        try {
          const current=await latest(); const person=current.characters.find(c=>c.id===character.id); const message=current.messages.filter(m=>m.portraitCharacterId===character.id && portraitReadyForReview(m)).at(-1);
          if (!person || person.referenceId || !message?.image?.url || (person.references?.length ?? 0)>=6) throw new Error("Reference changed or is unavailable; review this character.");
          const form=new FormData();
          if (message.image.stored) form.set("portraitMessageId",message.id);
          else { let response: Response; try { response=await fetch(message.image.url); } catch { throw new Error("The legacy portrait could not be reached. Check your connection before approval."); } if (!response.ok) throw new Error("The legacy portrait could not be loaded for approval."); const blob=await response.blob(); form.set("file",new File([blob],"approved-portrait.png",{type:blob.type || "image/png"})); }
          form.set("characterId",person.id);form.set("name",person.name);form.set("view","Approved generated portrait");form.set("skipAnalysis","true");form.set("expectedRevision",String(current.revision));
          const problem=await onUpload(form); if(problem) throw new Error(problem);
          const saved=await latest(); const updated=saved.characters.find(c=>c.id===person.id); if (!updated?.referenceId) throw new Error("Approval was not confirmed. Review the character before locking.");
          const ok=await onAction({action:"character",characterId:updated.id,name:updated.name,appearance:updated.appearance,locked:true,expectedRevision:saved.revision}); if(!ok) throw new Error("Reference approved, but identity could not be locked. Review and lock it manually.");
          setStatus(x=>({...x,[character.id]:"Approved and locked"}));
        } catch(e) {setStatus(x=>({...x,[character.id]:e instanceof Error?e.message:"Approval failed."}));}
      }
    } finally {setBusy(false);guard.current=false;setDialog(null);}
  };
  const check = async (id:string) => {const requestId=sessionStorage.getItem(key(id)); if(!requestId)return; try {const current=await latest();const message=current.messages.find(m=>m.requestId===requestId && m.portraitCharacterId===id);if(message && portraitReadyForReview(message)){sessionStorage.removeItem(key(id));setPendingIds(ids=>ids.filter(item=>item!==id));setStatus(x=>({...x,[id]:"Ready for review"}));}else setStatus(x=>({...x,[id]:message?.imageError || "Still unconfirmed. Check provider history; do not start another request without reviewing possible charges."}));}catch{setStatus(x=>({...x,[id]:"Could not check the workspace."}));}};
  const recover = async (id:string) => { setBusy(true); try { const current=await latest(); if(current.messages.some(message=>message.portraitCharacterId===id && portraitReadyForReview(message))) { setStatus(x=>({...x,[id]:"Portrait already stored and ready for review."})); return; } const candidate=latestRecoverablePortrait(current.messages,id); const requestId=candidate?.requestId; if(!requestId) throw new Error("No unfinished portrait request was found in this project. Check existing portraits and provider history."); const ok=await onAction({action:"recoverPortrait",characterId:id,requestId,expectedRevision:current.revision}); if(!ok) throw new Error("Recovery was not confirmed. Check the project error and provider history before making another request."); const saved=await latest(); const message=saved.messages.find(item=>item.requestId===requestId && item.portraitCharacterId===id); if(!message || !portraitReadyForReview(message)) throw new Error("Recovery was not confirmed. Check the project before retrying."); if(sessionStorage.getItem(key(id))===requestId){sessionStorage.removeItem(key(id));setPendingIds(ids=>ids.filter(item=>item!==id));}setStatus(x=>({...x,[id]:"Recovered portrait ready for review"})); } catch(error) { setStatus(x=>({...x,[id]:error instanceof Error?error.message:"Recovery could not be confirmed."})); } finally { setBusy(false); } };
  return <section className="rounded-xl border border-[var(--line)] p-3 mt-3"><h4 className="font-semibold">Prepare character references</h4><p className="film-help">Choose characters, or leave all unchecked to generate for eligible visible or unclassified characters. Off-screen-only characters are optional and can be selected explicitly. Portraits use provider credits and require review.</p>
    {state.characters.map(c=>{const pending=pendingIds.includes(c.id);const ready=state.messages.some(m=>m.portraitCharacterId===c.id && portraitReadyForReview(m));const hasRequest=!ready && (pending || state.messages.some(m=>m.portraitCharacterId===c.id && m.requestId && !m.image?.stored));return <div key={c.id} className="mt-2 rounded-lg border border-[var(--line)] p-3"><label className="font-medium"><input type="checkbox" checked={selected.includes(c.id)} disabled={busy} onChange={()=>setSelected(current=>current.includes(c.id)?current.filter(id=>id!==c.id):[...current,c.id])}/> {c.name}</label><p className="film-help">{(ready && !c.referenceId ? "Portrait ready for review" : status[c.id]) || (c.referenceId?"Reference selected":state.messages.some(m=>m.portraitCharacterId===c.id&&portraitReadyForReview(m))?"Portrait ready for review":pending || unresolved(c.id)?"Previous request needs checking":c.appearance.trim().length<10?"Add an appearance description":characterVisualRole(state,c.id)==="offscreen"?"Off-screen only; optional":"Eligible")}</p><div className="flex flex-wrap gap-2 mt-2">{pending && <button type="button" className="guest-pill" disabled={busy} onClick={()=>void check(c.id)}>Check previous request</button>}{hasRequest && <button type="button" className="guest-pill" disabled={busy} onClick={()=>void recover(c.id)}>Check and recover retained output</button>}{(pending || unresolved(c.id)) && !overrides.includes(c.id) && <button type="button" className="film-text-button" disabled={busy} onClick={()=>setResolveId(c.id)}>Review new request</button>}</div></div>})}
    <div className="flex flex-wrap gap-2 mt-3"><button type="button" className="guest-pill" disabled={busy || !requested.length} onClick={()=>setDialog("generate")}>Generate missing character references ({requested.length})</button><button type="button" className="guest-pill" disabled={busy || !reviewable.length} onClick={()=>setDialog("approve")}>Review and approve selected ({reviewable.length})</button><button type="button" className="guest-pill" disabled={busy || !lockable.length} onClick={()=>setDialog("lock")}>Lock selected references ({lockable.length})</button></div>
    {reviewable.map(c=>{const image=state.messages.filter(m=>m.portraitCharacterId===c.id&&portraitReadyForReview(m)).at(-1)?.image;return image?.url?<img key={c.id} src={image.url} alt={`Portrait for ${c.name}`} className="inline-block h-24 w-24 rounded object-cover m-2"/>:null})}
    {resolveId && <BatchDialog label="Review uncertain portrait" close={()=>setResolveId(null)}><h3>Review previous portrait request</h3><p>Check the provider and project history first. The earlier request may already have been charged or may still complete. Allowing a new request can cause another charge.</p><div className="flex gap-2 mt-3"><button type="button" onClick={()=>setResolveId(null)}>Cancel</button><button type="button" className="guest-pill" onClick={()=>{sessionStorage.removeItem(key(resolveId));setPendingIds(ids=>ids.filter(id=>id!==resolveId));setOverrides(ids=>[...ids,resolveId]);setStatus(x=>({...x,[resolveId]:"New request allowed after review"}));setResolveId(null);}}>I reviewed it; allow new request</button></div></BatchDialog>}
    {dialog && <BatchDialog label="Confirm character references" close={()=>{if(!busy)setDialog(null)}}><h3>{dialog==="generate"?"Confirm portrait generation":dialog==="lock"?"Confirm identity locking":"Confirm reviewed references"}</h3><p>{dialog==="generate"?`${requested.length} portrait requests may incur provider charges. The batch stops if a result is uncertain; leaving this page stops any remaining requests.`:dialog==="lock"?`Lock ${lockable.length} selected identities using their existing references.`:`Approve and lock ${reviewable.length} selected portraits after reviewing them. Existing references are preserved.`}</p><div className="flex gap-2 mt-3"><button type="button" disabled={busy} onClick={()=>setDialog(null)}>Cancel</button><button type="button" className="decision-next" disabled={busy} onClick={()=>void run()}>{busy?"Working...":"Confirm"}</button></div></BatchDialog>}
  </section>;
}
