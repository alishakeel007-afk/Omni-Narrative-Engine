const assert = require('node:assert/strict');
const { loadTs } = require('../scripts/test-studio.cjs');
const { readBoundedMultipart } = loadTs('lib/studio/bounded-multipart.ts', {'./store':{StudioError:class extends Error{constructor(message,status=400){super(message);this.status=status}}}});
const request = body => new Request('http://localhost/upload', { method: 'POST', body, duplex: 'half', headers: {'content-type':'multipart/form-data; boundary=bound'} });
(async () => {
  const form = new FormData(); form.set('name', 'Ada'); form.set('file', new File(['image'], 'a.png', {type:'image/png'}));
  const normal = await readBoundedMultipart(new Request('http://localhost/upload',{method:'POST',body:form}), 4096);
  assert.equal(normal.get('name'), 'Ada'); assert.equal(normal.get('file').name, 'a.png');
  const early = new Request('http://localhost/upload',{method:'POST',headers:{'content-type':'multipart/form-data; boundary=bound','content-length':'4097'},body:'x'});
  await assert.rejects(readBoundedMultipart(early,4096), e => e.status===413);
  const stream = new ReadableStream({start(controller){controller.enqueue(new Uint8Array(3000));controller.enqueue(new Uint8Array(3000));controller.close();}});
  await assert.rejects(readBoundedMultipart(request(stream),4096), e => e.status===413);
  await assert.rejects(readBoundedMultipart(request('malformed'),4096), e => e.status===400);
  const multiple = new FormData(); multiple.append('file',new File(['a'],'a')); multiple.append('file',new File(['b'],'b'));
  await assert.rejects(readBoundedMultipart(new Request('http://localhost/upload',{method:'POST',body:multiple}),4096), e => e.status===400);
  console.log('PASS: bounded multipart normal, declared oversized, chunked oversized, malformed and multiple-file requests.');
})().catch(error=>{console.error(error);process.exitCode=1;});
