// Fixed-purpose Windows desktop actions. No remote shell or arbitrary path.
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sanitizeUiLabel } from './ui-snapshot.mjs';
import { parseExcelRange, validateExcelReadTarget } from './protocol.mjs';

const scripts={
  'agent.relay.cleanup': {
    process:'node',
    file:fileURLToPath(new URL('../scripts/Cleanup-LegacyBrowserHost.ps1',import.meta.url)),
    args:[],timeout:12000
  },
  'browser.chrome.open-extensions': {
    process:'chrome',
    file:fileURLToPath(new URL('../scripts/Open-ChromeExtensionsTab.ps1',import.meta.url)),
    args:[],timeout:12000
  },
  'browser.extension.reload': {
    process:'chrome',file:fileURLToPath(new URL('../scripts/Reload-ChromeExtension.ps1',import.meta.url)),
    args:[],timeout:25000
  },
  'browser.ancotrading.export.open': {
    process:'chrome',file:fileURLToPath(new URL('../scripts/Open-AncoTradingExport.ps1',import.meta.url)),
    args:[],timeout:15000
  },
  'desktop.excel.open': {
    process:'excel',file:fileURLToPath(new URL('../scripts/Excel-Bridge.ps1',import.meta.url)),
    args:['-Action','Open'],timeout:20000
  },
  'desktop.excel.open.latest-ancotrading-export': {
    process:'excel',file:fileURLToPath(new URL('../scripts/Open-Latest-AncoTradingExport.ps1',import.meta.url)),
    args:[],timeout:25000
  },
  'desktop.excel.inspect': {
    process:'excel',file:fileURLToPath(new URL('../scripts/Excel-Bridge.ps1',import.meta.url)),
    args:['-Action','Inspect'],timeout:15000
  },
  'desktop.excel.read': {
    process:'excel',file:fileURLToPath(new URL('../scripts/Excel-Bridge.ps1',import.meta.url)),
    args:['-Action','Read'],timeout:25000
  },
  'desktop.excel.selftest': {
    process:'excel',file:fileURLToPath(new URL('../scripts/Excel-Bridge.ps1',import.meta.url)),
    args:['-Action','SelfTest'],timeout:25000
  }
};
const CODE=/^[A-Z][A-Z0-9_]{2,64}$/;

// Explicitly requested cells only; preserve ordinary formulas and numeric values.
function cleanExcelText(v,max=160) {
  if (typeof v!=='string') return '';
  if (/(?:https?:\/\/|file:\/\/|[A-Za-z]:[\\/]|\\\\|\[[^\]]+\.(?:xlsx?|xlsm|xlsb|csv)\])/i.test(v)) return '[external reference redacted]';
  return v.replace(/[\u0000-\u001f\u007f]+/g,' ')
    .replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g,'[email]')
    .replace(/\b(?:[A-F0-9]{24,}|eyJ[A-Za-z0-9_.-]{20,}|gh[pousr]_[A-Za-z0-9_]{12,}|sk-[A-Za-z0-9_-]{12,})\b/gi,'[redacted]')
    .replace(/\b(?:password|passwd|api[_ -]?key|token|secret)\s*[:=]\s*[^\s,;]+/gi,'[redacted]')
    .slice(0,max);
}
const finite=v=>typeof v==='number'&&Number.isFinite(v)?v:null;
const cellValue=v=>v===null||typeof v==='boolean'?v:typeof v==='number'?finite(v):cleanExcelText(v);
export function sanitizeWindowsAction(action,raw) {
  if(!Object.hasOwn(scripts,action) || !raw || typeof raw!=='object'||Array.isArray(raw)
    || !['ok','unavailable','denied','error'].includes(raw.status)
    || !CODE.test(raw.code??''))return {status:'error',result:{code:'WINDOWS_ACTION_INVALID_RESPONSE'}};
  const result={code:raw.code};
  if(action==='browser.ancotrading.export.open' && raw.data && typeof raw.data==='object'){
    const bound=value=>Number.isSafeInteger(value)&&value>=0?Math.min(value,20):0;
    result.matches=bound(raw.data.matches);
    result.invoked=raw.data.invoked===true;
    result.foregroundChrome=raw.data.foregroundChrome===true;
  }
  if(action==='desktop.excel.open.latest-ancotrading-export' && raw.data && typeof raw.data==='object'){
    result.workbookName=sanitizeUiLabel(raw.data.workbookName);
  }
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
  if(action==='desktop.excel.read' && raw.status==='ok' && raw.code==='EXCEL_RANGE_READ'){
    const data=raw.data;
    let bounds;
    try { bounds=parseExcelRange(data?.range); } catch { return {status:'error',result:{code:'EXCEL_INVALID_RANGE_RESPONSE'}}; }
    if(!Array.isArray(data?.cells)||data.cells.length!==bounds.count)
      return {status:'error',result:{code:'EXCEL_INVALID_RANGE_RESPONSE'}};
    const seen=new Set();
    const cells=[];
    for(const c of data.cells){
      let pos;
      try { pos=parseExcelRange(c?.address); } catch { return {status:'error',result:{code:'EXCEL_INVALID_RANGE_RESPONSE'}}; }
      if(pos.count!==1 || pos.c1<bounds.c1 || pos.c1>bounds.c2 || pos.r1<bounds.r1 || pos.r1>bounds.r2 || seen.has(c.address))
        return {status:'error',result:{code:'EXCEL_INVALID_RANGE_RESPONSE'}};
      seen.add(c.address);
      cells.push({address:c.address,value:cellValue(c.value),text:cleanExcelText(c.text),
        formula:c.hasFormula===true?cleanExcelText(c.formula):null,
        numberFormat:cleanExcelText(c.numberFormat,80),bold:c.bold===true,
        horizontalAlignment:finite(c.horizontalAlignment),verticalAlignment:finite(c.verticalAlignment),
        merged:c.merged===true,mergeArea:typeof c.mergeArea==='string'&&/^[A-Z]{1,3}[0-9]{1,7}(?::[A-Z]{1,3}[0-9]{1,7})?$/.test(c.mergeArea)?c.mergeArea:null,
        rowHeight:finite(c.rowHeight),columnWidth:finite(c.columnWidth)});
    }
    result.range=data.range;
    result.cells=cells;
    result.note='Requested range only; strings are bounded and common sensitive patterns redacted. Results persist in the private control issue.';
  }
  if(action==='desktop.excel.selftest' && raw.status==='ok' && raw.code==='EXCEL_SELFTEST_PASS'){
    for(const key of ['value','formula','numberFormat','bold','merge'])result[key]=raw.data?.[key]===true;
    if(!Object.keys(result).filter(k=>k!=='code').every(k=>result[k]))
      return {status:'error',result:{code:'EXCEL_SELFTEST_INVALID_RESULT'}};
  }
  return {status:raw.status,result};
}

export function runWindowsAction(action,config,run=execFile,platform=process.platform,target={}) {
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
  const args=[...scope.args];
  if(action==='desktop.excel.read'){
    try { validateExcelReadTarget(target); } catch {
      return Promise.resolve({status:'denied',result:{code:'BAD_EXCEL_TARGET'}});
    }
    args.push('-WorkbookName',target.workbookName,'-SheetName',target.sheetName,'-RangeAddress',target.range);
  }
  return new Promise(resolve=>{
    run('powershell.exe',['-NoProfile','-NonInteractive','-File',scope.file,...args],
      {timeout:scope.timeout,windowsHide:true,maxBuffer:action==='desktop.excel.read'?131072:16384},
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
          const raw=JSON.parse(stdout.trim());
          if(action==='desktop.excel.read' && raw.status==='ok' && (raw.code!=='EXCEL_RANGE_READ'||raw.data?.range!==target.range))
            resolve({status:'error',result:{code:'EXCEL_INVALID_RANGE_RESPONSE'}});
          else resolve(sanitizeWindowsAction(action,raw));
        } catch {
          resolve({status:'unavailable',result:{code:'WINDOWS_ACTION_INVALID_OUTPUT'}});
        }
      });
  });
}
