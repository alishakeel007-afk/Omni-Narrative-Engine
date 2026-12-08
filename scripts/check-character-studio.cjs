// Authenticated GETs only: never submits a job or starts a GPU.
const fs=require('node:fs');
require('@next/env').loadEnvConfig(process.cwd());
const records=JSON.parse(fs.readFileSync('.run-screenshots/character-studio/artifacts.json','utf8'));
(async()=>{
 const evidence=[];
 for(const item of records){
  const configured=process.env[`STUDIO_LTX_TRAINED_${item.id.toUpperCase()}_URL`];
  const log=fs.readFileSync(`.run-screenshots/character-studio/deploy-${item.id}.log`,'utf8');
  const endpoint=configured||log.match(/https:\/\/emeebaltii007--omni-character-[a-z]+-api(?:\.[a-z0-9-]+)?\.modal\.run/)?.[0];
  if(!endpoint)throw new Error(`No deployed endpoint for ${item.id}.`);
  const token=process.env[`STUDIO_LTX_TRAINED_${item.id.toUpperCase()}_TOKEN`]||process.env.STUDIO_LTX_TOKEN;
  const response=await fetch(`${endpoint}/health`,{headers:{Authorization:`Bearer ${token}`},redirect:'error',signal:AbortSignal.timeout(120000)});
  if(!response.ok)throw new Error(`${item.id} health returned ${response.status}; no job submitted.`);
  const health=await response.json();
  if(health.models_cached!==true||health.generation_workflow!=='dev-character'||health.transformer!=='dev'||health.refinement!=='dev-character-distilled-lora-x2'||health.trained_character_id!==item.id||health.character_artifact_id!==item.artifactId||health.character_artifact_version!==item.sha256||health.character_artifact_sha256!==item.sha256||health.character_artifact_verified!==true||health.native_audio!==true||health.max_video_frames!==481)throw new Error(`Health contract mismatch for ${item.id}; no job submitted.`);
  const unauth=await fetch(`${endpoint}/health`,{redirect:'error',signal:AbortSignal.timeout(45000)});
  if(unauth.status!==401)throw new Error(`${item.id} endpoint did not reject unauthenticated access.`);
  evidence.push({id:item.id,endpoint,artifactVersion:item.sha256,healthVerified:true,unauthenticatedStatus:unauth.status,maxVideoFrames:health.max_video_frames});
  console.log(`${item.id}: verified Dev + character LoRA + distilled refinement, digest, native audio, 481-frame limit and unauthenticated 401. ${endpoint}`);
 }
 const url=process.env.STUDIO_LTX_DISTILLED_URL;
 const result=await fetch(`${url.replace(/\/$/,'')}/health`,{headers:{Authorization:`Bearer ${process.env.STUDIO_LTX_DISTILLED_TOKEN||process.env.STUDIO_LTX_TOKEN}`},redirect:'error',signal:AbortSignal.timeout(120000)});
 const standard=await result.json();
 if(!result.ok||standard.generation_workflow!=='distilled'||standard.transformer!=='distilled'||standard.active_character_lora!==false||!standard.models_cached||!standard.native_audio)throw new Error('Configured ordinary endpoint is not compatible Distilled.');
 console.log('AI-created route: standalone Distilled with no active character LoRA verified.');
 fs.writeFileSync('.run-screenshots/character-studio/health.json',JSON.stringify({checkedAt:new Date().toISOString(),scope:'CPU HTTP health and artifact verification only; no GPU generation',characters:evidence,distilled:{endpoint:url,verified:true}},null,2));
})().catch(error=>{console.error(error.message);process.exitCode=1});
