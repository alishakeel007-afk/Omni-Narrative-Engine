// Real HTTP download through the application's actual export link, local media only.
const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const{chromium}=require('playwright'),esbuild=require('esbuild');
const out=path.resolve('deliverables/final-qa');
(async()=>{
  const state=JSON.parse(fs.readFileSync(path.join(out,'browser-state.json'),'utf8'));
  const bundle=await esbuild.build({stdin:{resolveDir:process.cwd(),sourcefile:'download-qa.tsx',loader:'tsx',contents:`import React from'react';import{createRoot}from'react-dom/client';import{EditStep}from'./components/film/edit-step';const state=${JSON.stringify(state)};createRoot(document.getElementById('root')!).render(<EditStep projectId="qa" state={state as any} onState={()=>{}} onEdit={async()=>false} onBackToGenerate={()=>{}}/>);`},bundle:true,write:false,platform:'browser',format:'iife',jsx:'automatic',alias:{'@':process.cwd()},define:{'process.env.NODE_ENV':'"test"','process.env':'{}'}});
  const css=['.scratch-local/final-qa-tailwind.css','app/public.css','app/studio.css'].map(p=>fs.readFileSync(p,'utf8')).join('\n');
  const html='<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>';
  const server=http.createServer((req,res)=>{
    const url=new URL(req.url,'http://127.0.0.1');
    if(url.searchParams.get('exportId')==='export'&&url.searchParams.get('download')==='1'){const bytes=fs.readFileSync(path.join(out,'mixed-duration-film.mp4'));res.writeHead(200,{'Content-Type':'video/mp4','Content-Disposition':'attachment; filename="mixed-duration-film.mp4"','Content-Length':bytes.length});res.end(bytes);return;}
    if(url.searchParams.get('shotVideoId')){const name=url.searchParams.get('shotVideoId');if(!['short','two','five','seven','nine','twelve'].includes(name)){res.writeHead(404).end();return;}const bytes=fs.readFileSync(path.join(out,name+'.mp4'));const range=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range||'');if(range){const start=Number(range[1]),end=range[2]?Math.min(Number(range[2]),bytes.length-1):bytes.length-1;res.writeHead(206,{'Content-Type':'video/mp4','Content-Range':`bytes ${start}-${end}/${bytes.length}`,'Content-Length':end-start+1,'Accept-Ranges':'bytes'});res.end(bytes.subarray(start,end+1));}else{res.writeHead(200,{'Content-Type':'video/mp4','Content-Length':bytes.length,'Accept-Ranges':'bytes'});res.end(bytes);}return;}
    res.writeHead(200,{'Content-Type':'text/html'}).end(html);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await chromium.launch({headless:true});
  try{const page=await browser.newPage({acceptDownloads:true});const origin=`http://127.0.0.1:${server.address().port}`;await page.route('**/*',route=>route.request().url().startsWith(origin)?route.continue():route.abort());page.setDefaultTimeout(10000);page.on('pageerror',e=>console.error(e.message));await page.goto(origin);await page.addStyleTag({content:css});await page.addScriptTag({content:bundle.outputFiles[0].text});await page.getByRole('button',{name:'Export',exact:true}).click();const link=page.getByRole('link',{name:'Download Film'});assert.match(await link.getAttribute('href'),/exportId=export&download=1/);const[download]=await Promise.all([page.waitForEvent('download'),link.click()]);await download.saveAs(path.join(out,'browser-downloaded-film.mp4'));assert.deepEqual(fs.readFileSync(path.join(out,'browser-downloaded-film.mp4')),fs.readFileSync(path.join(out,'mixed-duration-film.mp4')));console.log('PASS: actual local HTTP download through the real owner-route export link; downloaded MP4 bytes match the rendered film. Authentication of that route is tested separately.');}
  finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
})().catch(e=>{console.error(e);process.exitCode=1;});
