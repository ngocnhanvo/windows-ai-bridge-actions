export const COMMAND_TAG = 'WAB_CMD_V1';
export const RESULT_TAG = 'WAB_RESULT_V1';
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{5,79}$/;
const SAFE_APP = /^[a-z][a-z0-9_-]{1,39}$/;
const SAFE_PAGE = /^[a-z][a-z0-9_-]{1,39}$/;
const SAFE_PROCESS = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const SAFE_SITE = /^[a-z0-9.:/\-]{1,200}$/;
const SAFE_CONTROL = /^c(?:[0-9]|[1-4][0-9])$/;
const SAFE_PAGE_TOKEN = /^[a-f0-9]{24}$/;
const SAFE_TOOL = /^[a-z][a-z0-9-]{2,31}$/;
const TRANSFER_ACTIONS = new Set(['browser.anco1.transfer.status','browser.anco1.transfer.confirm','browser.anco1.transfer.prepare','browser.anco1.transfer.effect']);
const ACTIONS = new Set([...TRANSFER_ACTIONS,'ping', 'capabilities', 'browser.observe', 'browser.inspect', 'desktop.active', 'agent.update', 'agent.status', 'desktop.block', 'desktop.unblock', 'browser.active', 'browser.setup', 'browser.site.block', 'browser.site.unblock', 'browser.bridge.status', 'browser.extension.reload', 'browser.chrome.open-extensions', 'browser.controls', 'browser.menu.open', 'browser.click', 'browser.fill', 'browser.unit.read', 'browser.grid.schema', 'browser.grid.read', 'desktop.excel.open', 'desktop.excel.inspect', 'desktop.excel.read', 'desktop.excel.selftest', 'tool.install', 'tool.status']);
const MAX_TTL_MS = 15 * 60 * 1000;
export function parseExcelRange(value) {
  if (typeof value !== 'string' || value.length > 25) throw new Error('BAD_EXCEL_RANGE');
  const match = /^([A-Z]{1,3})([1-9][0-9]{0,6})(?::([A-Z]{1,3})([1-9][0-9]{0,6}))?$/.exec(value);
  if (!match) throw new Error('BAD_EXCEL_RANGE');
  const col = s => [...s].reduce((n,c)=>n*26+c.charCodeAt(0)-64,0);
  const c1=col(match[1]), r1=Number(match[2]), c2=col(match[3]||match[1]), r2=Number(match[4]||match[2]);
  if (c2<c1 || r2<r1 || c2>16384 || r2>1048576 || (c2-c1+1)*(r2-r1+1)>48)
    throw new Error('BAD_EXCEL_RANGE');
  return {c1,r1,c2,r2,count:(c2-c1+1)*(r2-r1+1)};
}
export function validateExcelReadTarget(target) {
  const safeName=(v,max)=>typeof v==='string' && v.length>0 && v.length<=max &&
    v===v.trim() && !v.startsWith('-') && !/[\u0000-\u001f\u007f\\/:*?"<>|\[\]]/.test(v);
  if (!safeName(target?.workbookName,180) || !safeName(target?.sheetName,31))
    throw new Error('BAD_EXCEL_TARGET');
  return parseExcelRange(target.range);
}

export function parseCommand(body) {
  if (typeof body !== 'string' || body.length > 4096 || !body.trim().startsWith(COMMAND_TAG)) return null;
  const match = /^WAB_CMD_V1\n```json\n([\s\S]+?)\n```$/.exec(body.trim());
  if (!match) throw new Error('BAD_COMMAND_ENVELOPE');
  let command;
  try { command = JSON.parse(match[1]); } catch { throw new Error('BAD_COMMAND_JSON'); }
  if (!command || typeof command !== 'object' || Array.isArray(command)) throw new Error('BAD_COMMAND_OBJECT');
  const fields = ['id', 'action', 'sessionId', 'expiresAt', 'appId', 'pageId', 'processName', 'site', 'controlId', 'pageToken', 'value', 'toolId', 'workbookName', 'sheetName', 'range', 'gridToken', 'columns', 'rowMode', 'rowStart', 'rowCount', 'documentNumber', 'menuLabel'];
  if (Object.keys(command).some(key => !fields.includes(key))) throw new Error('UNKNOWN_FIELD');
  if (!SAFE_ID.test(command.id ?? '')) throw new Error('BAD_COMMAND_ID');
  if (!SAFE_ID.test(command.sessionId ?? '')) throw new Error('BAD_SESSION_ID');
  if (!ACTIONS.has(command.action)) throw new Error('ACTION_NOT_ALLOWED');
  if (typeof command.expiresAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(command.expiresAt) || !Number.isFinite(Date.parse(command.expiresAt))) throw new Error('BAD_EXPIRY');
  if (command.action === 'browser.observe' || command.action === 'browser.inspect') {
    if (!SAFE_APP.test(command.appId ?? '')) throw new Error('BAD_APP_ID');
    if (Object.hasOwn(command, 'pageId') && !SAFE_PAGE.test(command.pageId ?? '')) throw new Error('BAD_PAGE_ID');
  } else if (Object.hasOwn(command, 'appId') || Object.hasOwn(command, 'pageId')) throw new Error('APP_NOT_APPLICABLE');
  if (command.action === 'desktop.block' || command.action === 'desktop.unblock') {
    if (!SAFE_PROCESS.test(command.processName ?? '')) throw new Error('BAD_PROCESS_NAME');
  } else if (Object.hasOwn(command, 'processName')) throw new Error('PROCESS_NOT_APPLICABLE');
  if (command.action === 'tool.install' || command.action === 'tool.status') {
    if (!SAFE_TOOL.test(command.toolId ?? '')) throw new Error('BAD_TOOL_ID');
  } else if (Object.hasOwn(command, 'toolId')) throw new Error('TOOL_NOT_APPLICABLE');
  if (TRANSFER_ACTIONS.has(command.action)) {
    if (command.site !== 'http://localhost/anco1/' || typeof command.documentNumber !== 'string' || !/^PVC\/\d{5}\/\d{2}$/.test(command.documentNumber)) throw new Error('BAD_TRANSFER_TARGET');
  } else if (Object.hasOwn(command,'documentNumber')) throw new Error('TRANSFER_FIELDS_NOT_APPLICABLE');
  if (command.action === 'browser.site.block' || command.action === 'browser.site.unblock') {
    if (!SAFE_SITE.test(command.site ?? '')) throw new Error('BAD_SITE_PATTERN');
  } else if (TRANSFER_ACTIONS.has(command.action) || ['browser.active','browser.controls','browser.menu.open','browser.click','browser.fill','browser.unit.read','browser.grid.schema','browser.grid.read'].includes(command.action)) {
    // Optional target filter: the user can name AncoTrading without registering
    // every future app. Without a matching tab, read nothing else.
    if (command.action !== 'browser.active' && !Object.hasOwn(command,'site')) throw new Error('SITE_REQUIRED');
    if (Object.hasOwn(command, 'site')) {
      if (!SAFE_SITE.test(command.site ?? '')) throw new Error('BAD_SITE_PATTERN');
      try {
        const target = new URL(command.site);
        if (!['http:','https:'].includes(target.protocol) || target.username ||
            target.password || target.search || target.hash ||
            target.href !== command.site || !target.pathname.endsWith('/')) throw new Error();
      } catch { throw new Error('BAD_TARGET_SITE'); }
    }
  } else if (Object.hasOwn(command, 'site')) throw new Error('SITE_NOT_APPLICABLE');
  // Read-only column metadata is available on the two reviewed AHL order grids.
  // AHL cannot use browser.grid.read or unit/transfer reads.
  if(command.action==='browser.grid.schema'){
    if(!['http://localhost/anco1/','http://localhost/anhiepluc/'].includes(command.site))
      throw new Error('BAD_TARGET_SITE');
  }else if(['browser.unit.read','browser.grid.read'].includes(command.action) && command.site!=='http://localhost/anco1/')
    throw new Error('BAD_TARGET_SITE');
  if(command.action==='browser.menu.open') {
    if(!['http://localhost/anco1/','http://localhost/ancotrading/','http://localhost/anhiepluc/'].includes(command.site)) throw new Error('BAD_TARGET_SITE');
    if(typeof command.menuLabel!=='string'||command.menuLabel.length<1||command.menuLabel.length>96||
       command.menuLabel!==command.menuLabel.trim()||/[\u0000-\u001f\u007f]/.test(command.menuLabel)) throw new Error('BAD_MENU_LABEL');
  } else if(Object.hasOwn(command,'menuLabel')) throw new Error('MENU_FIELD_NOT_APPLICABLE');
  if ((TRANSFER_ACTIONS.has(command.action) && command.action !== 'browser.anco1.transfer.status') || ['browser.click','browser.fill','browser.unit.read','browser.grid.schema','browser.grid.read'].includes(command.action)) {
    if (!SAFE_CONTROL.test(command.controlId ?? '')) throw new Error('BAD_CONTROL_ID');
    if (!SAFE_PAGE_TOKEN.test(command.pageToken ?? '')) throw new Error('BAD_PAGE_TOKEN');
  } else if (Object.hasOwn(command,'controlId') || Object.hasOwn(command,'pageToken'))
    throw new Error('CONTROL_NOT_APPLICABLE');
  if(command.action==='browser.grid.read'){
    if(!SAFE_PAGE_TOKEN.test(command.gridToken??''))throw new Error('BAD_GRID_TOKEN');
    if(!Array.isArray(command.columns) || command.columns.length<1 || command.columns.length>12 ||
       new Set(command.columns).size!==command.columns.length ||
       command.columns.some(x=>typeof x!=='string'||!/^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/.test(x)))
      throw new Error('BAD_GRID_COLUMNS');
    if(command.rowMode==='range'){
      if(!Number.isSafeInteger(command.rowStart)||command.rowStart<1||command.rowStart>10000||
         !Number.isSafeInteger(command.rowCount)||command.rowCount<1||command.rowCount>48||
         command.rowCount*command.columns.length>48)throw new Error('BAD_GRID_RANGE');
    }else if(command.rowMode==='selected'){
      if(Object.hasOwn(command,'rowStart')||Object.hasOwn(command,'rowCount'))throw new Error('BAD_GRID_RANGE');
    }else throw new Error('BAD_GRID_MODE');
  }else if(['gridToken','columns','rowMode','rowStart','rowCount'].some(key=>Object.hasOwn(command,key)))
    throw new Error('GRID_FIELDS_NOT_APPLICABLE');
  if (command.action === 'browser.fill') {
    if (typeof command.value !== 'string' || command.value.length > 160 ||
        /[\u0000-\u0008\u000b-\u001f\u007f]/.test(command.value)) throw new Error('BAD_FILL_VALUE');
  } else if (Object.hasOwn(command,'value')) throw new Error('VALUE_NOT_APPLICABLE');
  if (command.action === 'desktop.excel.read') validateExcelReadTarget(command);
  else if (['workbookName','sheetName','range'].some(key=>Object.hasOwn(command,key)))
    throw new Error('EXCEL_TARGET_NOT_APPLICABLE');
  return Object.freeze(command);
}

export function checkFresh(command, now = Date.now()) {
  const deadline = Date.parse(command.expiresAt);
  if (deadline <= now) return 'EXPIRED';
  if (deadline - now > MAX_TTL_MS) return 'TTL_TOO_LONG';
  return null;
}

export function formatCommand(command) {
  return COMMAND_TAG + '\n```json\n' + JSON.stringify(command) + '\n```';
}

export function formatResult(command, replyTo, status, result) {
  return RESULT_TAG + '\n```json\n' + JSON.stringify({
    version: 1, id: command.id, replyTo, sessionId: command.sessionId,
    status, result
  }) + '\n```';
}

export function parseResult(body) {
  if (typeof body !== 'string' || !body.startsWith(RESULT_TAG + '\n')) return null;
  const match = /^WAB_RESULT_V1\n```json\n([\s\S]+?)\n```$/.exec(body.trim());
  if (!match) return null;
  try {
    const response = JSON.parse(match[1]);
    if (SAFE_ID.test(response.id ?? '') && Number.isSafeInteger(response.replyTo) && response.replyTo > 0) return response;
  } catch {}
  return null;
}


export function formatActionResult(command,status,result){
  return JSON.stringify({version:1,id:command.id,sessionId:command.sessionId,status,result})+'\n';
}
export function parseActionResult(body){
  try{
    const r=JSON.parse(String(body));
    if(!r||r.version!==1||!SAFE_ID.test(r.id??'')||!SAFE_ID.test(r.sessionId??'')||
       !['ok','denied','unavailable','error'].includes(r.status)||!r.result||typeof r.result!=='object'||Array.isArray(r.result))return null;
    return r;
  }catch{return null;}
}
