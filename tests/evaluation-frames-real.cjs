const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const sharp = require('sharp');
const { loadTs } = require('../scripts/test-studio.cjs');

class StudioError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'omni-real-evaluation-test-'));
  if (path.dirname(path.resolve(root)) !== path.resolve(os.tmpdir())) throw new Error('Temporary fixture is outside the intended temp directory.');
  const oldPath = process.env.PATH;
  const oldUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const oldVideoBucket = process.env.SUPABASE_VIDEO_BUCKET;
  const oldImageBucket = process.env.SUPABASE_IMAGE_BUCKET;
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://storage.example';
  process.env.SUPABASE_VIDEO_BUCKET = 'generated-videos';
  process.env.SUPABASE_IMAGE_BUCKET = 'generated-images';
  try {
    const fixtures = new Map();
    for (const [id, frames] of [['normal', 120], ['short', 1]]) {
      const file = path.join(root, `${id}.mp4`);
      execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x96:rate=24', '-frames:v', String(frames), '-c:v', 'mpeg4', '-y', file], { timeout: 30000 });
      const bytes = await fs.readFile(file);
      const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'json', file], { encoding: 'utf8' }));
      fixtures.set(id, { bytes, duration: Number(info.format.duration), hash: crypto.createHash('sha256').update(bytes).digest('hex') });
    }
    const evidence = new Map();
    const mockedFetch = async (url) => {
      const key = String(url);
      const video = /\/([^/]+)\.mp4$/.exec(key)?.[1];
      const body = video ? fixtures.get(video)?.bytes : evidence.get(key);
      return body ? new Response(body, { headers: { 'content-type': video ? 'video/mp4' : 'image/jpeg' } }) : new Response(null, { status: 404 });
    };
    const ltx = loadTs('lib/studio/ltx.ts', { './store': { StudioError } });
    const api = loadTs('lib/studio/evaluation-frames.ts', {
      'node:os': { ...os, tmpdir: () => root },
      './store': { StudioError },
      './ltx': { mediaSource: url => ({ url, headers: {} }), readBounded: ltx.readBounded },
      '@/lib/supabase-storage': { uploadToSupabaseStorage: async ({ bucket, path: objectPath, body, contentType }) => {
        assert.equal(contentType, 'image/jpeg');
        const url = `https://storage.example/storage/v1/object/public/${bucket}/${objectPath}`;
        evidence.set(url, Buffer.from(body));
        return { publicUrl: url };
      } },
      fetch: mockedFetch,
    });
    const take = id => ({ sceneId: 'scene', assetId: id, assetUrl: `https://storage.example/storage/v1/object/public/generated-videos/studio/workspace/scene/${id}.mp4` });
    const frames = await api.extractEvaluationFrames('workspace', take('normal'), 'evaluation');
    assert.deepEqual(frames.map(f => f.timeMs), [750, 2500, 4250]);
    assert.equal(fixtures.get('normal').duration, 5);
    assert.equal(frames.length, 3);
    for (const frame of frames) {
      assert.ok(frame.timeMs < fixtures.get('normal').duration * 1000);
      const response = await mockedFetch(frame.url);
      assert.equal(response.status, 200);
      const metadata = await sharp(Buffer.from(await response.arrayBuffer())).metadata();
      assert.equal(metadata.format, 'jpeg');
      assert.equal(metadata.width, 160);
      assert.equal(metadata.height, 96);
    }
    let owner = true;
    const media = loadTs('app/api/studio/[id]/media/route.ts', {
      'next/server': { NextResponse: { json: (body, init) => ({ status: init.status, json: async () => body }) } },
      '@/lib/supabase/server': { createClient: async () => ({ auth: { getUser: async () => ({ data: { user: owner ? { id: 'owner' } : null } }) } }) },
      '@/lib/studio/store': { StudioError, loadStudio: async () => ({ project: { id: 'workspace' }, state: { scenes: [], messages: [], shotEvaluations: [{ id: 'evaluation', evidence: frames }] } }) },
      '@/lib/prisma': { prisma: {} },
      '@/lib/studio/ltx': { mediaSource: url => ({ url, headers: {} }) },
      fetch: mockedFetch,
    });
    const context = { params: Promise.resolve({ id: 'workspace' }) };
    const mediaRequest = () => new Request(`http://localhost/api?evaluationId=evaluation&frameId=${frames[0].id}`);
    const fetched = await media.GET(mediaRequest(), context);
    assert.equal(fetched.status, 200);
    assert.equal((await sharp(Buffer.from(await fetched.arrayBuffer())).metadata()).format, 'jpeg');
    owner = false;
    assert.equal((await media.GET(mediaRequest(), context)).status, 401);
    const short = await api.extractEvaluationFrames('workspace', take('short'), 'short-evaluation');
    assert.equal(short.length, 1);
    assert.equal(short[0].timeMs, 0);
    assert.ok(short[0].timeMs < fixtures.get('short').duration * 1000);
    fixtures.set('invalid', { bytes: Buffer.from([0, 0, 0, 12, 102, 116, 121, 112, 0, 0, 0, 0]) });
    await assert.rejects(() => api.extractEvaluationFrames('workspace', take('invalid'), 'invalid'), /extraction failed/i);
    process.env.PATH = '';
    await assert.rejects(() => api.extractEvaluationFrames('workspace', take('normal'), 'missing-tools'), /requires FFmpeg and ffprobe/);
    process.env.PATH = oldPath;
    for (const id of ['normal', 'short']) {
      const onDisk = await fs.readFile(path.join(root, `${id}.mp4`));
      assert.equal(crypto.createHash('sha256').update(onDisk).digest('hex'), fixtures.get(id).hash);
    }
    assert.deepEqual((await fs.readdir(root)).sort(), ['normal.mp4', 'short.mp4']);
    console.log('PASS: real FFmpeg extraction, duration, frames, isolated storage retrieval, short clip, invalid input, missing executables, cleanup and original preservation.');
  } finally {
    process.env.PATH = oldPath;
    if (oldUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = oldUrl;
    if (oldVideoBucket === undefined) delete process.env.SUPABASE_VIDEO_BUCKET; else process.env.SUPABASE_VIDEO_BUCKET = oldVideoBucket;
    if (oldImageBucket === undefined) delete process.env.SUPABASE_IMAGE_BUCKET; else process.env.SUPABASE_IMAGE_BUCKET = oldImageBucket;
    await fs.rm(root, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
