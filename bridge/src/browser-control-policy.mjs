import { isSiteDenied } from './active-tab-policy.mjs';
import { sanitizeUiLabel } from './ui-snapshot.mjs';

const ERROR_CODES = new Set([
  'TARGET_TAB_NOT_FOUND','NO_WORK_TAB','BROWSER_TAB_UNAVAILABLE','TAB_NOT_HTTP',
  'SITE_BLOCKED','BROWSER_EXTENSION_PERMISSION_REQUIRED','ACTIVE_TAB_CHANGED',
  'CONTROL_NOT_FOUND','PAGE_CHANGED','CONTROL_NOT_ACTIONABLE','SENSITIVE_FIELD',
  'ACTION_BLOCKED','VALUE_REJECTED','BROWSER_CONTROL_UNSUPPORTED',
  ...['CODE','NAME'].flatMap(field=>['FILTER','ALIAS','CELL','HIDDEN','EDITOR','FORMAT'].map(reason=>'UNIT_'+field+'_'+reason))
]);
const CONTROL_KINDS = new Set(['link','button','module','field','gridinfo','gridrow','gridcheck','gridpage','gridpager']);
const PAGE_TOKEN = /^[a-f0-9]{24}$/;
const CONTROL_ID = /^c(?:[0-9]|[1-4][0-9])$/;
const MAX_CONTROLS = 50;

export function sanitizeBrowserControlResult(raw, config, command) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) ||
      raw.browser !== 'chrome' && raw.browser !== 'msedge')
    return {status:'error',result:{code:'BAD_BROWSER_CONTROL_RESPONSE'}};
  if(config.desktop.deniedProcesses.includes(raw.browser))
    return {status:'denied',result:{code:'BROWSER_BLOCKED'}};
  if(raw.status !== 'ok')
    return {status:'unavailable',result:{
      code:ERROR_CODES.has(raw.code)?raw.code:'BROWSER_CONTROL_UNAVAILABLE'
    }};
  let url,site;
  try {
    url=new URL(raw.url);
    site=new URL(command.site);
    if(url.origin!==site.origin || !url.pathname.startsWith(site.pathname) ||
       isSiteDenied(url.href,config.browserBridge.deniedSites)) throw Error('OUT_OF_SCOPE');
  } catch { return {status:'denied',result:{code:'CONTROL_SITE_MISMATCH'}}; }
  const path=url.pathname.slice(0,180).replace(/\b[0-9a-f]{24,}\b/gi,'[id]');
  if(command.action==='browser.controls'){
    if(!PAGE_TOKEN.test(raw.pageToken??'') || !Array.isArray(raw.controls))
      return {status:'error',result:{code:'BAD_CONTROL_LIST'}};
    const controls=raw.controls.slice(0,MAX_CONTROLS).filter(item=>
      item && typeof item==='object' && CONTROL_ID.test(item.id??'') &&
      CONTROL_KINDS.has(item.kind) &&
      typeof item.label==='string' &&
      (!['gridpage','gridpager'].includes(item.kind) ||
        (url.origin==='http://localhost' && url.pathname.toLowerCase()==='/anco1/mainpage.aspx' &&
         site.pathname.toLowerCase()==='/anco1/' &&
         (item.kind==='gridpage'
           ? /^gridMD_00_(?:DVTJQGS|DSDHJQGS) page \d{1,7}\/\d{1,7}$/.test(item.label)
           : /^gridMD_00_(?:DVTJQGS|DSDHJQGS) (?:first|prev|next|last) \d{1,7}\/\d{1,7}$/.test(item.label))))
    ).map(item=>({id:item.id,kind:item.kind,label:sanitizeUiLabel(item.label)}));
    return {status:'ok',result:{
      browser:raw.browser,origin:url.origin,path,pageToken:raw.pageToken,controls,
      note:'Control labels only, no input values or passwords; IDs are valid for this exact page snapshot'
    }};
  }
  if(command.action==='browser.unit.read'){
    const unit=raw.unit;
    if(command.site!=='http://localhost/anco1/' || url.origin!=='http://localhost' ||
       url.pathname.toLowerCase()!=='/anco1/mainpage.aspx' || raw.code!=='UNIT_ROW_READ' ||
       raw.controlId!==command.controlId || !unit || typeof unit.code!=='string' ||
       !/^[A-Za-z0-9_.-]{1,12}$/.test(unit.code) || /\d{6,}/.test(unit.code) || typeof unit.name!=='string' ||
       !/^[\p{L}\p{M}0-9 ()²³./-]{1,40}$/u.test(unit.name) ||
       /\d{6,}|(?:https?|www\.)/i.test(unit.name))
      return {status:'error',result:{code:'BAD_CONTROL_ACTION_RESULT'}};
    return {status:'ok',result:{code:'UNIT_ROW_READ',browser:raw.browser,origin:url.origin,
      path,controlId:command.controlId,unit:{code:unit.code,name:unit.name},
      note:'Explicit read of one unit dictionary row only; no hidden fields or record ID'}};
  }
  const expected = command.action==='browser.click'?'CONTROL_CLICKED':'FIELD_FILLED';
  if(raw.code!==expected || raw.controlId!==command.controlId)
    return {status:'error',result:{code:'BAD_CONTROL_ACTION_RESULT'}};
  return {status:'ok',result:{
    code:expected,browser:raw.browser,origin:url.origin,path,controlId:command.controlId,
    note:command.action==='browser.click'
      ?'Click invoked in the browser; any business-side effect must be separately verified'
      :'Input event dispatched; no form submitted and field contents were not exported'
  }};
}
