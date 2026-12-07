const assert = require('node:assert/strict');
const {
  loadTs
} = require('../scripts/test-studio.cjs');
class StudioError extends Error {
  constructor(m, s = 400) {
    super(m);
    this.status = s;
  }
}
;
const {
  normalizeStudioState
} = loadTs('types/studio.ts');
const shot = id => ({
  id,
  sceneId: 's',
  visualAction: 'Action',
  dialogueIds: [],
  characterIds: [],
  expectedSeconds: 5,
  camera: 'Wide',
  wardrobe: {},
  referenceIds: []
});
const take = id => ({
  id,
  sceneId: 's',
  shotId: id === 'a' ? 'p1' : 'p2',
  status: 'complete',
  assetId: id,
  assetUrl: 'https://storage.example/' + id,
  duration: 5,
  prompt: '',
  createdAt: 'now',
  fingerprint: 'f',
  wardrobe: {},
  identityRevisions: []
});
let saved = normalizeStudioState({
  revision: 0,
  title: 'Film',
  scenes: [{
    id: 's',
    title: 'Room',
    description: 'Room',
    characterIds: [],
    dialogues: [],
    takes: [],
    plannedShots: [shot('p1'), shot('p2')]
  }],
  characters: [],
  messages: [],
  timeline: [],
  clips: [],
  shotVideoTakes: [take('a'), take('b')],
  selectedShotVideos: {
    '["s","p1"]': 'a',
    '["s","p2"]': 'b'
  }
});
let user = {
    id: 'owner'
  },
  invalid = false;
const store = {
  StudioError,
  loadStudio: async u => {
    if (u !== 'owner') throw new StudioError('Not found', 404);
    return {
      project: {
        id: 'w',
        userId: u
      },
      state: structuredClone(saved)
    };
  },
  saveStudio: async (loaded, state) => {
    if (saved.revision !== loaded.state.revision) throw new StudioError('Conflict', 409);
    saved = {
      ...state,
      revision: saved.revision + 1
    };
    return saved;
  }
};
const route = loadTs('app/api/studio/[id]/route.ts', {
  'next/server': {
    NextResponse: {
      json: (body, init) => ({
        status: init?.status || 200,
        json: async () => body
      })
    }
  },
  '@/lib/supabase/server': {
    createClient: async () => ({
      auth: {
        getClaims: async () => ({ data: { claims: user ? { sub: user.id } : null }, error: null }),
        getUser: async () => ({
          data: {
            user
          }
        })
      }
    })
  },
  '@/lib/studio/store': store,
  '@/lib/prisma': {},
  '@/lib/studio/ai': {},
  '@/lib/audio/music-service': {},
  '@/lib/studio/media': {},
  '@/lib/studio/continuity': {},
  '@/lib/film/ai': {},
  '@/lib/studio/shot-video-asset': {
    verifyShotVideoAsset: async () => {
      if (invalid) throw new StudioError('Unavailable', 404);
    }
  }
});
const post = body => route.POST({
  json: async () => body
}, {
  params: Promise.resolve({
    id: 'w'
  })
});
(async () => {
  const {
    storyboardRequirements
  } = loadTs('lib/studio/storyboard-approval.ts');
  saved.storyboards = saved.scenes[0].plannedShots.map(p => {
    const fingerprint = storyboardRequirements(saved, saved.scenes[0], p).fingerprint;
    return {
      id: 'board-' + p.id,
      sceneId: 's',
      shotId: p.id,
      status: 'complete',
      assetId: 'img-' + p.id,
      assetUrl: 'https://storage.example/image.png',
      fingerprint,
      approvedAt: 'now',
      approvedFingerprint: fingerprint
    };
  });
  saved.selectedStoryboards = Object.fromEntries(saved.storyboards.map(b => [JSON.stringify(['s', b.shotId]), b.id]));
  const {
    prepareApprovedStoryboardVideo
  } = loadTs('lib/studio/shot-request.ts', {
    './store': store,
    './storyboard-asset': {
      verifyStoryboardAsset: async () => {}
    }
  });
  for (const item of saved.shotVideoTakes) {
    const board = saved.storyboards.find(b => b.shotId === item.shotId);
    item.storyboardId = board.id;
    const p = await prepareApprovedStoryboardVideo({
      userId: 'owner',
      workspaceId: 'w',
      sceneId: 's',
      shotId: item.shotId,
      storyboardId: board.id,
      expectedRevision: 0
    });
    item.fingerprint = p.fingerprint;
    item.generationRoute = p.provenance.generationRoute;
    item.requestedFrames = p.provenance.requestedFrames;
    assert(loadTs("lib/studio/shot-video-state.ts").shotVideoCurrent(saved, item), "Prepared fixture must carry the same routing provenance as a published take");
  }
  const input = {
    action: 'shotTimeline',
    operation: 'append',
    expectedRevision: 0
  };
  assert.equal((await post({
    ...input,
    expectedRevision: 1
  })).status, 409);
  user = {
    id: 'other'
  };
  assert.equal((await post(input)).status, 404);
  user = {
    id: 'owner'
  };
  invalid = true;
  assert.equal((await post(input)).status, 404);
  assert.equal(saved.clips.length, 0);
  invalid = false;
  assert.equal((await post(input)).status, 200);
  assert.deepEqual(saved.clips.map(c => c.sourceTakeId), ['a', 'b']);
  assert.equal(saved.history.past.length, 1);
  const manual = [saved.clips[1], {...saved.clips[0], sourceIn: .25, sourceOut: 4.5, clipVolume:.7, texts:[{text:"Keep",start:0,end:1,x:.5,y:.8,size:32,color:"#ffffff"}]}];
  saved.clips = structuredClone(manual);
  assert.equal((await post({action:"clipEdit",operation:{kind:"restoreStoryOrder",expectedRevision:saved.revision-1}})).status,409);
  assert.deepEqual(saved.clips,manual);
  assert.equal((await post({action:"clipEdit",operation:{kind:"restoreStoryOrder",expectedRevision:saved.revision}})).status,200);
  assert.deepEqual(saved.clips,[manual[1],manual[0]]);
  assert.equal((await post({action:"clipEdit",operation:{kind:"undo"}})).status,200);
  assert.deepEqual(saved.clips,manual);
  assert.equal((await post({action:"clipEdit",operation:{kind:"redo"}})).status,200);
  assert.deepEqual(saved.clips,[manual[1],manual[0]]);

  assert.equal((await post({
    ...input,
    expectedRevision: saved.revision
  })).status, 400);
  let a = saved.shotVideoTakes[0];
  saved.shotVideoTakes.push({
    ...a,
    id: 'a2',
    assetId: 'a2'
  });
  saved.selectedShotVideos['["s","p1"]'] = 'a2';
  const clipId = saved.clips[0].id;
  assert.equal((await post({
    action: 'shotTimeline',
    operation: 'relink',
    clipId,
    expectedRevision: saved.revision
  })).status, 200);
  assert.equal(saved.clips[0].sourceTakeId, 'a2');
  assert.equal(saved.clips[1].sourceTakeId, 'b');
  saved.clips = [saved.clips[0]];
  saved.selectedShotVideos['[\"s\",\"p2\"]'] = 'missing';
  const partial = {
    action: 'shotTimeline',
    operation: 'appendAvailable',
    expectedRevision: saved.revision
  };
  assert.equal((await post(partial)).status, 409);
  assert.equal(saved.clips.length, 1);
  saved.selectedShotVideos['[\"s\",\"p2\"]'] = 'b';
  assert.equal((await post(partial)).status, 200);
  assert.deepEqual(saved.clips.map(c => c.sourceTakeId), ['a2', 'b']);
  const preservedB={...saved.clips[1],sourceIn:.5,sourceOut:4,clipVolume:.6};
  saved.clips=[preservedB];saved.timelineOrder="story";
  assert.equal((await post({action:"shotTimeline",operation:"appendAvailable",expectedRevision:saved.revision})).status,200);
  assert.deepEqual(saved.clips.map(c=>c.sourceTakeId),["a2","b"]);
  assert.deepEqual(saved.clips[1],preservedB);
  saved.clips=[preservedB];saved.timelineOrder="manual";
  assert.equal((await post({action:"shotTimeline",operation:"appendAvailable",expectedRevision:saved.revision})).status,200);
  assert.deepEqual(saved.clips.map(c=>c.sourceTakeId),["b","a2"]);
  assert.equal(saved.timelineOrder,"manual");
  console.log('PASS: owner-scoped revision-protected shot append, partial assembly, asset failure and explicit relinking.');
})().catch(e => {
  console.error(e);
  process.exitCode = 1;
});
