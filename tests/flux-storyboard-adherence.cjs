const assert = require('node:assert/strict'), sharp = require('sharp'), { loadTs } = require('../scripts/test-studio.cjs');
class StudioError extends Error {
    constructor(message, status = 400) { super(message); this.status = status; }
}
(async () => {
    const pixels = await sharp({
        create: {
            width: 768, height: 1024, channels: 3, background: '#9b1646'
        }
    }).png().toBuffer();
    const characters = [{
            id: 'a', name: 'Ada', appearance: 'Short dark hair', wardrobeDefault: 'Blue lab coat', locked: true, referenceId: 'ra', references: [{
                    id: 'ra'
                }]
        }, {
            id: 'b', name: 'Ben', appearance: 'Curly hair', wardrobeDefault: 'Gray shirt', locked: true, referenceId: 'rb', references: [{
                    id: 'rb'
                }]
        }];
    const shot = {
        id: 'shot', sceneId: 'scene', promptRecipe: 'film-bible-8', visualAction: 'Ada later reacts to an alarm', startingFrame: 'Ada seated at the workstation, both hands on the keyboard before the alarm', characterIds: ['a'], dialogueIds: [], wardrobe: {}, referenceIds: [], expectedSeconds: 5, camera: 'Medium side angle', framing: 'Desk, face and hands', composition: 'Monitor left, keyboard between Ada and the screen', continuity: 'Same steel laboratory and workstations'
    };
    const scene = {
        id: 'scene', title: 'Lab', description: 'Ben walks in later and fires an emergency flare', visualAction: 'Ben walks in later and fires an emergency flare', characterIds: ['a', 'b'], dialogues: [], takes: [], plannedShots: [shot], direction: {
            props: 'Keyboard and monitor on the desk', lighting: 'Blue monitor light from the left', timeOfDay: 'Night', background: 'Three technicians standing behind Ben'
        }
    };
    let state = {
        title: 'Test', visualStyle: 'Cinematic realism', world: 'Steel laboratory with two workstations and green walls', visualBible: {
            environment: 'Cinematic realism', artisticTreatment: 'Cinematic realism', lighting: 'Film fallback lighting', colorPalette: 'blue and green'
        }, characters, scenes: [scene]
    };
    const build = loadTs('lib/film/shot-prompt.ts').buildShotPrompt;
    const x = build({
        state, scene, shot, provider: 'cloudflare', kind: 'image'
    });
    const labels = ['Physical setting:', 'Visible cast:', 'Identity and wardrobe:', 'Opening state:', 'Props', 'Spatial relationships:', 'Camera:', 'Lighting:', 'Visual treatment:', 'Continuity:'];
    let last = -1;
    for (const label of labels) {
        const index = x.prompt.toLowerCase().indexOf(label.toLowerCase());
        assert(index > last, label);
        last = index;
    }
    assert(x.prompt.includes(state.world));
    assert(!x.prompt.includes(scene.description));
    assert(!x.prompt.includes('technicians'));
    assert(!x.prompt.includes('flares'));
    assert(!x.prompt.includes('later reacts'));
    assert.deepEqual(x.selection.referenceIds, ['ra']);
    assert.equal(x.provenance.environmentContext.source, 'world');
    for (const location of ['University office', 'Hospital ward', 'Outdoor city street']) {
        const moved = build({
            state, scene, shot: {
                ...shot, locationOverride: location, startingFrame: 'Ada seated in the stated location'
            }, provider: 'cloudflare', kind: 'image'
        });
        assert(moved.prompt.startsWith('Physical setting: ' + location));
        assert(!moved.prompt.includes(state.world));
        assert(!moved.prompt.includes(scene.direction.props));
        assert(!moved.prompt.includes(scene.direction.lighting));
        assert.equal(moved.provenance.environmentContext.sceneDetails, false);
    }
    const other = build({
        state, scene, shot: {
            ...shot, id: 'other', camera: 'Wide view', startingFrame: 'Ada standing beside the control panel'
        }, provider: 'cloudflare', kind: 'image'
    });
    assert.equal(other.provenance.environmentContext.location, x.provenance.environmentContext.location);
    assert(other.prompt.includes('Wide view'));
    assert(!other.prompt.includes('Medium side angle'));
    const object = build({
        state, scene, shot: {
            ...shot, characterIds: [], composition: 'Speaker at upper center', camera: 'Insert shot', framing: 'Tight on speaker', startingFrame: 'Wall speaker grille', visualAction: 'Speaker sounds later'
        }, provider: 'cloudflare', kind: 'image'
    });
    assert.deepEqual(object.selection.referenceIds, []);
    assert(!object.prompt.includes('Ada'));
    assert(!object.prompt.includes('Ben'));
    assert(!object.prompt.includes('technicians'));
    const unknown = build({
        state: {
            ...state, world: 'Cinematic realism'
        }, scene: {
            ...scene, direction: {}
        }, shot, provider: 'cloudflare', kind: 'image'
    });
    assert.equal(unknown.provenance.environmentContext.source, 'unavailable');
    assert(!unknown.prompt.includes('Physical setting: Cinematic realism'));
    const video8 = build({
        state, scene, shot, provider: 'modal-ltx', kind: 'video'
    }), video7 = build({
        state, scene, shot: {
            ...shot, promptRecipe: 'film-bible-7'
        }, provider: 'modal-ltx', kind: 'video'
    });
    assert.equal(video8.prompt, video7.prompt, 'LTX instruction text is not restructured');
    const store = {
        StudioError, loadStudio: async (u, w) => { assert.equal(u, 'owner'); assert.equal(w, 'workspace'); return {
            state
        }; }, referenceData: async (w, id) => { assert.equal(w, 'workspace'); assert(['ra', 'rb'].includes(id)); return {
            data: pixels.toString('base64'), mimeType: 'image/png'
        }; }
    };
    let sent, fetches = 0;
    const cloud = loadTs('lib/studio/cloudflare.ts', {
        './store': store, '@/lib/env': {
            getEnvValue: n => ({
                CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32), CLOUDFLARE_API_TOKEN: 'offline-test-token'
            })[n[0]] || ''
        }, '@/lib/supabase-storage': {
            uploadToSupabaseStorage: async () => ({
                publicUrl: 'https://example.invalid/mock-output.png'
            })
        }, fetch: async (url, init) => { fetches++; assert(url.endsWith('@cf/black-forest-labs/flux-2-klein-4b')); sent = init.body; assert(!Object.keys(init.headers).some(k => k.toLowerCase() === 'content-type')); return Response.json({
            result: {
                image: pixels.toString('base64')
            }
        }); }
    });
    const preparer = loadTs('lib/studio/shot-request.ts', {
        './store': store
    });
    const prepared = await preparer.prepareFluxShot({
        userId: 'owner', workspaceId: 'workspace', sceneId: 'scene', shotId: 'shot'
    });
    const multipart = await cloud.prepareCloudflareImageRequest('workspace', prepared.request);
    assert(multipart.form.get('prompt').startsWith(prepared.request.prompt + '\n'));
    assert(multipart.prompt.includes('Reference input mapping (zero-based image numbers, do not blend characters): image 0 = Ada.'));
    assert(multipart.prompt.includes('authored wardrobe takes priority over reference clothing'));
    const metadata = await sharp(Buffer.from(await multipart.form.get('input_image_0').arrayBuffer())).metadata();
    assert.equal(metadata.height, 511);
    assert(metadata.width < 512);
    assert(Math.abs(metadata.width / metadata.height - .75) < .005);
    assert.deepEqual([...multipart.form.keys()], ['input_image_0', 'prompt', 'width', 'height', 'seed']);
    await cloud.startCloudflareImage('workspace', prepared.request);
    assert.equal(sent.get('prompt'), multipart.prompt);
    assert.equal(sent.get('seed'), String(multipart.seed));
    assert.equal(fetches, 1);
    const longText = 'Complete authored instruction '.repeat(400) + 'KEEP_FINAL_RED_HANDLE';
    const tail = await cloud.prepareCloudflareImageRequest('workspace', {
        ...prepared.request, prompt: longText
    });
    assert(tail.prompt.startsWith(longText));
    assert(tail.prompt.includes('KEEP_FINAL_RED_HANDLE'));
    const multi = {
        ...shot, characterIds: ['b', 'a']
    };
    const correction = build({ state, scene, shot: multi, provider: 'cloudflare', kind: 'image', correction: {
        characterId: 'b', identityInstruction: 'Retain Ben curly hair', wardrobeInstruction: 'Retain the gray shirt'
    } });
    assert(correction.prompt.includes('Identity correction for Ben: Retain Ben curly hair'));
    assert(correction.prompt.includes('Wardrobe correction for Ben: Retain the gray shirt'));
    state = {
        ...state, scenes: [{
                ...scene, plannedShots: [multi]
            }]
    };
    const two = await preparer.prepareFluxShot({
        userId: 'owner', workspaceId: 'workspace', sceneId: 'scene', shotId: 'shot'
    });
    assert.deepEqual(two.request.referenceIds, ['rb', 'ra']);
    const twoForm = await cloud.prepareCloudflareImageRequest('workspace', two.request);
    assert(twoForm.prompt.includes('image 0 = Ben; image 1 = Ada'));
    assert.equal(twoForm.referenceMetadata.length, 2);
    const refs = loadTs('lib/studio/storyboard-approval.ts');
    const originalScene = {
        ...scene, plannedShots: [shot]
    };
    const first = refs.storyboardRequirements({
        ...state, scenes: [originalScene]
    }, originalScene, shot).fingerprint;
    assert.notEqual(first, refs.storyboardRequirements({
        ...state, world: 'Hospital', scenes: [originalScene]
    }, originalScene, shot).fingerprint);
    assert.notEqual(first, refs.storyboardRequirements({
        ...state, scenes: [originalScene]
    }, originalScene, {
        ...shot, startingFrame: 'Ada seated at a different desk'
    }).fingerprint);
    console.log('PASS: ordered v8 frame hierarchy, lab/office/hospital/street isolation, continuity/camera variation, exact cast/object references, override scoping, no narrative leakage, unchanged LTX body, actual multipart bytes/mapping/seed/no truncation and freshness. Mock provider only; no inference.');
})().catch(e => { console.error(e); process.exitCode = 1; });
