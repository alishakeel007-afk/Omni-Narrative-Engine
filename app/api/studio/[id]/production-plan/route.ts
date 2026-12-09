import { NextResponse } from "next/server";
import { requireStudioUser } from "@/lib/studio/auth";
import { loadStudio, saveStudio, StudioError } from "@/lib/studio/store";
import { prisma } from "@/lib/prisma";
import { prepareProductionPlan, productionPlanSchema, proposeProductionPlan } from "@/lib/film/production-plan";
import { runtimePlanSummary } from "@/lib/film/runtime-plan";
import { z } from "zod";
import { reserveAccountUsage } from "@/lib/admin/account-policy";
import { randomUUID } from "node:crypto";
import { prepareVisualRepair, proposeVisualRepair, visualRepairPreview, visualRepairSchema } from "@/lib/film/visual-context-repair";
export const runtime="nodejs";
const inputSchema=z.union([z.object({action:z.enum(["preview","apply"]),plan:productionPlanSchema}).strict(),z.object({action:z.literal("prepare"),expectedRevision:z.number().int().nonnegative(),targetSeconds:z.number().finite().min(1).max(180)}).strict(),z.object({action:z.literal("prepare-visual"),expectedRevision:z.number().int().nonnegative()}).strict(),z.object({action:z.enum(["preview-visual","apply-visual"]),plan:visualRepairSchema}).strict()]);
export async function POST(request: Request, context:{params:Promise<{id:string}>}) {
  try {
    const user=await requireStudioUser();
    const id=(await context.params).id;
    const loaded=await loadStudio(user.id,id);
    const text=await request.text();
    if (Buffer.byteLength(text)>512*1024) throw new StudioError("The production plan is too large.",413);
    let json:unknown;try{json=JSON.parse(text);}catch{throw new StudioError("Choose a valid production-plan JSON file.");}
    const input=inputSchema.safeParse(json);
    if (!input.success) throw new StudioError("The production plan has invalid or unsupported fields.");
    if(input.data.action==="prepare-visual") {
      if(input.data.expectedRevision!==loaded.state.revision) throw new StudioError("The workspace changed. Reload before preparing a proposal.",409);
      if(loaded.state.pendingStoryRevision||loaded.state.activeStoryRefinement) throw new StudioError("Review the existing story revision first.",409);
      if(!loaded.state.scenes.some(scene=>scene.plannedShots?.length)) throw new StudioError("Plan shots before preparing visual context.",409);
      await reserveAccountUsage(user.id,"story",`visual-repair:${id}:${randomUUID()}`);
      let plan;try{plan=await proposeVisualRepair(id,loaded.state);}catch(error){if(error instanceof StudioError)throw error;throw new StudioError("The assistant returned an invalid visual proposal. No changes were applied.",502);}
      const latest=await loadStudio(user.id,id);let next;try{next=prepareVisualRepair(latest.state,plan);}catch(error){throw new StudioError(error instanceof Error?error.message:"Proposal could not be checked.",409);}
      return NextResponse.json({plan,scenes:visualRepairPreview(next)});
    }
    if(input.data.action==="preview-visual" || input.data.action==="apply-visual") {
      if(input.data.plan.workspaceId!==id)throw new StudioError("This proposal belongs to another story.",409);
      let next;try{next=prepareVisualRepair(loaded.state,input.data.plan);}catch(error){throw new StudioError(error instanceof Error?error.message:"Proposal could not be checked.",409);}
      if(input.data.action==="preview-visual")return NextResponse.json({scenes:visualRepairPreview(next)});
      const active=await prisma.filmSceneJob.findFirst({where:{workspaceId:id,status:{in:["queued","waiting","running","needs_attention"]}},select:{id:true}});
      if(active)throw new StudioError("Review active or uncertain provider jobs before changing shot requirements.",409);
      return NextResponse.json({state:await saveStudio(loaded,next)});
    }
    if (input.data.action==="prepare") {
      if(input.data.expectedRevision!==loaded.state.revision)throw new StudioError("The workspace changed. Reload before preparing a proposal.",409);
      if(loaded.state.pendingStoryRevision||loaded.state.activeStoryRefinement)throw new StudioError("Review the existing story revision first.",409);
      await reserveAccountUsage(user.id,"story",`production-plan:${id}:${randomUUID()}`);
      let plan;
      try {
        plan = await proposeProductionPlan(id, loaded.state, input.data.targetSeconds);
      } catch (error) {
        if (error instanceof StudioError) throw error;
        throw new StudioError("The assistant did not return a valid duration proposal. Nothing was applied; review the target and story before requesting another proposal.", 502);
      }
      try {
        prepareProductionPlan(loaded.state, plan);
      } catch (error) {
        throw new StudioError(error instanceof Error ? error.message : "The proposal could not be verified.", 422);
      }
      const latest=await loadStudio(user.id,id);
      // Reuse the same revision/fingerprint validation after the external read.
      try{prepareProductionPlan(latest.state,plan);}catch{throw new StudioError("The workspace changed while planning. Nothing was applied. Reload and review again.",409);}
      const next=prepareProductionPlan(latest.state,plan);
      return NextResponse.json({plan,summary:runtimePlanSummary(next),scenes:next.scenes.map(scene=>({id:scene.id,title:scene.title,dialogues:scene.dialogues,shots:scene.plannedShots}))});
    }
    if (input.data.plan.version!=="production-plan-v1") throw new StudioError("Unsupported proposal type.",400);
    if (input.data.plan.workspaceId!==id) throw new StudioError("This proposal belongs to another story.",409);
    let next;
    try {next=prepareProductionPlan(loaded.state,input.data.plan);}catch(error){throw new StudioError(error instanceof Error?error.message:"The proposal is invalid.",409);}
    if(input.data.action==="preview") return NextResponse.json({summary:runtimePlanSummary(next),scenes:next.scenes.map(scene=>({id:scene.id,title:scene.title,dialogues:scene.dialogues,shots:scene.plannedShots}))});
    const active=await prisma.filmSceneJob.findFirst({where:{workspaceId:id,status:{in:["queued","waiting","running","needs_attention"]}},select:{id:true}});
    if(active) throw new StudioError("Review active or uncertain provider jobs before applying a new production plan.",409);
    return NextResponse.json({state:await saveStudio(loaded,next)});
  }catch(error){return NextResponse.json({error:error instanceof StudioError?error.message:"The production plan could not be saved. Refresh before trying again."},{status:error instanceof StudioError?error.status:503});}
}
