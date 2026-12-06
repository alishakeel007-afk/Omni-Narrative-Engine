const assert = require('node:assert/strict');
const { loadTs } = require('../scripts/test-studio.cjs');
class StudioError extends Error { constructor(message, status=400) { super(message); this.status=status; } }
let commands=[], files={}, cleanup=0, outputAudio=true, outputDuration=0.01, outputSize=500;
const video = (size) => { const b=Buffer.alloc(size); b.write('ftyp',4); return b; };
const fit = loadTs('lib/studio/video-storage.ts', {
  './store': { StudioError },
  'node:child_process': { execFile() {} },
  'node:util': { promisify: () => async (command, args) => {
    commands.push(command);
    if(command==='ffmpeg'){if(args.at(-1)!=='-') files[args.at(-1)]=video(outputSize);return {stdout:''};}
    const output=args.at(-1).includes('compressed');
    return {stdout:JSON.stringify({format:{duration:output ? outputDuration : 0.01},streams:[{codec_type:'video',width:640,height:360}, ...(!output || outputAudio ? [{codec_type:'audio'}] : [])]})};
  } },
  'node:fs/promises': { mkdtemp:async()=>'/temp/job',writeFile:async(p,b)=>{files[p]=b},readFile:async p=>files[p],rm:async()=>{cleanup++} },
}).fitMp4ToStorage;
(async()=>{
  const small=video(500); assert.equal(await fit(small,1000),small); assert.equal(commands.length,0);
  const result=await fit(video(2000),1000); assert.equal(result.length,500); assert.deepEqual(commands,['ffprobe','ffmpeg','ffprobe','ffmpeg']); assert.equal(cleanup,1);
  outputAudio=false; await assert.rejects(()=>fit(video(2000),1000),/compression or verification failed/i); assert.equal(cleanup,2);
  outputAudio=true; outputSize=1001; await assert.rejects(()=>fit(video(2000),1000),/compression or verification failed/i);
  await assert.rejects(()=>fit(Buffer.from('not a video'),1000),/not an MP4/);
  console.log('PASS: fitting skips recompression, verifies size, duration, dimensions and audio, and cleans temporary files on failure.');
})().catch(error=>{console.error(error);process.exitCode=1;});
