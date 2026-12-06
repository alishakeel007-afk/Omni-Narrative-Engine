// Exercise the real wrapper with a shell-local Python stub. No Modal process runs.
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawnSync}=require('node:child_process');
if(process.platform!=='win32'){console.log('SKIP: PowerShell wrapper check requires Windows.');process.exit(0);}
const directory=fs.mkdtempSync(path.join(os.tmpdir(),'omni-modal-wrapper-'));
const literal=value=>"'"+value.replace(/'/g,"''")+"'";
try{
 for(const [action,verb,reference] of [['Smoke','run','workers.video.download_models::smoke'],['Download','run','workers.video.download_models'],['Deploy','deploy','workers.video.app']]){
  const output=path.join(directory,action+'.json');
  const command=`function python { [IO.File]::WriteAllText(${literal(output)},(ConvertTo-Json -InputObject @($args))); $global:LASTEXITCODE=0 }
& ${literal(path.join(process.cwd(),'scripts/modal-distilled.ps1'))} -Action ${action} -CostsApproved`;
  const result=spawnSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-Command',command],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  const args=JSON.parse(fs.readFileSync(output,'utf8'));
  assert.deepEqual(args,['-X','utf8','-m','modal',verb,'--profile','alishakeel2101','--env','main','-m',reference,...(action==='Download'?['--download']:[])]);
 }
 console.log('PASS: Smoke/Download/Deploy use canonical module-mode references and independent account/environment; Python is stubbed and no remote action executes.');
}finally{
 const resolved=path.resolve(directory);
 assert.equal(path.dirname(resolved),path.resolve(os.tmpdir()));assert(path.basename(resolved).startsWith('omni-modal-wrapper-'));
 fs.rmSync(resolved,{recursive:true,force:true});
}
