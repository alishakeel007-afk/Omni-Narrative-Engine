import { databaseErrorDetails } from "./database-error";

/** Share only concurrent preflight reads, never the transactional job claim. */
export function singleFlight<Key, Value>(operation: (key: Key) => Promise<Value>) {
  const pending = new Map<Key, Promise<Value>>();
  return async (key: Key): Promise<Value> => {
    let task = pending.get(key);
    if (!task) { task = Promise.resolve().then(() => operation(key)); pending.set(key, task); }
    try { return await task; }
    finally { if (pending.get(key) === task) pending.delete(key); }
  };
}

type PollerOptions<Job> = {
  lane: string;
  acquire: () => Promise<Job | null>;
  run: (job: Job) => Promise<void>;
  sleep: (ms: number) => Promise<void>;
  log: (level: "error" | "info", message: string, details: Record<string, unknown>) => void;
  now?: () => number;
  random?: () => number;
};

/** One iteration never retries a claimed job; normal lease recovery owns that decision. */
export function createWorkerPoller<Job>({ lane, acquire, run, sleep, log, now = Date.now, random = Math.random }: PollerOptions<Job>) {
  let failures = 0, lastLog = Number.NEGATIVE_INFINITY, suppressed = 0, previousKind = "";
  return async () => {
    let operation = "acquire_queue_job";
    let started = now();
    try {
      const job = await acquire();
      if (failures) log("info", "Scene worker queue access recovered.", { lane, consecutiveFailures: failures, suppressedLogs: suppressed, operation, durationMs: Math.max(0, now() - started) });
      failures = 0; suppressed = 0; previousKind = "";
      if (job) { operation = "run_claimed_job"; started = now(); await run(job); }
      else await sleep(Math.round(3000 * (0.9 + random() * 0.2)));
    } catch (error) {
      const durationMs = Math.max(0, now() - started);
      failures++;
      const details = databaseErrorDetails(error);
      const base = Math.min(60000, 3000 * 2 ** Math.min(failures - 1, 5));
      const retryMs = Math.min(60000, Math.round(base * (0.75 + random() * 0.5)));
      const kind = `${operation}:${details.code}:${details.category}`;
      if (failures === 1 || kind !== previousKind || now() - lastLog >= 60000) {
        log("error", "Scene worker queue operation failed; retrying with backoff.", { lane, operation, durationMs, consecutiveFailures: failures, retryMs, suppressedLogs: suppressed, ...details });
        lastLog = now(); suppressed = 0;
      } else suppressed++;
      previousKind = kind;
      await sleep(retryMs);
    }
  };
}
