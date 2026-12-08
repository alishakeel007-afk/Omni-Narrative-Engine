/** Provider execution telemetry, independent of clip duration and queue latency. */
export type ModalExecutionUsage = {
  executionSeconds: number;
  resources?: { gpu: string; cpuCores: number; memoryMb: number };
  lifecycle?: {
    version: "modal-lifecycle-v1"; containerId: string;
    startupSeconds: number; idleSeconds: number;
    idleBasis: "observed" | "configured-window"; settled: boolean;
  };
};

const nonnegative = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

export function modalExecutionUsage(value: unknown): ModalExecutionUsage | null {
  if (!value || typeof value !== "object") return null;
  const detail = value as Record<string, unknown>;
  // Only terminal responses have a measured duration. `duration` is VIDEO length.
  if (detail.status !== "complete" && detail.status !== "error") return null;
  if (!nonnegative(detail.seconds)) return null;
  const resource = detail.compute_resources as Record<string, unknown> | undefined;
  const lifecycle = detail.compute_lifecycle as Record<string, unknown> | undefined;
  const validLifecycle = lifecycle?.version === "modal-lifecycle-v1" && typeof lifecycle.container_id === "string"
    && nonnegative(lifecycle.startup_seconds) && nonnegative(lifecycle.idle_seconds)
    && (lifecycle.idle_basis === "observed" || lifecycle.idle_basis === "configured-window") && typeof lifecycle.settled === "boolean";
  return {
    executionSeconds: detail.seconds,
    ...(validLifecycle ? { lifecycle: {
      version: "modal-lifecycle-v1" as const, containerId: lifecycle.container_id as string,
      startupSeconds: lifecycle.startup_seconds as number, idleSeconds: lifecycle.idle_seconds as number,
      idleBasis: lifecycle.idle_basis as "observed" | "configured-window", settled: lifecycle.settled as boolean,
    } } : {}),
    ...(resource && typeof resource.gpu === "string" && nonnegative(resource.cpu_cores) && nonnegative(resource.memory_mb)
      ? { resources: { gpu: resource.gpu, cpuCores: resource.cpu_cores, memoryMb: resource.memory_mb } } : {}),
  };
}
