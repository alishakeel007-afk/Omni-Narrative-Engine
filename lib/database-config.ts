/** pg expects milliseconds; Prisma-style PostgreSQL URLs use seconds. Missing values default to 30 seconds. */
export function databaseConnectionTimeout(url: URL): number {
  const value = url.searchParams.get("connect_timeout");
  if (value === null) return 30_000;
  if (!/^\d+$/.test(value)) throw new Error("DATABASE_URL connect_timeout must be a non-negative whole number of seconds.");
  const seconds = Number(value);
  if (!Number.isSafeInteger(seconds) || seconds > 2_147_483) {
    throw new Error("DATABASE_URL connect_timeout is too large.");
  }
  return seconds * 1000;
}
