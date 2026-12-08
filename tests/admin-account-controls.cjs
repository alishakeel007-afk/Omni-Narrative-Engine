const assert = require('node:assert/strict');
const { loadTs } = require('../scripts/test-studio.cjs');
const uid = '11111111-1111-4111-8111-111111111111';
const actorId = '22222222-2222-4222-8222-222222222222';
const protectedId = '33333333-3333-4333-8333-333333333333';
class StudioError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }
const enabledProcess = { env: { STUDIO_ACCOUNT_CONTROLS_ENABLED: 'true', NEXT_PUBLIC_SUPABASE_URL: 'https://fixture.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'fixture-service-key' } };
let policy = { userId: uid, blocked: false, deletedAt: null, dailyVideos: 1, dailyImages: 0, dailyStories: 2, maxProjects: 1, version: 0 };
let events = [], audits = [], projects = 1, legacyJobs = 0, locks = 0;
const db = {
  filmWorkspace: { count: async () => projects, groupBy: async () => [{ userId: uid, _count: { _all: projects } }] },
  $queryRaw: async (strings, ...values) => {
    const sql = strings.join('?');
    if (sql.includes('pg_advisory_xact_lock')) { locks++; return []; }
    if (sql.includes('SELECT * FROM "FilmAccountPolicy"')) return (values[0] === uid || sql.includes('ANY(')) ? [structuredClone(policy)] : [];
    if (sql.includes('GROUP BY')) return [];
    if (sql.includes('SELECT "id" FROM "FilmAccountUsage"')) return events.filter(event => event.userId === values[0] && event.kind === values[1] && event.key === values[2]);
    if (sql.includes('AS count')) return [{ count: BigInt(events.filter(event => event.userId === values[0] && event.kind === values[1]).length + legacyJobs) }];
    throw new Error('Unexpected test query: ' + sql);
  },
  $executeRaw: async (strings, ...values) => {
    const sql = strings.join('?');
    if (sql.includes('INSERT INTO "FilmAccountUsage"')) events.push({ id: values[0], userId: values[1], kind: values[2], key: values[3] });
    else if (sql.includes('INSERT INTO "FilmAdminAudit"')) audits.push({ actor: values[1], target: values[2], sql });
    else if (sql.includes('INSERT INTO "FilmAccountPolicy"')) {
      if (sql.includes('"deletedAt"')) policy = { ...policy, blocked: true, deletedAt: new Date(), version: policy.version + 1 };
      else policy = { ...policy, blocked: values[1], dailyVideos: values[2], dailyImages: values[3], dailyStories: values[4], maxProjects: values[5], version: policy.version + 1 };
    } else throw new Error('Unexpected mutation: ' + sql);
    return 1;
  },
};
let transactionTail = Promise.resolve();
db.$transaction = fn => {
  const operation = transactionTail.then(async () => {
    const saved = { policy: structuredClone(policy), events: structuredClone(events), audits: structuredClone(audits) };
    try { return await fn(db); } catch (error) { policy = saved.policy; events = saved.events; audits = saved.audits; throw error; }
  });
  transactionTail = operation.catch(() => {});
  return operation;
};
const policyModule = loadTs('lib/admin/account-policy.ts', { process: enabledProcess, '@/lib/studio/errors': { StudioError } });

(async () => {
  assert.equal(policyModule.usageDay(new Date('2026-12-07T23:59:59Z')).toISOString(), '2026-12-07T00:00:00.000Z');
  const attempts = await Promise.allSettled(['first', 'second'].map(key => db.$transaction(tx => policyModule.admitAccountUsage(tx, uid, 'video', key))));
  assert.equal(attempts.filter(item => item.status === 'fulfilled').length, 1, 'Concurrent requests must not exceed one remaining video.');
  assert.equal(attempts.find(item => item.status === 'rejected').reason.status, 429);
  const original = events[0].key;
  await db.$transaction(tx => policyModule.admitAccountUsage(tx, uid, 'video', original));
  assert.equal(events.length, 1, 'An idempotent replay does not consume another allowance.');
  await assert.rejects(db.$transaction(tx => policyModule.admitAccountUsage(tx, uid, 'image', 'image')), error => error.status === 429);
  policy.dailyVideos = null;
  await assert.rejects(db.$transaction(async tx => { await policyModule.admitAccountUsage(tx, uid, 'video', 'rollback'); throw new Error('rollback'); }), /rollback/);
  assert.equal(events.length, 1, 'Failed enqueue transactions return the allowance.');
  await assert.rejects(policyModule.assertProjectAllowance(db, uid), error => error.status === 429);
  projects = 0;
  await policyModule.assertProjectAllowance(db, uid);
  policy.blocked = true;
  await assert.rejects(policyModule.assertAccountActive(uid, db), error => error.status === 403);
  await assert.rejects(db.$transaction(tx => policyModule.admitAccountUsage(tx, uid, 'video', original)), error => error.status === 403, 'A blocked account cannot replay an old admission.');
  policy.blocked = false;
  assert.ok(locks >= 6, 'Admission and policy changes share a per-account lock.');

  const users = [
    { id: uid, email: 'user@example.test', created_at: '2026-01-01', user_metadata: { full_name: 'User', role: 'admin' }, app_metadata: {} },
    { id: protectedId, email: 'admin@example.test', created_at: '2026-01-01', user_metadata: {}, app_metadata: { role: 'admin' } },
  ];
  const providerWrites = [];
  let updateFailure = false, deleteFailure = false;
  const sdk = { getUserById: async id => ({ data: { user: users.find(user => user.id === id) }, error: null }),
    updateUserById: async (id, body) => { providerWrites.push({ id, body }); return { error: updateFailure ? new Error('fixture failure') : null }; },
    deleteUser: async (id, soft) => { assert.equal(soft, true, 'Deletion must preserve historical relations.'); providerWrites.push({ id, deleted: true }); return { error: deleteFailure ? new Error('fixture failure') : null }; },
    listUsers: async () => ({ data: { users, nextPage: null }, error: null }),
  };
  const service = loadTs('lib/admin/users.ts', { process: enabledProcess, '@supabase/supabase-js': { createClient: () => ({ auth: { admin: sdk } }) }, '@/lib/prisma': { prisma: db }, '@/lib/studio/store': { StudioError },
    '@/lib/admin/auth': { adminClaimAllowed: claims => claims.app_metadata?.role === 'admin' },
    '@/lib/admin/account-policy': { ...policyModule, assertAccountActive: id => policyModule.assertAccountActive(id, db) } });
  const update = { action: 'update', userId: uid, version: policy.version, name: 'Updated user', policy: { blocked: true, dailyVideos: 3, dailyImages: 5, dailyStories: 2, maxProjects: 4 } };
  const directory = await service.listAdminUsers(actorId, 1);
  assert.equal(directory.users.length, 2);
  assert.equal(directory.users[0].protected, false, 'Self-editable user metadata does not protect or promote an ordinary account.');
  assert.equal(directory.users[1].protected, true);
  assert.equal(directory.users[0].projects, projects);
  const saved = await service.mutateAdminUsers(actorId, update);
  assert.equal(saved.partial, false);
  assert.equal(policy.blocked, true);
  assert.equal(policy.dailyVideos, 3);
  assert.equal(providerWrites[0].body.ban_duration, '876000h');
  assert.ok(audits.length);
  await assert.rejects(service.mutateAdminUsers(actorId, update), error => error.status === 409, 'Stale account saves must be rejected.');
  await assert.rejects(service.mutateAdminUsers(actorId, { ...update, userId: protectedId }), error => error.status === 403);
  updateFailure = true;
  assert.equal((await service.mutateAdminUsers(actorId, { ...update, version: policy.version, policy: { ...update.policy, blocked: false } })).partial, true);
  assert.equal(policy.blocked, false, 'A failed Auth update must honestly report the saved app policy.');
  deleteFailure = true;
  const deletion = await service.mutateAdminUsers(actorId, { action: 'delete', userIds: [uid, protectedId], confirmation: 'DELETE SELECTED USERS' });
  assert.equal(deletion.results[0].deleted, false);
  assert.match(deletion.results[0].error, /not confirmed/);
  assert.match(deletion.results[1].error, /protected/);
  assert.equal(policy.blocked, true);
  assert.ok(policy.deletedAt);
  assert.equal(providerWrites.filter(item => item.id === protectedId).length, 0);
  await assert.rejects(service.mutateAdminUsers(actorId, { action: 'delete', userIds: [uid], confirmation: 'yes' }));

  let privileged = false, mutations = 0;
  const route = loadTs('app/api/admin/users/route.ts', { '@/lib/admin/auth': { getAdminPrincipal: async () => privileged ? { id: actorId } : null }, '@/lib/admin/users': { listAdminUsers: async () => ({ users: [] }), mutateAdminUsers: async () => { mutations++; return {}; } }, '@/lib/studio/store': { StudioError } });
  const request = (origin, body = '{}') => new Request('https://fixture.test/api/admin/users', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body });
  assert.equal((await route.GET(new Request('https://fixture.test/api/admin/users'))).status, 403);
  assert.equal((await route.POST(request('https://fixture.test'))).status, 403);
  privileged = true;
  assert.equal((await route.POST(request('https://attacker.test'))).status, 403);
  assert.equal((await route.POST(request('https://fixture.test', 'x'.repeat(40000)))).status, 413);
  assert.equal(mutations, 0);
  assert.equal((await route.POST(request('https://fixture.test'))).status, 200);
  assert.equal(mutations, 1);
  let account = { id: uid, email: 'user@example.test', app_metadata: {} }, blocked = false;
  const authorization = loadTs('lib/admin/auth.ts', { process: { env: {} }, '@/lib/supabase/server': { createClient: async () => ({ auth: {
    getClaims: async () => { throw new Error('Privilege must use current Auth data.'); },
    getUser: async () => ({ data: { user: account }, error: null }),
  } }) }, '@/lib/admin/account-policy': { assertAccountActive: async () => { if (blocked) throw new StudioError('blocked',403); } } });
  assert.equal(await authorization.getAdminPrincipal(), null);
  account = { ...account, app_metadata: { role: 'admin' } };
  assert.equal((await authorization.getAdminPrincipal()).id, uid);
  blocked = true;
  assert.equal(await authorization.getAdminPrincipal(), null);
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  let pathname = '/dashboard';
  const navigation = loadTs('components/navbar.tsx', { 'next/navigation': { usePathname: () => pathname, useRouter: () => ({ push() {} }) },
    'next/link': { __esModule:true, default: ({children,...props}) => React.createElement('a',props,children) },
    '@/context/AuthContext': { useAuth: () => ({ currentUser: { name:'User',email:'user@example.test' }, loading:false, logout() {} }) },
    '@/components/public/public-shell': { PublicBrand: () => React.createElement('a',{href:'/'},'Omni') },
  });
  assert.doesNotMatch(renderToStaticMarkup(React.createElement(navigation.Navbar)), /href="\/admin"|>Admin</);
  pathname = '/admin';
  assert.equal(renderToStaticMarkup(React.createElement(navigation.Navbar)), '', 'Customer navigation is absent from the admin page.');
  console.log('PASS: account allowances, concurrent admission, replay, rollback, block, project cap, profile editing, admin protection, deletion failures and API security. Providers and persistence are mocked.');
})().catch(error => { console.error(error); process.exitCode = 1; });
