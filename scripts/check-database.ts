// Read-only diagnostics using the same adapter, pool and TLS CA as the app.
import { prisma } from "../lib/prisma";
import { databaseFailure } from "../lib/studio/database-recovery";

async function check() {
  try {
    await prisma.$queryRaw`SELECT 1`;
    const [pendingJobs, activeSlots, configuredSlots] = await Promise.all([
      prisma.filmSceneJob.count({ where: { status: { in: ["queued", "waiting", "running"] } } }),
      prisma.filmSceneSlot.count({ where: { leaseUntil: { gt: new Date() } } }),
      prisma.filmSceneSlot.count(),
    ]);
    console.log(JSON.stringify({ database: "connected", pendingJobs, activeSlots, configuredSlots }));
  } catch (error) {
    const failure = databaseFailure(error);
    console.error(`Database check failed (${failure.code}): ${failure.detail}`);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}
void check();
