const assert = require('node:assert/strict');
const { loadTs } = require('../scripts/test-studio.cjs');
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex');

(async () => {
  let savedQuery;
  const realStore = loadTs('lib/studio/store.ts', { '@/lib/prisma': { prisma: {
    filmWorkspace: { findFirst: async query => { savedQuery = query; return { id: 'w', state: { characters: [{ id: 'c', referenceId: 'legacy' }], scenes: 'irrelevant malformed scenes' } }; } },
    filmReference: { findFirst: async query => { assert.deepEqual(query.select, { content: true }); return { content: JSON.stringify({ mimeType: 'image/png', data: PNG.toString('base64') }) }; } },
  } } });
  const loaded = await realStore.loadReferenceWorkspace('owner', 'w');
  assert.deepEqual(savedQuery.where, { id: 'w', userId: 'owner' });
  assert.deepEqual(savedQuery.select, { id: true, state: true });
  assert.equal(loaded.characters[0].referenceId, 'legacy');
  assert.equal((await realStore.referenceData('w', 'legacy')).mimeType, 'image/png');

  const { StudioError } = realStore;
  let user = { id: 'owner' }, workspaceFailure, referenceFailure, image = { mimeType: 'image/png', data: PNG.toString('base64') };
  let reads = 0;
  const logs = [];
  const oldInfo = console.info, oldWarn = console.warn;
  console.info = (...args) => logs.push(args.join(' '));
  console.warn = (...args) => logs.push(args.join(' '));
  try {
    const route = loadTs('app/api/studio/[id]/reference/route.ts', {
      'next/server': { NextResponse: { json: (body, init) => Response.json(body, init) } },
      '@/lib/supabase/server': { createClient: async () => ({ auth: { getUser: async () => ({ data: { user } }) } }) },
      '@/lib/studio/store': { ...realStore, loadReferenceWorkspace: async owner => {
        if (workspaceFailure) throw workspaceFailure;
        if (owner !== 'owner') throw new StudioError('Project not found.', 404);
        return { id: 'w', characters: [{ id: 'c', referenceId: 'legacy' }, { id: 'd', references: [{ id: 'r2', label: 'Primary' }] }] };
      }, referenceData: async (workspace, id) => {
        assert.equal(workspace, 'w'); reads++;
        if (referenceFailure) { if (referenceFailure.code === 'ETIMEDOUT') await new Promise(resolve => setTimeout(resolve, 25)); throw referenceFailure; }
        if (id === 'r2' || id === 'legacy') return image;
        throw new StudioError('Character reference not found.', 404);
      } },
      '@/lib/prisma': { prisma: {} },
    });
    const context = { params: Promise.resolve({ id: 'w' }) };
    const get = id => route.GET(new Request(`http://localhost/reference?referenceId=${id}`), context);
    const [first, second] = await Promise.all([get('legacy'), get('r2')]);
    assert.equal(first.status, 200); assert.equal(second.status, 200);
    assert.deepEqual(Buffer.from(await first.arrayBuffer()), PNG);
    assert.equal(first.headers.get('cache-control'), 'private, no-store');
    assert.notEqual(first.headers.get('x-request-id'), second.headers.get('x-request-id'));
    const before = reads; assert.equal((await get('not-member')).status, 404); assert.equal(reads, before);
    user = null; assert.equal((await get('legacy')).status, 401); user = { id: 'other' }; assert.equal((await get('legacy')).status, 404); user = { id: 'owner' };
    referenceFailure = new StudioError('Character reference not found.', 404); assert.equal((await get('legacy')).status, 404);
    referenceFailure = Object.assign(new Error('query read timeout SECRET_TOKEN https://secret.example'), { code: 'ETIMEDOUT' });
    assert.equal((await get('legacy')).status, 500);
    referenceFailure = undefined; workspaceFailure = Object.assign(new Error('connection terminated due to connection timeout password=SECRET_TOKEN'), { code: 'ETIMEDOUT' });
    assert.equal((await get('legacy')).status, 500); workspaceFailure = undefined;
    image = { mimeType: 'image/png', data: Buffer.from('not an image').toString('base64') };
    assert.equal((await get('legacy')).status, 500);
    const joined = logs.join('\n');
    assert.match(joined, /reference_record_retrieval.*query_timeout/);
    const timeoutLog = logs.map(line => line.match(/\{.*\}/)?.[0]).filter(Boolean).map(line => JSON.parse(line)).find(line => line.operation === 'reference_record_retrieval' && line.category === 'query_timeout');
    assert(timeoutLog.durationMs >= 20, 'slow retrieval timing must be recorded');
    assert.match(joined, /workspace_authorization_and_retrieval.*connection_timeout/);
    assert.match(joined, /image_validation.*invalid_image/);
    assert.doesNotMatch(joined, /SECRET_TOKEN|secret\.example|password=|iVBOR/);
    console.log('PASS: owner-scoped legacy and concurrent references, missing data, DB timeouts, invalid images and sanitized stage diagnostics.');
  } finally { console.info = oldInfo; console.warn = oldWarn; }
})().catch(error => { console.error(error); process.exitCode = 1; });
