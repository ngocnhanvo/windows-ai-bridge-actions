// Fixed-purpose Windows desktop actions. No remote shell or arbitrary path.
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sanitizeUiLabel } from './ui-snapshot.mjs';

const scripts={
  'browser.chrome.open-extensions': {
    process:'chrome',
    file:fileURLToPath(new URL('../scripts/Open-ChromeExtensionsTab.ps1',import.meta.url)),
    args:[],timeout:12000
  },
  'browser.extension.reload': {
    process:'chrome',file:fileURLToPath(new URL('../scripts/Reload-ChromeExtension.ps1',import.meta.url)),
    args:[],timeout:25000
  },
  'desktop.excel.open': {
    process:'excel',file:fileURLToPath(new URL('../scripts/Excel-Bridge.ps1',import.meta.url)),
    args:['-Action','Open'],timeout:20000
  },
  'desktop.excel.inspect': {
    process:'excel',file:fileURLToPath(new URL('../scripts/Excel-Bridge.ps1',import.meta.url)),
    args:['-Action','Inspect'],timeout:15000
  }
};
const CODE=/^[A-Z][A-Z0-9_]{2,64}$/;

export function sanitizeWindowsAction(action,raw) {
  if(!Object.hasOwn(scripts,action) || !raw || typeof raw!=='object'||Array.isArray(raw)
    || !['ok','unavailable','denied','error'].includes(raw.status)
    || !CODE.test(raw.code??''))return {status:'error',result:{code:'WINDOWS_ACTION_INVALID_RESPONSE'}};
  const result={code:raw.code};
  if(action==='browser.extension.reload' && raw.data && typeof raw.data==='object'){
    const bound=value=>Number.isSafeInteger(value)&&value>=0?Math.min(value,100):0;
    result.managerWindow=raw.data.managerWindow===true;
    result.targetMatches=bound(raw.data.targetMatches);
    result.reloadButtons=bound(raw.data.reloadButtons);
    result.buttonControlsInCard=bound(raw.data.buttonControlsInCard);
    result.reloadSemanticMatches=bound(raw.data.reloadSemanticMatches);
    result.reloadInvokable=bound(raw.data.reloadInvokable);
    result.globalReloadCandidates=bound(raw.data.globalReloadCandidates);
    result.spatialReloadMatches=bound(raw.data.spatialReloadMatches);
    result.legacyReloadInvoked=raw.data.legacyReloadInvoked===true;
    result.geometricReloadCandidateCount=bound(raw.data.geometricReloadCandidateCount);
    result.geometricReloadInvoked=raw.data.geometricReloadInvoked===true;
    result.targetRectValid=raw.data.targetRectValid===true;
    for (const key of ['foregroundChrome','titleMatched','omniboxFound','omniboxReadable','omniboxMatches'])
      result[key]=raw.data[key]===true;
    result.chromeWindowCount=bound(raw.data.chromeWindowCount);
    result.developerModeToggleFound=raw.data.developerModeToggleFound===true;
    result.developerModeToggled=raw.data.developerModeToggled===true;
  }
  if(action==='desktop.excel.inspect' && raw.status==='ok' && raw.code==='EXCEL_WORKBOOKS'){
    const data=raw.data;
    const total=Number.isSafeInteger(data?.total)&&data.total>=0?data.total:0;
    result.totalWorkbooks=Math.min(total,10000);
    result.workbooks=Array.isArray(data?.workbooks)?data.workbooks.slice(0,12).map(b=>({
      name:sanitizeUiLabel(b?.name),
      active:b?.active===true,
      sheets:Array.isArray(b?.sheets)?b.sheets.slice(0,20).map(s=>sanitizeUiLabel(s?.name)).filter(Boolean):[]
    })).filter(b=>b.name):[];
    result.note='Workbook and sheet names only; no paths, workbook cells, formulas or credentials';
  }
  return {status:raw.status,result};
}

export function runWindowsAction(action,config,run=execFile,platform=process.platform) {
  const scope=scripts[action];
  if(!scope)return Promise.resolve({status:'denied',result:{code:'ACTION_NOT_ALLOWED'}});
  if(config.desktop?.enabled===false)return Promise.resolve({
    status:'denied',result:{code:'DESKTOP_DISABLED'}
  });
  if(config.desktop?.deniedProcesses?.includes(scope.process))return Promise.resolve({
    status:'denied',result:{code:'APPLICATION_BLOCKED'}
  });
  if(platform!=='win32')return Promise.resolve({
    status:'unavailable',result:{code:'WINDOWS_ONLY'}
  });
  return new Promise(resolve=>{
    run('powershell.exe',['-NoProfile','-NonInteractive','-File',scope.file,...scope.args],
      {timeout:scope.timeout,windowsHide:true,maxBuffer:16384},
      (error,stdout)=>{
        if(error) {
          const timedOut=error.killed||error.code==='ETIMEDOUT';
          const code=timedOut?'WINDOWS_ACTION_TIMEOUT':'WINDOWS_ACTION_EXECUTION_FAILED';
          resolve({status:'unavailable',result:{
            code,
            ...(timedOut?{}:{exitCode:Number.isSafeInteger(error.code)?error.code:null})
          }});
          return;
        }
        try {
          resolve(sanitizeWindowsAction(action,JSON.parse(stdout.trim())));
        } catch {
          resolve({status:'unavailable',result:{code:'WINDOWS_ACTION_INVALID_OUTPUT'}});
        }
      });
  });
}
