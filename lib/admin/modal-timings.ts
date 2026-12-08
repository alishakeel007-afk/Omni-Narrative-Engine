import type { AdminJobSource } from "./metrics";
import { modalExecutionUsage } from "@/lib/studio/modal-usage";
import type { StudioTake } from "@/types/studio";
import { ltxRequest } from "@/lib/studio/ltx";

const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const cache = new Map<string, { expires: number; usage: NonNullable<StudioTake["usage"]> }>();

/** Bounded, read-only recovery. Never submit inference, download media or change DB rows. */
export async function recoverModalTimings(jobs: AdminJobSource[]) {
  const eligible = jobs.filter(job => {
    const take = object(job.providerTake), usage = object(take.usage);
    return take.provider === "modal-ltx" && typeof take.providerId === "string" && /^[a-f0-9-]{36}$/.test(take.providerId)
      && ["complete", "failed", "needs_attention"].includes(job.status)
      && (usage.executionSeconds === undefined || object(usage.lifecycle).settled !== true);
  });
  const result = { attempted: 0, recovered: 0, unavailable: 0, remaining: Math.max(0, eligible.length - 20) };
  if (!eligible.length) return result;
  const signal = AbortSignal.timeout(6000);
  const pending = eligible.slice(0, 20);
  await Promise.all(Array.from({ length: Math.min(4, pending.length) }, async () => {
    while (pending.length) {
      const job = pending.shift()!;
      const take = object(job.providerTake);
      const key = JSON.stringify([take.generationRoute ?? null, take.providerId]);
      result.attempted++;
      try {
        const cached = cache.get(key);
        const usage = cached && cached.expires > Date.now() ? cached.usage : modalExecutionUsage(await (await ltxRequest(
          `/jobs/${encodeURIComponent(String(take.providerId))}`, undefined,
          take.generationRoute as StudioTake["generationRoute"], undefined, signal,
        )).json());
        if (!usage) { result.unavailable++; continue; }
        if (cache.size >= 200) cache.delete(cache.keys().next().value!);
        cache.set(key, { usage, expires: Date.now() + (usage.lifecycle && !usage.lifecycle.settled ? 15_000 : 300_000) });
        job.providerTake = { ...take, usage: { ...object(take.usage), ...usage } };
        result.recovered++;
      } catch {
        result.unavailable++;
      }
    }
  }));
  return result;
}
