import test from 'node:test';
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import { formatCommand,parseCommand } from '../src/protocol.mjs';
import {validateConfig} from '../src/config.mjs';
import {sanitizeWindowsAction,runWindowsAction} from '../src/windows-automation.mjs';

const config=validateConfig({
  repo:'ngocnhanvo/windows-ai-bridge',issueNumber:1,
  authorizedAuthors:['ngocnhanvo'],pollIntervalMs:20000,
  browser:{enabled:false,apps:{}},
  desktop:{enabled:true,deniedProcesses:[]}
});
const command=action=>({
  id:'windows-automation-0001',sessionId:'desktop-smoke-0001',
  action,expiresAt:new Date(Date.now()+120000).toISOString()
});

test('internal relay cleanup is fixed-purpose and cannot accept arbitrary process or path',async()=>{
  const seen=[];
  const run=(exe,args,options,cb)=>{
    seen.push({exe,args,options});
    cb(null,JSON.stringify({status:'ok',code:'LEGACY_BROWSER_HOST_CLEANED',data:{stopped:1}}));
  };
  const result=await runWindowsAction('agent.relay.cleanup',config,run,'win32');
  assert.deepEqual(result,{status:'ok',result:{code:'LEGACY_BROWSER_HOST_CLEANED'}});
  assert.equal(seen.length,1);
  assert.equal(seen[0].exe,'powershell.exe');
  assert.ok(seen[0].args.some(x=>String(x).endsWith('Cleanup-LegacyBrowserHost.ps1')));
  assert.ok(!seen[0].args.some(x=>String(x).includes('processName')));
  assert.ok(!seen[0].args.some(x=>String(x).includes('browser-host.mjs')));
});

test('AncoTrading export desktop helpers are fixed-purpose and sanitized',async()=>{
  const seen=[];
  const run=(exe,args,options,cb)=>{
    seen.push({exe,args,options});
    const file=String(args.find(x=>String(x).endsWith('.ps1'))||'');
    if(file.endsWith('Open-AncoTradingExport.ps1'))
      cb(null,JSON.stringify({status:'ok',code:'ANCOTRADING_EXPORT_DIALOG_OPENED',data:{matches:1,invoked:true,foregroundChrome:true}}));
    else
      cb(null,JSON.stringify({status:'ok',code:'ANCOTRADING_EXPORT_OPENED',data:{workbookName:'DanhMucKhaiHaiQuan-test.xls'}}));
  };
  const opened=await runWindowsAction('browser.ancotrading.export.open',config,run,'win32');
  assert.deepEqual(opened,{status:'ok',result:{code:'ANCOTRADING_EXPORT_DIALOG_OPENED',matches:1,invoked:true,foregroundChrome:true}});
  const excel=await runWindowsAction('desktop.excel.open.latest-ancotrading-export',config,run,'win32');
  assert.deepEqual(excel,{status:'ok',result:{code:'ANCOTRADING_EXPORT_OPENED',workbookName:'DanhMucKhaiHaiQuan-test.xls'}});
  assert.equal(seen.length,2);
  assert.ok(seen[0].args.some(x=>String(x).endsWith('Open-AncoTradingExport.ps1')));
  assert.ok(seen[1].args.some(x=>String(x).endsWith('Open-Latest-AncoTradingExport.ps1')));
  assert.ok(seen.every(x=>!x.args.some(a=>String(a).includes('selector')||String(a).includes('Downloads'))));
});

test('AncoTrading export helper selects only the existing exact AncoTrading Chrome tab',async()=>{
  const {readFile}=await import('node:fs/promises');
  const source=await readFile(new URL('../scripts/Open-AncoTradingExport.ps1',import.meta.url),'utf8');
  assert.ok(source.includes("'An Co Emanagement 3.0'"));
  assert.ok(source.includes('SelectionItemPattern'));
  assert.ok(source.includes('ANCOTRADING_TAB_NOT_UNIQUE'));
  assert.ok(!source.includes('Start-Process'));
  assert.ok(!source.includes('chrome.exe http'));
});

test('Chrome reload and Excel commands are fixed-purpose, no arbitrary script, path, workbook or selector',()=>{
  for(const action of ['browser.extension.reload','browser.chrome.open-extensions','desktop.excel.open','desktop.excel.inspect']){
    const item=command(action);
    assert.deepEqual(parseCommand(formatCommand(item)),item);
    for(const key of ['path','script','appId','pageId','url','selector','workbook','processName','site']){
      assert.throws(()=>parseCommand(formatCommand({...item,[key]:'abc'})),
        /UNKNOWN_FIELD|APP_NOT_APPLICABLE|SITE_NOT_APPLICABLE|PROCESS_NOT_APPLICABLE/);
    }
  }
});

test('explicit Windows process denylist blocks fixed actions before invoking PowerShell',async()=>{
  for(const [action,process] of [
    ['browser.extension.reload','chrome'],
    ['browser.chrome.open-extensions','chrome'],
    ['desktop.excel.open','excel'],
    ['desktop.excel.inspect','excel'],
    ['desktop.excel.read','excel'],
    ['desktop.excel.selftest','excel']
  ]){
    const restricted=validateConfig({...config,desktop:{enabled:true,deniedProcesses:[process]}});
    const response=await runWindowsAction(action,restricted,()=>{throw Error('must not run')},'win32');
    assert.deepEqual(response,{status:'denied',result:{code:'APPLICATION_BLOCKED'}});
  }
  const desktopDisabled=validateConfig({...config,desktop:{enabled:false,deniedProcesses:[]}});
  const result=await runWindowsAction('desktop.excel.open',desktopDisabled,()=>{throw Error('must not run')},'win32');
  assert.equal(result.result.code,'DESKTOP_DISABLED');
});

test('only fixed shipped script may run; no shell, URL, GitHub payload or external path',async()=>{
  const cases=[
    ['browser.extension.reload','Reload-ChromeExtension.ps1',[]],
    ['browser.chrome.open-extensions','Open-ChromeExtensionsTab.ps1',[]],
    ['desktop.excel.open','Excel-Bridge.ps1',['-Action','Open']],
    ['desktop.excel.inspect','Excel-Bridge.ps1',['-Action','Inspect']]
  ];
  for(const [action,filename,expected] of cases){
    let called=false;
    const response=await runWindowsAction(action,config,(program,args,options,cb)=>{
      called=true;
      assert.equal(program,'powershell.exe');
      assert.deepEqual(args.slice(0,3),['-NoProfile','-NonInteractive','-File']);
      assert.ok(args[3].endsWith(filename));
      assert.deepEqual(args.slice(4),expected);
      assert.equal(options.windowsHide,true);
      assert.ok(options.timeout<=25000);
      assert.ok(options.maxBuffer<=16384);
      cb(null,JSON.stringify({status:'ok',code:'EXCEL_OPENED'}),'');
    },'win32');
    assert.equal(called,true);
    assert.equal(response.status,'ok');
  }
  const unsupported=await runWindowsAction('arbitrary.command',config,()=>{throw Error('no')},'win32');
  assert.equal(unsupported.result.code,'ACTION_NOT_ALLOWED');
});

test('Excel list sanitizer exports only workbook and sheet names, never files or cell content',()=>{
  const raw={status:'ok',code:'EXCEL_WORKBOOKS',data:{
    total:1,workbooks:[{
      name:'Business.xlsx',active:true,
      sheets:[{name:'PO Sheet'},{name:'staff@example.com'}],
      fullName:'C:\\Private\\Documents\\Business.xlsx',
      range:[['secret','should never leave PC']]
    }]
  }};
  const response=sanitizeWindowsAction('desktop.excel.inspect',raw);
  assert.equal(response.status,'ok');
  assert.deepEqual(response.result.workbooks,[{
    name:'Business.xlsx',active:true,sheets:['PO Sheet','[email]']
  }]);
  assert.equal(response.result.totalWorkbooks,1);
  assert.ok(!JSON.stringify(response).includes('C:\\Private'));
  assert.ok(!JSON.stringify(response).includes('secret'));
  assert.deepEqual(
    sanitizeWindowsAction('browser.extension.reload',{status:'ok',code:'EXTENSION_RELOAD_CLICKED',other:'private'}),
    {status:'ok',result:{code:'EXTENSION_RELOAD_CLICKED'}}
  );
  assert.equal(sanitizeWindowsAction('desktop.excel.inspect',{status:'ok',code:'../../bad'}).status,'error');
});

test('fixed Windows actions do not run on non-Windows systems',async()=>{
  const commands=['desktop.excel.open','desktop.excel.inspect','browser.extension.reload','browser.chrome.open-extensions'];
  for(const action of commands){
    const result=await runWindowsAction(action,config,
      ()=>{throw Error('Must not invoke OS helper on this test')},'linux');
    assert.equal(result.result.code,'WINDOWS_ONLY');
  }
});

test('Chrome extension reload may not spawn another profile picker or type into user tabs',async()=>{
  const script=await readFile(new URL('../scripts/Reload-ChromeExtension.ps1',import.meta.url),'utf8');
  assert.doesNotMatch(script,/\\bStart-Process\\b/i);
  assert.doesNotMatch(script,/SendKeys|--new-window|--profile-directory|Ctrl\\+T|\\^t/i);
  assert.match(script,/EXTENSION_MANAGER_NOT_ACTIVE/);
  assert.match(script,/Windows AI Bridge/);
  assert.match(script,/InvokePattern/);
  assert.match(script,/RawViewWalker/);
  assert.match(script,/TogglePattern/);
  assert.match(script,/developerModeToggled/);
});

test('New Chrome tab helper can only type a fixed internal URL into a verified existing Chrome window', async()=>{
  const script=await readFile(new URL('../scripts/Open-ChromeExtensionsTab.ps1',import.meta.url),'utf8');
  // Opening chrome.exe can trigger the profile chooser. The helper must never
  // launch a browser process, select profiles or accept a URL from GitHub.
  assert.doesNotMatch(script,/\\bStart-Process\\b|--new-window|--profile-directory|shell:execute/i);
  // Windows PowerShell 5.1 treats UTF-8 without BOM as ANSI: avoid source
  // characters outside ASCII or the helper can fail before entering try/catch.
  assert.ok([...script].every(ch=>ch.charCodeAt(0)<128));
  assert.match(script,/GetForegroundWindow/);
  assert.match(script,/ProcessName -ine 'chrome'/);
  assert.match(script,/CHROME_BROWSER_WINDOW_NOT_VERIFIED/);
  assert.match(script,/CHROME_ADDRESS_BAR_NOT_FOCUSED/);
  assert.match(script,/CHROME_FOCUS_CHANGED/);
  assert.ok(script.includes("SendWait('^t')"));
  assert.ok(script.includes("SendWait('^l')"));
  assert.ok(script.includes("$expected='chrome://extensions/'"));
  assert.ok(!script.includes("SendWait('chrome://extensions/')"));
  assert.match(script,/\$pattern\.SetValue\(\$expected\)/);
  assert.match(script,/\$pattern\.Current\.Value -ceq \$expected/);
  assert.match(script,/ToCharArray\(\)/);
  assert.match(script,/CHROME_ADDRESS_BAR_VALUE_MISMATCH/);
  assert.match(script,/CHROME_ADDRESS_BAR_VALUE_UNVERIFIABLE/);
  const verified=script.indexOf("Reply 'unavailable' 'CHROME_ADDRESS_BAR_VALUE_MISMATCH'");
  const enter=script.indexOf("SendWait('{ENTER}')");
  assert.ok(verified>0&&enter>verified,'Enter must happen only after exact verification');
  assert.match(script,/EXTENSIONS_TAB_NAVIGATION_CONFIRMED/);
  assert.match(script,/EXTENSIONS_TAB_URL_MISMATCH/);
  assert.match(script,/ValuePattern/);
  assert.match(script,/SetValue/);
});


test('Chrome extension manager discovery checks real foreground HWND and fixed internal URL',async()=>{
  const script=await readFile(new URL('../scripts/Reload-ChromeExtension.ps1',import.meta.url),'utf8');
  assert.ok([...script].every(ch=>ch.charCodeAt(0)<128));
  assert.match(script,/GetForegroundWindow/);
  assert.match(script,/GetWindowThreadProcessId/);
  assert.match(script,/IsExtensionsManager/);
  assert.ok(script.includes('chrome://extensions/'));
  assert.match(script,/ValuePattern/);
  assert.match(script,/EXTENSION_MANAGER_NOT_ACTIVE/);
  assert.doesNotMatch(script,/\bStart-Process\b|SendKeys|--profile-directory|--new-window/i);
});


test('Chrome debug response contains only bounded counts and booleans, never raw UI text',()=>{
  const out=sanitizeWindowsAction('browser.extension.reload',{
    status:'unavailable',code:'EXTENSION_MANAGER_NOT_ACTIVE',
    data:{managerWindow:false,targetMatches:0,reloadButtons:0,
      foregroundChrome:true,titleMatched:false,omniboxFound:true,
      omniboxReadable:true,omniboxMatches:false,chromeWindowCount:2,
      leakedUrl:'https://private.example/account',leakedTitle:'Secret customer'}
  });
  assert.equal(out.result.foregroundChrome,true);
  assert.equal(out.result.chromeWindowCount,2);
  assert.equal(out.result.omniboxMatches,false);
  assert.ok(!JSON.stringify(out).includes('private.example'));
  assert.ok(!JSON.stringify(out).includes('Secret customer'));
});

test('Developer-mode diagnostics contain only boolean state',()=>{
  const out=sanitizeWindowsAction('browser.extension.reload',{
    status:'unavailable',code:'EXTENSION_RELOAD_CONTROL_NOT_FOUND',
    data:{developerModeToggleFound:true,developerModeToggled:true}
  });
  assert.equal(out.result.developerModeToggleFound,true);
  assert.equal(out.result.developerModeToggled,true);
  assert.equal(out.result.reloadSemanticMatches,0);
});


test('Chrome reload candidate can be a semantically named non-Button UIA element',async()=>{
  const script=await readFile(new URL('../scripts/Reload-ChromeExtension.ps1',import.meta.url),'utf8');
  assert.match(script,/reloadSemanticMatches/);
  assert.match(script,/buttonControlsInCard/);
  assert.match(script,/reloadInvokable/);
  assert.match(script,/InvokePattern/);
  assert.match(script,/dev-reload-button/);
  const response=sanitizeWindowsAction('browser.extension.reload',{
    status:'unavailable',code:'EXTENSION_RELOAD_CONTROL_NOT_FOUND',
    data:{reloadSemanticMatches:999,reloadInvokable:1,buttonControlsInCard:4,
      secret:'no app data permitted'}
  });
  assert.equal(response.result.reloadSemanticMatches,100);
  assert.equal(response.result.reloadInvokable,1);
  assert.equal(response.result.buttonControlsInCard,4);
  assert.ok(!JSON.stringify(response).includes('secret'));
});


test('Chrome reload fallback requires uniquely matched bridge and spatially scoped action',async()=>{
  const script=await readFile(new URL('../scripts/Reload-ChromeExtension.ps1',import.meta.url),'utf8');
  assert.ok([...script].every(ch=>ch.charCodeAt(0)<128));
  assert.match(script,/targetNodes.Count -eq 1/);
  assert.match(script,/inside.Count -eq 1/);
  assert.match(script,/box.Right -le \$rect.Right/);
  assert.match(script,/box.Bottom -le \$rect.Bottom/);
  assert.match(script,/globalReloadCandidates/);
  assert.match(script,/spatialReloadMatches/);
  assert.match(script,/LegacyIAccessiblePattern/);
  assert.doesNotMatch(script,/\bStart-Process\b|SendKeys|--new-window|--profile-directory/i);
  const out=sanitizeWindowsAction('browser.extension.reload',{
    status:'unavailable',code:'EXTENSION_RELOAD_CONTROL_NOT_FOUND',
    data:{globalReloadCandidates:2,spatialReloadMatches:1,legacyReloadInvoked:false,
      secretUrl:'http://local-only.test/secret'}
  });
  assert.equal(out.result.globalReloadCandidates,2);
  assert.equal(out.result.spatialReloadMatches,1);
  assert.equal(out.result.legacyReloadInvoked,false);
  assert.ok(!JSON.stringify(out).includes('local-only'));
});


test('Chrome reload geometric fallback is scoped, unambiguous, and redacted',async()=>{
  const script=await readFile(new URL('../scripts/Reload-ChromeExtension.ps1',import.meta.url),'utf8');
  assert.match(script,/targetNodes.Count -eq 1/);
  assert.match(script,/globalCandidates.Count -gt 0/);
  assert.match(script,/\$dx -lt -40/);
  assert.match(script,/Math\]::Abs\(\$dy\)/);
  assert.match(script,/runnerUp.score -gt/);
  assert.match(script,/closest.score -lt 300000/);
  assert.match(script,/geometricReloadInvoked/);
  assert.doesNotMatch(script,/\bStart-Process\b|SetCursorPos|SendKeys/i);
  const out=sanitizeWindowsAction('browser.extension.reload',{
    status:'unavailable',code:'EXTENSION_RELOAD_CONTROL_NOT_FOUND',
    data:{geometricReloadCandidateCount:111,geometricReloadInvoked:true,
      targetRectValid:true,privateUrl:'http://secret.local/test'}
  });
  assert.equal(out.result.geometricReloadCandidateCount,100);
  assert.equal(out.result.geometricReloadInvoked,true);
  assert.equal(out.result.targetRectValid,true);
  assert.ok(!JSON.stringify(out).includes('secret.local'));
});


test('Excel range request requires exact names, small A1 rectangle, no arbitrary path',()=>{
  const item={...command('desktop.excel.read'),workbookName:'Report.xls',sheetName:'Customs',range:'A1:D12'};
  assert.deepEqual(parseCommand(formatCommand(item)),item);
  for(const range of ['A1:XFD1048576','A1:A49','A0','XFE1','A1048577','A2:A1','A1,B2','Sheet!A1','$A$1','a1'])
    assert.throws(()=>parseCommand(formatCommand({...item,range})),/BAD_EXCEL_RANGE/);
  for(const workbookName of ['C:\\Report.xls','../Report.xls','-Action','"Report.xls"'])
    assert.throws(()=>parseCommand(formatCommand({...item,workbookName})),/BAD_EXCEL_TARGET/);
  assert.throws(()=>parseCommand(formatCommand({...command('desktop.excel.inspect'),range:'A1'})),/EXCEL_TARGET_NOT_APPLICABLE/);
  const self=command('desktop.excel.selftest');
  assert.deepEqual(parseCommand(formatCommand(self)),self);
});
test('Excel read passes only validated arguments to fixed script and rejects invalid target',async()=>{
  const target={workbookName:'Report.xls',sheetName:'Customs',range:'A1:B1'};
  const res=await runWindowsAction('desktop.excel.read',config,(program,args,options,cb)=>{
    assert.equal(program,'powershell.exe');
    assert.ok(args[3].endsWith('Excel-Bridge.ps1'));
    assert.deepEqual(args.slice(4),['-Action','Read','-WorkbookName','Report.xls','-SheetName','Customs','-RangeAddress','A1:B1']);
    assert.equal(options.maxBuffer,131072);
    cb(null,JSON.stringify({status:'unavailable',code:'EXCEL_WORKBOOK_NOT_FOUND'}),'');
  },'win32',target);
  assert.equal(res.result.code,'EXCEL_WORKBOOK_NOT_FOUND');
  const bad=await runWindowsAction('desktop.excel.read',config,()=>{throw Error('must not run')},'win32',{...target,range:'A1:XFD99'});
  assert.equal(bad.result.code,'BAD_EXCEL_TARGET');
});
test('Excel range sanitizer preserves typed numbers and formula, removes unrelated fields and external refs',()=>{
  const raw={status:'ok',code:'EXCEL_RANGE_READ',data:{range:'A1:B1',fullName:'private path',
    cells:[{address:'A1',value:6,text:'6.00',hasFormula:true,formula:'=A2*A3',numberFormat:'0.00',bold:true,
      merged:false,rowHeight:15,columnWidth:10,private:'unrelated'},
      {address:'B1',value:'staff@example.com',hasFormula:true,formula:'=WEBSERVICE("https://private.example")'}]}};
  const out=sanitizeWindowsAction('desktop.excel.read',raw);
  assert.equal(out.status,'ok');
  assert.equal(out.result.cells[0].value,6);
  assert.equal(out.result.cells[0].formula,'=A2*A3');
  assert.equal(out.result.cells[0].numberFormat,'0.00');
  assert.equal(out.result.cells[0].bold,true);
  assert.equal(out.result.cells[1].value,'[email]');
  assert.equal(out.result.cells[1].formula,'[external reference redacted]');
  assert.ok(!JSON.stringify(out).includes('private path'));
  assert.ok(!JSON.stringify(out).includes('unrelated'));
  assert.equal(sanitizeWindowsAction('desktop.excel.read',{...raw,data:{range:'A1',cells:raw.data.cells}}).status,'error');
});
test('Excel synthetic smoke test reports only checks, never fixture/user data',()=>{
  const out=sanitizeWindowsAction('desktop.excel.selftest',{status:'ok',code:'EXCEL_SELFTEST_PASS',
    data:{value:true,formula:true,numberFormat:true,bold:true,merge:true,other:'private'}});
  assert.equal(out.status,'ok');
  assert.equal(out.result.formula,true);
  assert.ok(!JSON.stringify(out).includes('private'));
});
