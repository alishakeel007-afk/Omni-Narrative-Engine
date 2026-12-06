/** Safe descriptions of known database failures. Arbitrary messages can contain SQL or secrets. */
const CODES = /^(?:P\d{4}|(?:0[0-9A-Z]|2[0-9A-Z]|3[0-9A-Z]|4[0-9A-Z]|5[0-9A-Z]|F[0-9A-Z]|H[0-9A-Z]|P[0-9A-Z]|X[0-9A-Z])[0-9A-Z]{3}|ECONNREFUSED|ECONNRESET|ECONNABORTED|EPIPE|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ERR_STREAM_PREMATURE_CLOSE|CERT_HAS_EXPIRED|CERT_NOT_YET_VALID|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|ERR_TLS_CERT_ALTNAME_INVALID)$/;
const TYPES = /^(?:Error|TypeError|RangeError|AggregateError|TimeoutError|PrismaClientKnownRequestError|PrismaClientUnknownRequestError|PrismaClientInitializationError|PrismaClientValidationError|PrismaClientRustPanicError|DriverAdapterError|DatabaseError|ConnectionError)$/;
type ErrorPart = { type: string; code?: string; message: string; category: string };
export type DatabaseErrorDetails = { type: string; code: string; message: string; category: string; causes: ErrorPart[] };

function safeMessage(message: string, code?: string): { message: string; category: string } {
  if (/query read timeout|statement timeout|canceling statement due to statement timeout/i.test(message) || code === "57014") return { message: "The database query timed out or was cancelled.", category: "query_timeout" };
  if (/unable to start a transaction in the given time|transaction acquisition timeout/i.test(message)) return { message: "Waiting for a database transaction timed out.", category: "transaction_timeout" };
  if (/timeout exceeded when trying to connect|connection terminated due to connection timeout|connection (?:acquisition |acquire )?timeout|connection timed out/i.test(message)) return { message: "The database connection or pool acquisition timed out.", category: "connection_timeout" };
  if (/too many clients|too many connections|remaining connection slots|connection pool timeout/i.test(message) || code === "53300" || code === "P2024") return { message: "The database or connection pool has no available connection.", category: "connection_limit" };
  if (/password authentication failed|authentication failed|invalid password/i.test(message) || code === "28P01" || code === "28000" || code === "P1000") return { message: "Database authentication failed.", category: "authentication" };
  if (/certificate|(?:ssl|tls)[\s_-]*(?:handshake|error|alert|failed|failure|certificate|connection)/i.test(message) || (code && /^(?:CERT_|ERR_TLS_|DEPTH_ZERO_|SELF_SIGNED_|UNABLE_TO_VERIFY_)/.test(code))) return { message: "Database TLS or certificate verification failed.", category: "tls" };
  if (/connection terminated unexpectedly|connection closed unexpectedly|server closed the connection|socket hang up/i.test(message) || code === "ECONNRESET" || code === "EPIPE" || code === "P1017") return { message: "The database connection closed unexpectedly.", category: "connection_closed" };
  if (code === "ECONNREFUSED") return { message: "The database connection was refused.", category: "connection_refused" };
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return { message: "The database hostname could not be resolved.", category: "dns" };
  if (code === "ETIMEDOUT" || code === "P1002") return { message: "The database or network operation timed out; its exact phase is unknown.", category: "timeout_unknown" };
  if (code === "P1001" || code === "ENETUNREACH" || code === "EHOSTUNREACH") return { message: "The database server could not be reached.", category: "unreachable" };
  if (/relation .+ does not exist|column .+ does not exist/i.test(message) || code === "P2021" || code === "P2022") return { message: "A required database table or column is missing.", category: "schema" };
  return { message: "Database operation failed; unrecognized details were withheld.", category: "unknown" };
}

export function databaseErrorDetails(error: unknown): DatabaseErrorDetails {
  const pending: unknown[] = [error]; const seen = new Set<unknown>(); const parts: ErrorPart[] = [];
  while (pending.length && parts.length < 12) {
    const value = pending.shift();
    if (!value || typeof value !== "object" || seen.has(value)) continue;
    seen.add(value);
    const item = value as Record<string, unknown>;
    const rawName = typeof item.name === "string" ? item.name : "";
    const type = TYPES.test(rawName) ? rawName : "Error";
    const text = [item.message, item.originalMessage].filter((part): part is string => typeof part === "string").join(" ");
    const code = [item.code, item.errorCode, item.originalCode, item.sqlState, item.sqlstate].find((part): part is string => typeof part === "string" && CODES.test(part))
      ?? text.match(/\b(?:P\d{4}|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|EPIPE)\b/)?.[0];
    const safe = safeMessage(text, code);
    parts.push({ type, ...(code ? { code } : {}), ...safe });
    for (const key of ["cause", "originalError", "driverAdapterError", "meta", "errors", "error"]) {
      const nested = item[key];
      if (Array.isArray(nested)) pending.push(...nested); else pending.push(nested);
    }
  }
  const primary = parts[0] ?? { type: "Error", message: "Database operation failed; unrecognized details were withheld.", category: "unknown" };
  const relevant = parts.find(part => part.category !== "unknown") ?? primary;
  const code = parts.find(part => part.code && !/^P\d{4}$/.test(part.code))?.code ?? parts.find(part => part.code)?.code ?? "NO_DATABASE_ERROR_CODE";
  const nested = parts.slice(1);
  return { type: primary.type, code, message: relevant.message, category: relevant.category, causes: [...nested.filter(part => part.code || part.category !== "unknown"), ...nested.filter(part => !part.code && part.category === "unknown")].slice(0, 5) };
}

export function databaseErrorSummary(error: unknown): string {
  const details = databaseErrorDetails(error);
  return details.code === "NO_DATABASE_ERROR_CODE" && details.category === "tls" ? "TLS_CERTIFICATE_OR_HANDSHAKE" : details.code;
}
