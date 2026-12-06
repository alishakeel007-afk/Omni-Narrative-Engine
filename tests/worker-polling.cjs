const assert = require('node:assert/strict');
const { loadTs } = require('../scripts/test-studio.cjs');
const { singleFlight, createWorkerPoller } = loadTs('lib/studio/worker-polling.ts');
(async () => {
  let calls = 0, release;
  const gate = new Promise(resolve => { release = resolve; });
  const preflight = singleFlight(async lane => { calls++; await gate; return lane; });
  const first = preflight('render'), second = preflight('render'), chat = preflight('chat');
  await Promise.resolve(); assert.equal(calls, 2); release();
  assert.deepEqual(await Promise.all([first, second, chat]), ['render', 'render', 'chat']);
  assert.equal(await preflight('render'), 'render'); assert.equal(calls, 3);
  let failedCalls = 0;
  const failing = singleFlight(async () => { failedCalls++; throw new Error('temporary'); });
  await Promise.allSettled([failing('render'), failing('render')]); assert.equal(failedCalls, 1);
  await assert.rejects(() => failing('render')); assert.equal(failedCalls, 2);

  let clock = 1000, attempts = 0, executions = 0;
  const sleeps = [], logs = [];
  const poll = createWorkerPoller({ lane: 'render', now: () => clock, random: () => 0.5,
    sleep: async ms => { sleeps.push(ms); clock += ms; },
    acquire: async () => { attempts++; clock += 700; if (attempts <= 3) throw new Error('Connection terminated due to connection timeout postgres://x:supersecret@host'); if (attempts === 5) return { id: 'claimed' }; return null; },
    run: async () => { executions++; throw new Error('connection terminated unexpectedly'); },
    log: (level, message, details) => logs.push({ level, message, details }),
  });
  for (let i = 0; i < 6; i++) await poll();
  assert.deepEqual(sleeps.slice(0, 3), [3000, 6000, 12000]);
  assert.equal(logs.filter(item => item.level === 'error' && item.details.operation === 'acquire_queue_job').length, 1);
  const recovery = logs.find(item => item.level === 'info'); assert.equal(recovery.details.consecutiveFailures, 3); assert.equal(recovery.details.suppressedLogs, 2);
  assert.equal(logs[0].details.category, 'connection_timeout'); assert.equal(logs[0].details.durationMs, 700);
  assert.equal(executions, 1, 'An ambiguous claimed job must not be rerun directly by polling');
  assert(!JSON.stringify(logs).includes('supersecret'));
  assert(sleeps.every(ms => ms <= 60000));
  let elapsed = 0; const persistentLogs = [], persistentSleeps = [];
  const persistent = createWorkerPoller({ lane: 'chat', now: () => elapsed, random: () => 1,
    acquire: async () => { throw new Error('Query read timeout'); }, run: async () => {},
    sleep: async ms => { persistentSleeps.push(ms); elapsed += ms; }, log: (_level, _message, details) => persistentLogs.push(details) });
  for (let i = 0; i < 9; i++) await persistent();
  assert(persistentLogs.length >= 2, 'Persistent failures must continue to be reported');
  assert(persistentSleeps.every(ms => ms <= 60000));
  assert(persistentLogs.every(item => item.category === 'query_timeout'));
  console.log('PASS: shared preflight, backoff, redacted diagnostics, recovery, and no direct job resubmission.');
})().catch(error => { console.error(error); process.exitCode = 1; });
