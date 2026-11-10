/** Classify driver/Prisma failures without logging URLs, SQL, or credentials. */
export function databaseFailure(error: unknown) {
  const codes = new Set<string>();
  const messages: string[] = [];
  const seen = new Set<object>();
  function visit(value: unknown, depth = 0) {
    if (!value || typeof value !== "object" || seen.has(value) || depth > 8) return;
    seen.add(value);
    const item = value as Record<string, unknown>;
    for (const key of ["code", "originalCode", "sqlState", "errno"]) {
      const code = item[key];
      if (typeof code === "string" && /^[A-Z0-9_]{2,48}$/.test(code)) codes.add(code);
    }
    for (const key of ["message", "originalMessage"])
      if (typeof item[key] === "string") messages.push(item[key] as string);
    for (const key of ["cause", "meta", "driverAdapterError", "originalError", "error", "errors"])
      if (Array.isArray(item[key])) (item[key] as unknown[]).forEach(child => visit(child, depth + 1));
      else visit(item[key], depth + 1);
  }
  visit(error);
  const pick = (...values: string[]) => values.find(value => codes.has(value));
  let code = pick("ENOTFOUND", "EAI_AGAIN");
  if (code || messages.some(message => /getaddrinfo\s+(?:ENOTFOUND|EAI_AGAIN)/i.test(message)))
    return { kind: "dns", code: code || "DNS_LOOKUP_FAILED", detail: "Database hostname lookup failed. Check the network, DNS resolver and configured database host." };
  if (messages.some(message => /tenant(?: or user|\/user)?[^\n]{0,100}not found/i.test(message)))
    return { kind: "configuration", code: pick("XX000", "28000") || "POOLER_TENANT", detail: "The database pooler could not find the configured project/user. Verify the connection details in Supabase." };
  code = pick("28P01", "28000", "P1000");
  if (code) return { kind: "authentication", code, detail: "Database authentication failed. Verify the database username and password." };
  code = pick("42P01", "42703", "P2021", "P2022");
  if (code) return { kind: "schema", code, detail: "A required database table or column is missing. Check the project's database migrations." };
  code = pick("CERT_HAS_EXPIRED", "DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "ERR_TLS_CERT_ALTNAME_INVALID", "P1011");
  if (code) return { kind: "tls", code, detail: "Database TLS verification failed. Check the trusted CA certificate and configured database host." };
  code = pick("ETIMEDOUT", "P1002", "P2024");
  if (code || messages.some(message => /connection timeout|timeout exceeded when trying to connect|connection terminated due to connection timeout|query read timeout|query (?:inactivity )?timeout|timeout expired/i.test(message)))
    return { kind: "timeout", code: code || "CONNECTION_TIMEOUT", detail: "The database connection timed out. Check network reachability and database/pooler availability." };
  code = pick("ECONNRESET", "ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH", "EPIPE", "P1001", "P1017", "57P01", "57P02", "57P03", "53300", "08000", "08001", "08003", "08004", "08006");
  if (code || messages.some(message => /connection terminated unexpectedly|server closed the connection unexpectedly|connection (?:has been )?closed/i.test(message)))
    return { kind: "connection", code: code || "CONNECTION_CLOSED", detail: "The database connection is unavailable or was closed. Waiting to reconnect." };
  return { kind: "database", code: [...codes].pop() || "UNCLASSIFIED", detail: "The database request failed. Check database availability and server logs for this error code." };
}

export const DATABASE_UNAVAILABLE_MESSAGE = "We couldn't reach your saved project right now. Keep this page open to preserve your edits, and try again in a moment.";

/** Only recognized connectivity failures are treated as temporary outages. */
export function isDatabaseUnavailable(error: unknown) {
  return ["dns", "connection", "timeout"].includes(databaseFailure(error).kind);
}

/** One recovery window shared by all three queue lanes, not one retry storm per lane. */
export function createDatabaseRecovery(options: {
  now?: () => number;
  random?: () => number;
  log?: (message: string) => void;
} = {}) {
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const log = options.log ?? console.error;
  let version = 0, failures = 0, retryAt = 0;
  let lastSignature = "", lastLoggedAt = -Infinity;
  return {
    get version() { return version; },
    remainingMs: () => Math.max(0, retryAt - now()),
    failed(error: unknown) {
      const time = now(), failure = databaseFailure(error);
      version++;
      if (time >= retryAt) {
        failures++;
        const base = Math.min(60_000, 5_000 * 2 ** Math.min(failures - 1, 4));
        const delay = ["authentication", "schema", "configuration", "tls"].includes(failure.kind)
          ? 60_000 : Math.min(60_000, base + Math.round(base * .1 * random()));
        retryAt = time + delay;
      }
      const signature = `${failure.kind}:${failure.code}`;
      if (signature !== lastSignature || time - lastLoggedAt >= 60_000) {
        log(`Scene worker database unavailable (${failure.code}): ${failure.detail} Queue retries will back off up to 60 seconds; existing job records are preserved.`);
        lastSignature = signature; lastLoggedAt = time;
      }
      return Math.max(0, retryAt - time);
    },
    succeeded(attemptVersion: number) {
      // A slow success from before a newer failure cannot clear its cooldown.
      if (attemptVersion !== version) return;
      if (failures) log("Scene worker database connection recovered; queue polling resumed.");
      failures = 0; retryAt = 0; lastSignature = ""; lastLoggedAt = -Infinity;
    },
  };
}
