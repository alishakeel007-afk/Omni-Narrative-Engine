import type { ShotVideoTake, StudioState, TimelineClip } from "@/types/studio";
import { MIN_CLIP_SECONDS } from "@/types/studio";
import { MAX_FILM_CLIPS, MAX_FILM_SECONDS } from "./generate";
import { filmDuration } from "./edit";

/** Explicit plan array positions are authoritative; IDs and timestamps are not ranks. */
export function storyOrder<T extends {
  sceneId: string;
  shotId?: string;
}>(state: StudioState, items: readonly T[]): T[] {
  const sceneRanks = new Map(state.scenes.map((scene, index) => [scene.id, index]));
  const shotRanks = new Map(state.scenes.flatMap(scene => (scene.plannedShots ?? []).map((shot, index) => [JSON.stringify([scene.id, shot.id]), index] as const)));
  return items.map((item, index) => ({
    item,
    index
  })).sort((a, b) => (sceneRanks.get(a.item.sceneId) ?? Number.MAX_SAFE_INTEGER) - (sceneRanks.get(b.item.sceneId) ?? Number.MAX_SAFE_INTEGER) || (a.item.shotId ? shotRanks.get(JSON.stringify([a.item.sceneId, a.item.shotId])) ?? Number.MAX_SAFE_INTEGER : -1) - (b.item.shotId ? shotRanks.get(JSON.stringify([b.item.sceneId, b.item.shotId])) ?? Number.MAX_SAFE_INTEGER : -1) || a.index - b.index).map(entry => entry.item);
}

/** Append selected shot sources in script order; existing clips are never replaced. */
export function appendSelectedShots(state: StudioState, sceneId?: string, shotId?: string): {
  clips: TimelineClip[];
  takes: ShotVideoTake[];
} | {
  problem: string;
} {
  const scenes = sceneId ? state.scenes.filter(scene => scene.id === sceneId) : state.scenes;
  if (!scenes.length) return {
    problem: "Scene not found."
  };
  const targets = scenes.flatMap(scene => (scene.plannedShots ?? []).filter(shot => !shotId || shot.id === shotId).map(shot => ({
    scene,
    shot
  })));
  if (!targets.length || !shotId && scenes.some(scene => !scene.plannedShots?.length)) return {
    problem: "Plan shots for every requested scene before assembling."
  };
  const existing = state.clips ?? [];
  const takes: ShotVideoTake[] = [];
  for (const {
    scene,
    shot
  } of targets) {
    if (existing.some(clip => clip.sceneId === scene.id && !clip.shotId)) return {
      problem: `${scene.title} already has a scene video on the timeline. Remove it explicitly before adding its shots.`
    };
    if (existing.some(clip => clip.sceneId === scene.id && clip.shotId === shot.id)) return {
      problem: `${scene.title} already includes shot ${shot.id}. Existing clips and edits were preserved.`
    };
    const selected = state.selectedShotVideos?.[JSON.stringify([scene.id, shot.id])];
    const take = state.shotVideoTakes?.find(item => item.id === selected && item.sceneId === scene.id && item.shotId === shot.id && item.status === "complete" && !item.stale && item.assetUrl && item.duration);
    if (!take?.duration || !Number.isFinite(take.duration) || take.duration < MIN_CLIP_SECONDS) return {
      problem: `${scene.title}: select an available video of at least ${MIN_CLIP_SECONDS}s for shot ${shot.id} before assembling.`
    };
    takes.push(take);
  }
  if (existing.length + takes.length > MAX_FILM_CLIPS) return {
    problem: `The timeline can hold at most ${MAX_FILM_CLIPS} clips.`
  };
  if (filmDuration(existing) + takes.reduce((sum, take) => sum + take.duration!, 0) > MAX_FILM_SECONDS) return {
    problem: `The timeline would exceed ${MAX_FILM_SECONDS} seconds.`
  };
  const used = new Set(existing.map(clip => clip.id));
  const clips = takes.map(take => {
    let id = `shot-${take.id}`;
    let index = 2;
    while (used.has(id)) id = `shot-${take.id}-${index++}`;
    used.add(id);
    return {
      id,
      sceneId: take.sceneId,
      shotId: take.shotId,
      sourceTakeId: take.id,
      sourceIn: 0,
      sourceOut: take.duration!,
      clipVolume: 1
    };
  });
  return {
    clips: state.timelineOrder === "story" || !existing.length ? storyOrder(state, [...existing, ...clips]) : [...existing, ...clips],
    takes
  };
}
