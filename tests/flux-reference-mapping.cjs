const assert = require('node:assert/strict');
const sharp = require('sharp');
const { createHash } = require('node:crypto');
const { loadTs } = require('../scripts/test-studio.cjs');
const hash = value => createHash('sha256').update(value).digest('hex');

(async () => {
  const refs = new Map();
  for (const [id, color] of [['ra', '#ff0000'], ['rb', '#00ff00'], ['rc', '#0000ff'], ['rd', '#ffff00']]) {
    refs.set(id, await sharp({ create: { width: 640, height: 480, channels: 3, background: color } }).png().toBuffer());
  }
  const reads = [];
  const cloud = loadTs('lib/studio/cloudflare.ts', {
    './store': { StudioError: Error, referenceData: async (workspace, id) => {
      assert.equal(workspace, 'owned'); reads.push(id);
      assert(refs.has(id)); return { data: refs.get(id).toString('base64'), mimeType: 'image/png' };
    } },
    '@/lib/env': { getEnvValue: () => { throw new Error('Credentials must not be read for preparation'); } },
    fetch: () => { throw new Error('Network forbidden in mapping contract test'); },
  });
  const identity = [
    { characterId: 'b', name: 'Ben', appearance: 'Curly hair', key: 'Ben-key', referenceIds: ['rb', 'rc'] },
    { characterId: 'a', name: 'Ada', appearance: 'Short hair', key: 'Ada-key', referenceIds: ['ra', 'rd'] },
  ];
  const prompt = 'Physical setting: university laboratory. Ada wears a blue lab coat; Ben wears gray. Opening: seated at separate keyboards.';
  const parameters = { prompt, identity, variation: 17 };
  for (const ids of [[], ['ra'], ['ra', 'rb'], ['rc', 'ra', 'rd', 'rb'], ['rb', 'ra', 'rb']]) {
    reads.length = 0;
    const request = { ...parameters, prompt: ids.length ? prompt : 'Physical setting: university laboratory. Opening: a wall-mounted speaker.', identity: ids.length ? identity : [], referenceIds: ids };
    const prepared = await cloud.prepareCloudflareImageRequest('owned', request);
    const unique = [...new Set(ids)];
    assert.deepEqual(reads, unique, 'Read attachments once in deduplicated requested order');
    // Serialize and reparse a real MIME multipart boundary, not just FormData keys.
    const wire = new Request('https://example.invalid/offline-only', { method: 'POST', body: prepared.form });
    assert.match(wire.headers.get('content-type'), /^multipart\/form-data; boundary=/);
    const parsed = await wire.formData();
    assert.equal(parsed.get('width'), '1024'); assert.equal(parsed.get('height'), '576');
    assert.equal(parsed.get('seed'), String(prepared.seed));
    // MIME text fields normalize LF to CRLF; content/order must remain identical.
    assert.equal(parsed.get('prompt').replace(/\r\n/g, '\n'), prepared.prompt);
    assert(prepared.prompt.startsWith(request.prompt));
    assert.equal([...parsed.keys()].filter(key => key.startsWith('input_image_')).length, unique.length);
    if (!unique.length) assert.equal(prepared.prompt, request.prompt, 'Object-only requests have no character binding text');
    for (const [index, id] of unique.entries()) {
      const image = parsed.get(`input_image_${index}`);
      assert(image instanceof Blob);
      const expected = await sharp(refs.get(id)).rotate().resize({ width: 511, height: 511, fit: 'inside', withoutEnlargement: true }).png().toBuffer();
      assert.equal(hash(Buffer.from(await image.arrayBuffer())), hash(expected), 'Label must bind to the actual correct reference bytes');
      const person = identity.find(item => item.referenceIds.includes(id));
      assert(prepared.prompt.includes(`image ${index} = ${person.name}`));
    }
    if (unique.length) {
      assert(prepared.prompt.includes('zero-based image numbers'));
      assert(!prepared.prompt.includes('one-based'));
      assert(prepared.prompt.includes('authored wardrobe takes priority'));
      assert(!prepared.prompt.includes('Preserve Ada\'s own reference outfit'));
    }
    if (ids.includes('rc')) {
      assert(prepared.prompt.includes('Ben is the distinct person from image 0 and image 3'));
      assert(prepared.prompt.includes('Ada is the distinct person from image 1 and image 2'));
    }
  }
  const legacy = loadTs('lib/studio/identity.ts').boundImagePrompt({ ...parameters, referenceIds: ['ra', 'rb'] });
  assert(legacy.includes('one-based image numbers'));
  assert(legacy.includes('image 1 = Ada; image 2 = Ben'), 'Other adapters retain their default label convention');
  const build = loadTs('lib/film/shot-prompt.ts').buildShotPrompt;
  const ada = { id: 'a', name: 'Ada', appearance: 'Short hair', details: { nationality: 'Pakistani', clothing: 'Red coat' }, locked: true, referenceId: 'ra', references: [{ id: 'ra' }] };
  const shot = { id: 's:p', sceneId: 's', characterIds: ['a'], dialogueIds: [], expectedSeconds: 5, camera: 'Medium', visualAction: 'Ada types', startingFrame: 'Ada seated at a keyboard', wardrobe: { a: 'Blue lab coat' }, referenceIds: [], promptRecipe: 'film-bible-8' };
  const scene = { id: 's', title: 'Lab', description: 'Lab', characterIds: ['a'], dialogues: [], takes: [], plannedShots: [shot] };
  const state = { title: 'Test', world: 'University laboratory', characters: [ada], scenes: [scene], visualStyle: 'Cinematic realism' };
  const built = build({ state, scene, shot, provider: 'cloudflare', kind: 'image' });
  assert(built.prompt.includes('Nationality: Pakistani'));
  assert(built.prompt.includes('wears Blue lab coat'));
  assert(built.prompt.includes('described wardrobe takes priority'));
  console.log('PASS: Cloudflare 0/1/2/4 attachments, dedup/reordering, exact serialized multipart pixels and labels, multiple views, wardrobe priority, authored details and other-adapter convention. Offline only.');
})().catch(error => { console.error(error); process.exitCode = 1; });
