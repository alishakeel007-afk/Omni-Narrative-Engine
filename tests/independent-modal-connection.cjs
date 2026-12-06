const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {connect}=require('../scripts/connect-modal-distilled.cjs');
const {spawnSync}=require('node:child_process');
if(process.platform==='win32'){
 const blocked=spawnSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',path.join(process.cwd(),'scripts/modal-distilled.ps1'),'-Action','Download'],{encoding:'utf8'});
 assert.notEqual(blocked.status,0);
 assert.match(blocked.stdout+blocked.stderr,/CostsApproved/,'Paid download must stop before Modal without explicit cost approval');
}
const directory=fs.mkdtempSync(path.join(os.tmpdir(),'omni-modal-connection-'));
try{
 const original='OTHER_SETTING="preserved"\r\nSTUDIO_VIDEO_BACKEND="modal-ltx"\r\nSTUDIO_LTX_URL="https://partner.example"\r\nSTUDIO_LTX_TOKEN="fixture-partner"\r\n';
 fs.writeFileSync(path.join(directory,'.env.local'),original);
 fs.writeFileSync(path.join(directory,'.env.local.partner-rollback'),original.split('\r\n').filter(line=>line.startsWith('STUDIO_')).join('\n'));
 fs.writeFileSync(path.join(directory,'.env.modal-distilled.secret'),'STUDIO_LTX_TOKEN='+Buffer.alloc(32,42).toString('base64')+'\n');
 assert.throws(()=>connect(directory,'https://fixture.modal.run',false),/Review and archive/);
 assert.throws(()=>connect(directory,'https://not-modal.example',true),/root HTTPS/);
 assert.equal(fs.readFileSync(path.join(directory,'.env.local'),'utf8'),original);
 connect(directory,'https://fixture.modal.run',true);
 const changed=fs.readFileSync(path.join(directory,'.env.local'),'utf8');
 assert(changed.includes('OTHER_SETTING="preserved"\r\n'));
 assert(changed.includes('STUDIO_LTX_URL="https://fixture.modal.run"'));
 assert(changed.includes('STUDIO_LTX_DISTILLED_URL="https://fixture.modal.run"'));
 assert(!changed.includes('fixture-partner'));
 connect(directory,undefined,true,true);
 const restored=fs.readFileSync(path.join(directory,'.env.local'),'utf8');
 assert(restored.includes('STUDIO_LTX_URL="https://partner.example"'));
 assert(restored.includes('STUDIO_LTX_TOKEN="fixture-partner"'));
 assert(!restored.includes('STUDIO_LTX_DISTILLED_URL'));
 console.log('PASS: local-only connection validation, explicit historical-job review, private token loading, unrelated settings/newline preservation and partner rollback. Temporary fixtures only.');
}finally{
 const resolved=path.resolve(directory);
 assert.equal(path.dirname(resolved),path.resolve(os.tmpdir()));
 assert(path.basename(resolved).startsWith('omni-modal-connection-'));
 fs.rmSync(resolved,{recursive:true,force:true});
}
