import { isSiteDenied } from './active-tab-policy.mjs';
import { sanitizeUiLabel } from './ui-snapshot.mjs';

const ERROR_CODES = new Set([
  'TARGET_TAB_NOT_FOUND','NO_WORK_TAB','BROWSER_TAB_UNAVAILABLE','TAB_NOT_HTTP',
  'SITE_BLOCKED','BROWSER_EXTENSION_PERMISSION_REQUIRED','ACTIVE_TAB_CHANGED',
  'CONTROL_NOT_FOUND','PAGE_CHANGED','CONTROL_NOT_ACTIONABLE','SENSITIVE_FIELD',
  'ACTION_BLOCKED','VALUE_REJECTED','BROWSER_CONTROL_UNSUPPORTED','MENU_TARGET_NOT_FOUND','MENU_AMBIGUOUS','MENU_VERIFY_TIMEOUT',
  'GRID_STRUCTURE','GRID_CHANGED','GRID_COLUMN_BLOCKED','GRID_RANGE',
  'TRANSFER_STATE','TRANSFER_GRID_MISMATCH','TRANSFER_QUANTITY','TRANSFER_DIALOG_MISMATCH','TEST_TRANSFER_GUARD_REQUIRED',
  ...['CODE','NAME'].flatMap(field=>['FILTER','ALIAS','CELL','HIDDEN','EDITOR','FORMAT'].map(reason=>'UNIT_'+field+'_'+reason))
]);
const CONTROL_KINDS = new Set(['link','button','module','field','gridinfo','gridrow','gridcheck','gridpage','gridpager','gridfooter','printmenu','printchoice']);
const PAGE_TOKEN = /^[a-f0-9]{24}$/;
const CONTROL_ID = /^c(?:[0-9]|[1-4][0-9])$/;
const MAX_CONTROLS = 50;


// Generic field classification: no per-module allowlist. Protect credential,
// identity/contact and free-form note columns regardless of displayed module.
function gridProtected(key,title){
  const n=(key+' '+title).normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
    .replace(/đ/g,'d').replace(/[^a-z0-9]/g,'');
  return /(?:password|matkhau|passwd|secret|token|apikey|credential|cookie|sessionid|otp|cccd|cmnd|passport|hochieu|email|dienthoai|phone|mobile|fax|diachi|address|bankaccount|taikhoannganhang|sotaikhoan|cardnumber|creditcard|username|taikhoan|nguoidung|nhanvien|employee|customer|khachhang|doitac|supplier|nhacungung|nhacungcap|contact|lienhe|nguoinhan|nguoinhap|nguoitao|nguoisua|ghichu|comment|note)/.test(n) ||
    /(?:^|[_.])(?:id|rn|cb|subgrid)(?:$|[_.])|_id$/i.test(key);
}
function gridValue(value){
  if(typeof value!=='string')return {state:'unavailable'};
  const v=value.replace(/[\u0000-\u001f\u007f]+/g,' ').replace(/\s+/g,' ').trim();
  if(v.length>120 || /[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|(?:https?:\/\/|www\.)|(?:\+?\d[\s().-]*){9,}|\b(?:[a-f0-9]{24,}|eyJ[A-Za-z0-9_.-]{20,})\b/i.test(v))
    return {state:'redacted'};
  return {state:'ok',value:v};
}

const GRID_ID=/^[A-Za-z_][A-Za-z0-9_.:-]{0,100}$/;
const GRID_KEY=/^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;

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
    const pathMatches=site.hostname.toLowerCase()==='localhost'
      ?url.pathname.toLowerCase().startsWith(site.pathname.toLowerCase())
      :url.pathname.startsWith(site.pathname);
    if(url.origin!==site.origin || !pathMatches ||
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
      (item.kind!=='gridfooter'||(url.origin==='http://localhost'&&url.pathname.toLowerCase()==='/anco1/mainpage.aspx'&&site.pathname.toLowerCase()==='/anco1/')) &&
      (!['printmenu','printchoice'].includes(item.kind) ||
        (url.origin==='http://localhost' && url.pathname.toLowerCase().startsWith('/ancotrading/') &&
         site.pathname.toLowerCase()==='/ancotrading/' &&
         (item.kind==='printmenu'
           ? /^Trích Xuất Dữ Liệu(?: \((?:grid_ds_ctxkNV|grid_ds_po|grid_ds_hoadon)\))?$/.test(item.label)
           : new Set([
             'In Sale Contract','In Packing List','In Invoice','In Tờ Khai Hải Quan',
             'In Danh Mục Khai Hải Quan (Mẫu 1)','In mẫu payment request',
             'In Danh Mục Khai Hải Quan (Mẫu 2)','In Mẫu BL',
             'In Danh Mục Khai Hải Quan (HScode)','In Shipping Details',
             'In BOOK CONTAINER','In HỢP ĐỒNG ỦY THÁC XUẤT KHẨU'
           ]).has(item.label)))) &&
      (!['gridpage','gridpager'].includes(item.kind) ||
        (url.origin==='http://localhost' && url.pathname.toLowerCase()==='/anco1/mainpage.aspx' &&
         site.pathname.toLowerCase()==='/anco1/' &&
         (item.kind==='gridpage'
           ? /^gridMD_00_(?:DVTJQGS|DSDHJQGS) page \d{1,7}\/\d{1,7}$/.test(item.label)
           : /^gridMD_00_(?:DVTJQGS|DSDHJQGS) (?:first|prev|next|last) \d{1,7}\/\d{1,7}$/.test(item.label))))
    ).map(item=>({
      id:item.id,kind:item.kind,
      label:item.kind==='printmenu'?'Trích Xuất Dữ Liệu':sanitizeUiLabel(item.label)
    }));
    return {status:'ok',result:{
      browser:raw.browser,origin:url.origin,path,pageToken:raw.pageToken,controls,
      note:'Control labels only, no input values or passwords; IDs are valid for this exact page snapshot'
    }};
  }
  if(command.action==='browser.menu.open'){
    const grids=raw.gridIds;
    if(raw.code!=='MENU_OPENED'||raw.menuLabel!==command.menuLabel||
       !Array.isArray(grids)||grids.length>6||new Set(grids).size!==grids.length||
       grids.some(x=>typeof x!=='string'||!GRID_ID.test(x)))
      return {status:'error',result:{code:'BAD_CONTROL_ACTION_RESULT'}};
    return {status:'ok',result:{
      code:'MENU_OPENED',browser:raw.browser,origin:url.origin,path,
      menuLabel:sanitizeUiLabel(raw.menuLabel),gridIds:[...grids],
      note:'Menu/module navigation completed and a changed browser snapshot was verified'
    }};
  }
  if(['browser.grid.schema','browser.grid.read'].includes(command.action)){
    const fail=()=>({status:'error',result:{code:'BAD_GRID_RESPONSE'}});
    if(raw.controlId!==command.controlId||
       typeof raw.gridId!=='string'||!GRID_ID.test(raw.gridId)||raw.gridId.endsWith('_frozen')||
       !PAGE_TOKEN.test(raw.gridToken??'')||!Array.isArray(raw.columns)||
       raw.columns.length<1||raw.columns.length>128)return fail();
    const columns=[];
    for(const c of raw.columns){
      if(!c||typeof c.key!=='string'||!GRID_KEY.test(c.key)||typeof c.title!=='string'||
         c.title.length>80||typeof c.readable!=='boolean'||columns.some(x=>x.key===c.key))return fail();
      columns.push({key:c.key,title:sanitizeUiLabel(c.title)||c.key,readable:c.readable&&!gridProtected(c.key,c.title)});
    }
    const base={browser:raw.browser,origin:url.origin,path,controlId:command.controlId,
      gridId:raw.gridId,gridToken:raw.gridToken,columns};
    if(command.action==='browser.grid.schema'){
      if(raw.code!=='GRID_SCHEMA'||!Number.isSafeInteger(raw.rowCount)||raw.rowCount<0||raw.rowCount>10000||
         !Number.isSafeInteger(raw.selectedCount)||raw.selectedCount<0||raw.selectedCount>raw.rowCount||
         !Array.isArray(raw.selectedRows)||raw.selectedRows.length!==Math.min(raw.selectedCount,100)||
         raw.selectedRows.some((n,i)=>!Number.isSafeInteger(n)||n<1||n>raw.rowCount||(i>0&&n<=raw.selectedRows[i-1])))return fail();
      return {status:'ok',result:{code:'GRID_SCHEMA',...base,rowCount:raw.rowCount,
        selectedCount:raw.selectedCount,selectedRows:raw.selectedRows,
        note:'Visible column schema and row positions only; no cell values'}};
    }
    if(raw.code!=='GRID_READ'||raw.gridToken!==command.gridToken||
       !Array.isArray(command.columns)||columns.length!==command.columns.length||
       columns.some((c,i)=>!c.readable||c.key!==command.columns[i])||
       !Array.isArray(raw.rows)||!raw.rows.length||raw.rows.length*columns.length>48)return fail();
    if(command.rowMode==='range'&&raw.rows.length!==command.rowCount)return fail();
    const rows=[];
    for(const r of raw.rows){
      if(!r||!Number.isSafeInteger(r.position)||r.position<1||r.position>10000||
         (rows.length&&r.position<=rows.at(-1).position)||
         (command.rowMode==='range'&&r.position!==command.rowStart+rows.length)||
         !Array.isArray(r.values)||r.values.length!==columns.length)return fail();
      const values=[];
      for(const cell of r.values){
        if(!cell||!['ok','redacted','unavailable'].includes(cell.state))return fail();
        if(cell.state==='ok'&&typeof cell.value!=='string')return fail();
        values.push(cell.state==='ok'?gridValue(cell.value):{state:cell.state});
      }
      rows.push({position:r.position,values});
    }
    return {status:'ok',result:{code:'GRID_READ',...base,rows,
      note:'Explicit bounded read of visible cells. Protected columns and suspicious values excluded.'}};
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
  if(command.action==='browser.anco1.transfer.status'){
    const validNumber=n=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=1e15;
    const known=raw.rowCount!==null&&Number.isSafeInteger(raw.rowCount)&&raw.rowCount>=1&&raw.rowCount<=1000&&validNumber(raw.totalRequested)&&validNumber(raw.totalActual)&&raw.totalActual<=raw.totalRequested;
    const unknown=raw.rowCount===null&&raw.totalRequested===null&&raw.totalActual===null;
    const reasons=new Set([null,'NONE','MODULE','GRID','LOADING','PAGER','FILTER','LINK_SCOPE','LINK_GRID_PARAM','LINK_PARENT','LINK_SEARCH','LINK_PAGING','LINK_ROWS','ENTRIES']);
    if(command.site!=='http://localhost/anco1/'||url.origin!=='http://localhost'||url.pathname.toLowerCase()!=='/anco1/mainpage.aspx'||raw.code!=='TRANSFER_UI_STATUS'||!['request','transfer'].includes(raw.module)||!['SOANTHAO','DANHAN','HIEULUC'].includes(raw.state)||(!known&&!unknown)||!reasons.has(raw.detailReason??null))
      return {status:'error',result:{code:'BAD_CONTROL_ACTION_RESULT'}};
    return {status:'ok',result:{code:raw.code,source:'local-ui',module:raw.module,state:raw.state,rowCount:raw.rowCount,totalRequested:raw.totalRequested,totalActual:raw.totalActual,detailReason:raw.detailReason??null}};
  }
  if(['browser.anco1.transfer.confirm','browser.anco1.transfer.prepare','browser.anco1.transfer.effect'].includes(command.action)){
    const expected=command.action.endsWith('.prepare')?'TRANSFER_PREPARED':'TRANSFER_SUBMIT_CLICKED';
    if(command.site!=='http://localhost/anco1/'||url.origin!=='http://localhost'||url.pathname.toLowerCase()!=='/anco1/mainpage.aspx'||raw.code!==expected||raw.controlId!==command.controlId)
      return {status:'error',result:{code:'BAD_CONTROL_ACTION_RESULT'}};
    return {status:'ok',result:{code:expected,controlId:command.controlId,note:'UI action only; refresh and verify status before proceeding'}};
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
