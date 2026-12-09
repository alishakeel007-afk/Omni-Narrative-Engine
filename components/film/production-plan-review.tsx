"use client";
import { useEffect, useState } from "react";
import { studioFetch } from "@/lib/auth/studio-fetch";
import { runtimePlanSummary } from "@/lib/film/runtime-plan";
import type { ProductionPlan } from "@/lib/film/production-plan";
import type { StudioState } from "@/types/studio";
import { VisualRepairReview } from "./visual-repair-review";

type Preview={summary:{planned:number;target?:number};scenes:{id:string;title:string;dialogues:{id?:string;character:string;text:string}[];shots:{id:string;expectedSeconds:number;visualAction:string;startingFrame?:string;camera:string;purpose?:string;characterIds:string[];dialogueIds:string[]}[]}[]};
export function ProductionPlanReview({projectId,state,onState}:{projectId:string;state:StudioState;onState:(state:StudioState)=>void}) {
  const summary=runtimePlanSummary(state);
  const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState("");
  const [plan,setPlan]=useState<ProductionPlan>(),[preview,setPreview]=useState<Preview>(),[reviewed,setReviewed]=useState(false);
  const [target,setTarget]=useState(state.storyPlan?.targetSeconds??150);
  useEffect(()=>{setPlan(undefined);setPreview(undefined);setReviewed(false);},[state.revision]);
  const send=async(action:"preview"|"apply",value:ProductionPlan)=>{
    const response=await studioFetch(`/api/studio/${encodeURIComponent(projectId)}/production-plan`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,plan:value})});
    const data=await response.json();if(!response.ok)throw new Error(data.error||"The production plan could not be verified.");return data;
  };
  return <section aria-label="Film duration review" className="rounded-xl border border-[var(--line)] p-4 space-y-3">
    <p role={summary.significant?"status":undefined}>{summary.notice || `Film plan: ${summary.planned.toFixed(1)}s${summary.target?` · requested target ${summary.target}s`:" · no target selected"}.`}</p>
    <p className="film-help">Planned narrative time is an estimate. Provider request length, measured footage and the edited timeline are separate. Scene count does not determine film duration.</p>
    {state.scenes.some(scene=>scene.plannedShots?.length) && <VisualRepairReview projectId={projectId} state={state} onState={onState}/>}
    <button type="button" className="guest-pill" aria-expanded={open} onClick={()=>setOpen(value=>!value)}>Review or expand duration plan</button>
    {open && <div className="space-y-3"><p>Prepare a text-only proposal or load an existing production-plan JSON. Loading and reviewing a file makes no AI requests. Existing dialogue, character identities and media are preserved. New coverage may require more paid generations later, with your approval.</p>
      <label className="block">Proposed target (seconds)<input aria-label="Proposed target seconds" type="number" min={1} max={180} value={target} onChange={event=>setTarget(event.target.valueAsNumber)}/></label>
      <button type="button" className="guest-pill" disabled={busy||!Number.isFinite(target)||target<1||target>180} onClick={async()=>{
        if(!window.confirm("Prepare one text-only planning proposal? This contacts the configured AI provider and may incur charges. No story or media changes are applied until you review and apply the proposal."))return;
        setBusy(true);setError("");setPlan(undefined);setPreview(undefined);setReviewed(false);
        try{const response=await studioFetch(`/api/studio/${encodeURIComponent(projectId)}/production-plan`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"prepare",expectedRevision:state.revision,targetSeconds:target})});const data=await response.json();if(!response.ok)throw new Error(data.error||"The proposal could not be prepared.");setPlan(data.plan);setPreview(data);}catch(reason){setError(reason instanceof Error?reason.message:"Planning failed.");}finally{setBusy(false);}
      }}>Prepare expanded coverage proposal (AI)</button>
      <label className="block">Load proposed shot plan<input aria-label="Load proposed shot plan" type="file" accept="application/json,.json" disabled={busy} onChange={async event=>{
        const file=event.target.files?.[0];if(!file)return;setError("");setPreview(undefined);setPlan(undefined);setReviewed(false);setBusy(true);
        try{if(file.size>512*1024)throw new Error("Choose a plan smaller than 512 KiB.");const value=JSON.parse(await file.text()) as ProductionPlan;const data=await send("preview",value);setPlan(value);setPreview(data);}catch(reason){setError(reason instanceof Error?reason.message:"The plan could not be read.");}finally{setBusy(false);event.target.value="";}
      }}/></label>
      {preview && <div><strong>{preview.summary.planned.toFixed(1)}s proposed · target {preview.summary.target}s · {preview.scenes.reduce((sum,scene)=>sum+scene.shots.length,0)} shots</strong>
        {preview.scenes.map(scene=><details key={scene.id}><summary>{scene.title} · {scene.shots.reduce((sum,shot)=>sum+shot.expectedSeconds,0)}s</summary><ol>{scene.shots.map(shot=><li key={shot.id} className="py-2"><strong>{shot.expectedSeconds}s · {shot.camera}</strong><p>{shot.visualAction}</p><p className="film-help">Opening: {shot.startingFrame} · Purpose: {shot.purpose} · Visible: {shot.characterIds.map(id=>state.characters.find(c=>c.id===id)?.name||id).join(", ")||"Environment / object only"}</p>{scene.dialogues.filter(line=>line.id&&shot.dialogueIds.includes(line.id)).map(line=><p key={line.id}>{line.character}: {line.text}</p>)}</li>)}</ol></details>)}
        <label className="block"><input type="checkbox" checked={reviewed} onChange={event=>setReviewed(event.target.checked)}/> I reviewed the complete proposal, added dialogue and target change.</label>
        <button type="button" className="decision-next" disabled={!reviewed||busy||!plan} onClick={async()=>{if(!plan)return;setBusy(true);setError("");try{const data=await send("apply",plan);onState(data.state);setOpen(false);}catch(reason){setError(reason instanceof Error?reason.message:"The plan was not saved.");}finally{setBusy(false);}}}>{busy?"Checking plan...":"Apply reviewed production plan"}</button>
        <p className="film-help">Applying uses the saved workspace revision. Changed workspaces must be reviewed again. Existing Undo script change restores the previous scenes; changed coverage must be approved before new media generation.</p>
      </div>}
      {error&&<p role="alert">{error}</p>}
    </div>}
  </section>;
}
