import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Pool } from "pg";
import { databaseFailure } from "./studio/database-recovery";
import { databaseConnectionTimeout } from "./database-config";
import { databaseErrorDetails } from "./studio/database-error";

const globalForPrisma = global as unknown as { prisma: PrismaClient };

function createPrismaClient() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is not configured.");

  const url = new URL(databaseUrl);
  const isSupabase = url.hostname.endsWith(".pooler.supabase.com") || url.hostname.endsWith(".supabase.co");
  const certificatePath = process.env.SUPABASE_DB_CA_PATH ||
    (isSupabase ? join(process.cwd(), "certs", "prod-ca-2021.crt") : undefined);
  const certificateAuthority = certificatePath ? readFileSync(certificatePath, "utf8") : undefined;
  const pool = new Pool({
    host: url.hostname,
    port: Number(url.port || 5432),
    database: url.pathname.slice(1),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    connectionTimeoutMillis: databaseConnectionTimeout(url),
    query_timeout: 30000,
    max: 5,
    // Detect dead sockets after transient network/pooler interruptions instead
    // of handing a silently dropped connection to the next Studio action.
    keepAlive: true,
    keepAliveInitialDelayMillis: 10000,
    ssl: {
      ...(certificateAuthority ? { ca: certificateAuthority } : {}),
      rejectUnauthorized: true,
      servername: url.hostname,
    },
  });
  // Pool events expose connection creation separately from transaction and query
  // timings. Never log connection parameters or query content.
  let lastPoolEvent = 0;
  pool.on("connect", () => {
    if (Date.now() - lastPoolEvent >= 60000) {
      lastPoolEvent = Date.now();
      console.info("Database pool connection established.", JSON.stringify({ operation: "connection_acquisition", total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount }));
    }
  });
  // Idle connection errors otherwise surface as unhandled process errors.
  let lastIdleError = 0, idleErrors = 0, lastIdleKind = "";
  pool.on("error", (error: NodeJS.ErrnoException) => {
    const details = databaseErrorDetails(error);
    const kind = `${details.code}:${details.category}`;
    idleErrors++;
    if (kind !== lastIdleKind || Date.now() - lastIdleError >= 60000) {
      console.error("Database idle connection failed; the pool will discard it.", JSON.stringify({ ...details, occurrencesSinceLastLog: idleErrors }));
      lastIdleError = Date.now(); idleErrors = 0; lastIdleKind = kind;
    }
  });

  return new PrismaClient({ adapter: new PrismaPg(pool) });
}

export const prisma =
  globalForPrisma.prisma ||
  createPrismaClient();

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;
