const { loadTs } = require('../scripts/test-studio.cjs');
const { renderClips } = loadTs('lib/film/edit.ts');
const take = (id, shotId) => ({ id, sceneId:'scene', shotId, status:'complete', assetId:id, assetUrl:`https://demo.supabase.co/${id}.mp4`, duration:2, prompt:'', createdAt:'now' });
const state = { scenes:[{id:'scene',title:'Scene',takes:[]}], shotVideoTakes:[take('red','p1'),take('blue','p2')] };
const clips = [
  { id:'a',sceneId:'scene',shotId:'p1',sourceTakeId:'red',sourceIn:0.25,sourceOut:1.25,clipVolume:1,texts:[{text:'Shot one',x:0.5,y:0.8,size:36,color:'#ffffff',start:0,end:0.8}] },
  { id:'b',sceneId:'scene',shotId:'p2',sourceTakeId:'blue',sourceIn:0.5,sourceOut:1.5,clipVolume:1 },
];
process.stdout.write(JSON.stringify(renderClips(state, clips)));
