const assert=require('node:assert/strict');
const{loadTs}=require('../scripts/test-studio.cjs');
class StudioError extends Error{constructor(message,status=400){super(message);this.status=status;}}
let user={id:'owner'},calls=0;
const old=process.env.NEXT_PUBLIC_SUPABASE_URL;process.env.NEXT_PUBLIC_SUPABASE_URL='https://storage.example';
const route=loadTs('app/api/studio/[id]/media/route.ts',{
  'next/server':{NextResponse:{json:(body,init)=>({status:init.status,json:async()=>body})}},
  '@/lib/supabase/server':{createClient:async()=>({auth:{getUser:async()=>({data:{user}})}})},
  '@/lib/studio/store':{StudioError,loadStudio:async id=>{if(id!=='owner')throw new StudioError('Not found',404);return{project:{id:'w'},state:{scenes:[],exports:[{id:'e',url:'https://storage.example/film.mp4',name:'Film "title"\r\n.mp4'}]}}}},
  '@/lib/prisma':{prisma:{}},'@/lib/studio/ltx':{mediaSource:url=>({url,headers:{}})},
  fetch:async(_url,options)=>{calls++;assert.equal(options.headers.Range,'bytes=0-4');return new Response('video',{status:206,headers:{'content-type':'video/mp4','content-range':'bytes 0-4/5'}})}
});
(async()=>{try{const ctx={params:Promise.resolve({id:'w'})};const get=id=>route.GET(new Request('http://localhost/media?exportId='+id+'&download=1',{headers:{range:'bytes=0-4'}}),ctx);const result=await get('e');assert.equal(result.status,206);assert.match(result.headers.get('content-disposition'),/^attachment;/);assert(!/[\r\n]/.test(result.headers.get('content-disposition')));assert.equal(result.headers.get('cache-control'),'private, no-store');assert.equal(await result.text(),'video');assert.equal((await get('missing')).status,404);user={id:'other'};assert.equal((await get('e')).status,404);user=null;assert.equal((await get('e')).status,401);assert.equal(calls,1);console.log('PASS: owner-scoped export attachment, safe filename, range forwarding, private caching and unauthorized/missing refusal.');}finally{if(old===undefined)delete process.env.NEXT_PUBLIC_SUPABASE_URL;else process.env.NEXT_PUBLIC_SUPABASE_URL=old;}})().catch(e=>{console.error(e);process.exitCode=1});
