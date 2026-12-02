import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const helper=fileURLToPath(new URL('../scripts/Inspect-Anco1TestTransfer.ps1',import.meta.url));
const safeId=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
const safeQty=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=1e12;
const codes=new Set(['BAD_TRANSFER_TARGET','IIS_SITE_UNVERIFIED','IIS_NO_SITES','IIS_NO_PORT_80','LOCAL_HTTP_NO_LISTENER','LOCAL_HTTP_MULTIPLE','LOCAL_HTTP_HTTP_SYS','LOCAL_HTTP_SYS_QUEUE_UNAVAILABLE','LOCAL_HTTP_SYS_QUEUE_UNVERIFIED','LOCAL_HTTP_SYS_QUEUE_AMBIGUOUS','LOCAL_HTTP_SYS_IIS_EXPRESS_CANDIDATE','LOCAL_HTTP_SYS_IIS_WORKER_CANDIDATE','LOCAL_HTTP_SYS_OTHER_CANDIDATE','LOCAL_HTTP_IIS_EXPRESS','LOCAL_HTTP_IIS_WORKER','LOCAL_HTTP_APACHE','LOCAL_HTTP_NGINX','LOCAL_HTTP_CADDY','LOCAL_HTTP_NODE','LOCAL_HTTP_DOTNET','LOCAL_HTTP_PHP','LOCAL_HTTP_PYTHON','LOCAL_HTTP_OTHER','LOCAL_HTTP_UNAVAILABLE','IIS_BINDING_UNVERIFIED','IIS_SITE_AMBIGUOUS','IIS_SITE_STOPPED','IIS_APP_NOT_REGISTERED','IIS_APP_UNVERIFIED','TEST_DB_UNVERIFIED','TRANSFER_NOT_FOUND','TRANSFER_AMBIGUOUS','TRANSFER_STATE','TRANSFER_ROW_COUNT','TEST_DB_PROBE_FAILED']);
export function validateTransferProbe(raw){
  if(raw?.status!=='ok'||raw.code!=='TEST_TRANSFER_VERIFIED')
    return {status:'unavailable',result:{code:codes.has(raw?.code)?raw.code:'TEST_DB_PROBE_FAILED'}};
  if(!safeId(raw.masterId)||!['SOANTHAO','DANHAN','HIEULUC'].includes(raw.state)||!Array.isArray(raw.rows)||raw.rows.length<1||raw.rows.length>1000||
     raw.rows.some(r=>!safeId(r?.id)||!safeQty(r.requested)||!safeQty(r.actual))||
     new Set(raw.rows.map(r=>r.id)).size!==raw.rows.length)
    return {status:'unavailable',result:{code:'TEST_DB_PROBE_FAILED'}};
  const rows=raw.rows.map(({id,requested,actual})=>({id,requested,actual}));
  return {status:'ok',result:{code:'TEST_TRANSFER_VERIFIED',database:'emanAnco2Test',state:raw.state,rowCount:rows.length,
    totalRequested:rows.reduce((s,r)=>s+r.requested,0),totalActual:rows.reduce((s,r)=>s+r.actual,0)},
    // This guard is kept in local relay memory; never publish IDs or the connection.
    guard:{masterId:raw.masterId,state:raw.state,rows}};
}
export function inspectTestTransfer(documentNumber,run=execFile,platform=process.platform){
  if(typeof documentNumber!=='string'||!/^PVC\/\d{5}\/\d{2}$/.test(documentNumber))
    return Promise.resolve({status:'denied',result:{code:'BAD_TRANSFER_TARGET'}});
  if(platform!=='win32')return Promise.resolve({status:'unavailable',result:{code:'WINDOWS_ONLY'}});
  return new Promise(resolve=>{
    run('powershell.exe',['-NoProfile','-NonInteractive','-File',helper,'-DocumentNumber',documentNumber],
      {timeout:25000,windowsHide:true,maxBuffer:256000},(error,stdout)=>{
        if(error)return resolve({status:'unavailable',result:{code:'TEST_DB_PROBE_FAILED'}});
        try {resolve(validateTransferProbe(JSON.parse(stdout.trim())));}
        catch {resolve({status:'unavailable',result:{code:'TEST_DB_PROBE_FAILED'}});}
      });
  });
}
export function transferStageAllowed(action,probe){
  if(probe.status!=='ok'||!probe.guard)return false;
  const g=probe.guard;
  if(action==='browser.anco1.transfer.confirm')
    return g.state==='SOANTHAO'&&g.rows.some(r=>r.requested>=1);
  if(['browser.anco1.transfer.prepare','browser.anco1.transfer.effect'].includes(action))
    return g.state==='DANHAN'&&g.rows.some(r=>r.requested>=1)&&g.rows.every(r=>r.actual===0);
  return false;
}
