import { modalExecutionUsage } from "@/lib/studio/modal-usage";

// Public Functions list prices, checked 2026-12-08. Not a billing API or invoice.
export const MODAL_PRICING = { version: "modal-functions-2026-12-08", source: "https://modal.com/pricing", cpuCoreSecond: .0000131, gibSecond: .00000222 } as const;
const gpuRates: Record<string, number> = { "A100-80GB": .000747, A100: .000608, H100: .001192, H200: .001386, B200: .002081, B300: .002497, L40S: .000553, A10G: .000275, L4: .000206, T4: .000150 };
const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const positive = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;

export type ModalCostEstimate = {
  costUsd: number; gpuUsd: number; cpuUsd: number; memoryUsd: number;
  executionSeconds: number; gpu: string; gpuCount: number; cpuCores: number; memoryGib: number;
  resourceSource: "provider" | "deployment-defaults";
  rateVersion: string; usdPerSecond: number;
  executionUsd: number; startupUsd: number | null; idleUsd: number | null;
  startupSeconds: number | null; idleSeconds: number | null; allocatedSeconds: number;
  idleBasis: "observed" | "configured-window" | "unavailable";
  lifecycleSettled: boolean;
  otherUsd: number | null; otherCostSource: "configured-allocation" | "unavailable" | "invalid-configuration";
};

export function estimateModalCost(value: unknown, otherAllocation = process.env.STUDIO_MODAL_OTHER_COST_PER_VIDEO_USD): ModalCostEstimate | null {
  const take = object(value);
  if (take.provider !== "modal-ltx") return null;
  const usage = object(take.usage);
  const measured = modalExecutionUsage({ status: "complete", seconds: usage.executionSeconds });
  if (!measured) return null;
  const reported = object(usage.resources);
  const trained = object(take.generationRoute).workflow === "dev-character";
  // Older deployments did not return resources. These are explicitly labelled assumptions.
  const fromProvider = typeof reported.gpu === "string" && positive(reported.cpuCores) && positive(reported.memoryMb);
  const gpu = fromProvider ? reported.gpu as string : "A100-80GB";
  const match = /^([A-Za-z0-9-]+)(?::([1-8]))?$/.exec(gpu);
  const rate = match ? gpuRates[match[1]] : undefined;
  if (rate === undefined) return null; // Unknown hardware must not silently use A100 prices.
  const gpuCount = Number(match?.[2] ?? 1);
  const cpuCores = fromProvider ? reported.cpuCores as number : trained ? 4 : .125;
  const memoryGib = (fromProvider ? reported.memoryMb as number : 98304) / 1024;
  const lifecycle = object(usage.lifecycle);
  const parsedLifecycle = modalExecutionUsage({ status: "complete", seconds: measured.executionSeconds, compute_lifecycle: {
    version: lifecycle.version, container_id: lifecycle.containerId, startup_seconds: lifecycle.startupSeconds,
    idle_seconds: lifecycle.idleSeconds, idle_basis: lifecycle.idleBasis, settled: lifecycle.settled,
  } })?.lifecycle;
  const startupSeconds = parsedLifecycle?.startupSeconds ?? null;
  const idleSeconds = parsedLifecycle?.idleSeconds ?? null;
  const allocatedSeconds = measured.executionSeconds + (startupSeconds ?? 0) + (idleSeconds ?? 0);
  const unitRate = rate * gpuCount + cpuCores * MODAL_PRICING.cpuCoreSecond + memoryGib * MODAL_PRICING.gibSecond;
  const rawOther = otherAllocation?.trim();
  const otherUsd = rawOther && Number.isFinite(Number(rawOther)) && Number(rawOther) >= 0 ? Number(rawOther) : null;
  const otherCostSource = !rawOther ? "unavailable" : otherUsd === null ? "invalid-configuration" : "configured-allocation";
  const gpuUsd = allocatedSeconds * rate * gpuCount;
  const cpuUsd = allocatedSeconds * cpuCores * MODAL_PRICING.cpuCoreSecond;
  const memoryUsd = allocatedSeconds * memoryGib * MODAL_PRICING.gibSecond;
  const costUsd = gpuUsd + cpuUsd + memoryUsd + (otherUsd ?? 0);
  if (!Number.isFinite(costUsd)) return null;
  return { costUsd, gpuUsd, cpuUsd, memoryUsd, executionSeconds: measured.executionSeconds,
    executionUsd: measured.executionSeconds * unitRate,
    startupUsd: startupSeconds === null ? null : startupSeconds * unitRate,
    idleUsd: idleSeconds === null ? null : idleSeconds * unitRate,
    startupSeconds, idleSeconds, allocatedSeconds,
    idleBasis: parsedLifecycle?.idleBasis ?? "unavailable", lifecycleSettled: parsedLifecycle?.settled ?? false,
    otherUsd, otherCostSource,
    gpu, gpuCount, cpuCores, memoryGib, resourceSource: fromProvider ? "provider" : "deployment-defaults",
    rateVersion: MODAL_PRICING.version, usdPerSecond: unitRate };
}

/** Compute-only list-price estimate for one worker run of the given size and duration. */
export function estimateModalResourceCost(params: { gpu: string; cpuCores: number; memoryGib: number; seconds: number }) {
  const gpuRate = gpuRates[params.gpu];
  if (!gpuRate || !positive(params.cpuCores) || !positive(params.memoryGib) || !positive(params.seconds)) return null;
  const computeUsd = params.seconds * (gpuRate + params.cpuCores * MODAL_PRICING.cpuCoreSecond + params.memoryGib * MODAL_PRICING.gibSecond);
  return { computeUsd: Math.round(computeUsd * 100) / 100, rateVersion: MODAL_PRICING.version };
}
