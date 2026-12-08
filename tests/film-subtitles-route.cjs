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
  '@/lib/studio/auth':{requireStudioUser:async()=>{if(!user)throw new StudioError('Sign in required',401);return user;}},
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
(async()=>{let response=await post({action:'clipEdit',operation:{kind:'subtitles',mode:'with',expectedRevision:saved.revision}});assert.equal(response.status,200);assert.equal(saved.filmSubtitles,'with');const revision=saved.revision;response=await post({action:'clipEdit',operation:{kind:'subtitles',mode:'without',expectedRevision:revision-1}});assert.equal(response.status,409);assert.equal(saved.filmSubtitles,'with');response=await post({action:'clipEdit',operation:{kind:'subtitles',mode:'invalid',expectedRevision:revision}});assert.equal(response.status,400);response=await post({action:'clipEdit',operation:{kind:'subtitles',mode:'without',expectedRevision:revision}});assert.equal(response.status,200);assert.equal(saved.filmSubtitles,'without');user=null;assert.equal((await post({action:'clipEdit',operation:{kind:'subtitles',mode:'with',expectedRevision:saved.revision}})).status,401);console.log('PASS: authenticated revision-safe subtitle preference; invalid modes and stale edits rejected.');})().catch(e=>{console.error(e);process.exitCode=1});