// Isolated local handshake stall: no real database or provider is contacted.
const assert = require('node:assert/strict');
const net = require('node:net');
const { PrismaClient } = require('@prisma/client');
const { PrismaPg } = require('@prisma/adapter-pg');
const { Pool } = require('pg');
const { loadTs } = require('../scripts/test-studio.cjs');
const { databaseErrorDetails } = loadTs('lib/studio/database-error.ts');
(async () => {
  const sockets = new Set();
  const server = net.createServer(socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const pool = new Pool({ host: '127.0.0.1', port: server.address().port, user: 'local-probe', password: 'do-not-log-this', database: 'local-probe', connectionTimeoutMillis: 350 });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool), log: [] });
  try {
    let observed;
    try { await prisma.filmSceneJob.findFirst({ select: { id: true } }); } catch (error) { observed = databaseErrorDetails(error); }
    assert(observed); assert.equal(observed.category, 'connection_timeout');
    assert.equal(observed.code, 'NO_DATABASE_ERROR_CODE');
    assert(observed.causes.some(cause => cause.category === 'connection_closed'));
    assert(!JSON.stringify(observed).includes('do-not-log-this'));
    console.log('PASS: actual Prisma/pg connection-timeout chain classified without exposing secrets.');
  } finally { await prisma.$disconnect(); for (const socket of sockets) socket.destroy(); await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error); process.exitCode = 1; });
