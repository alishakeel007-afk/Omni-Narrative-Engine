import type { SceneJob, StudioState } from "@/types/studio";
import { qualityCategory } from "./quality-report";

/** Counts persisted production records, never model research or estimated costs. */
export function productionAnalytics(state: StudioState, jobs: SceneJob[], fresh: Record<string, boolean>) {
  const shots = state.scenes.flatMap(scene => (scene.plannedShots ?? []).map(shot => ({ scene, shot })));
  const takeCounts = shots.map(({ scene, shot }) => (state.shotVideoTakes ?? []).filter(take => take.sceneId === scene.id && take.shotId === shot.id && take.status === "complete").length);
  const evaluations = (state.shotEvaluations ?? []);
  return {
    scenes: state.scenes.length, shots: shots.length,
    storyboardVersions: (state.storyboards ?? []).length,
    alternativeStoryboards: shots.reduce((sum, { scene, shot }) => sum + Math.max(0, (state.storyboards ?? []).filter(board => board.sceneId === scene.id && board.shotId === shot.id).length - 1), 0),
    shotsWithStoryboard: shots.filter(({ scene, shot }) => (state.storyboards ?? []).some(board => board.sceneId === scene.id && board.shotId === shot.id)).length,
    currentApprovals: shots.filter(({ scene, shot }) => (state.storyboards ?? []).some(board => board.id === state.selectedStoryboards?.[JSON.stringify([scene.id, shot.id])] && board.approvedAt && board.approvedFingerprint && board.approvedFingerprint === board.fingerprint && fresh[board.id])).length,
    completedShots: takeCounts.filter(Boolean).length, totalTakes: takeCounts.reduce((a, b) => a + b, 0), alternativeTakes: takeCounts.reduce((a, b) => a + Math.max(0, b - 1), 0),
    selectedShots: shots.filter(({ scene, shot }) => (state.shotVideoTakes ?? []).some(take => take.id === state.selectedShotVideos?.[JSON.stringify([scene.id, shot.id])] && take.sceneId === scene.id && take.shotId === shot.id && take.status === "complete")).length,
    active: jobs.filter(job => ["queued", "waiting", "running"].includes(job.status)).length,
    failed: jobs.filter(job => ["failed", "blocked"].includes(job.status)).length,
    attention: jobs.filter(job => job.status === "needs_attention").length,
    evaluations: evaluations.length, evaluationsComplete: evaluations.filter(item => item.status === "complete").length,
    evaluationReview: evaluations.filter(item => ["review", "mismatch"].includes(qualityCategory(item))).length,
    evaluationUnavailable: evaluations.filter(item => qualityCategory(item) === "unavailable").length,
    evaluationDurationMs: evaluations.filter(item => typeof item.durationMs === "number").reduce((sum, item) => sum + item.durationMs!, 0),
    evaluationDurationCount: evaluations.filter(item => typeof item.durationMs === "number").length,
    corrections: (state.storyboards ?? []).filter(item => item.correction).length + (state.shotVideoTakes ?? []).filter(item => item.correction).length,
    correctionRequests: jobs.filter(job => job.correctionRequest).length,
    shotJobs: jobs.filter(job => job.storyboardShotId || job.shotVideoShotId).length,
    legacyJobs: jobs.filter(job => !job.storyboardShotId && !job.shotVideoShotId).length,
  };
}
