// MV3 service worker. No LLM calls and no browser cookies/auth APIs.
// Reads only the selected existing tab AFTER Windows Agent requests browser.active.
// Chrome may sleep the worker: a 30-second alarm restarts its polling.
const ENDPOINT = 'http://127.0.0.1:17761';
const chromeOrEdge = navigator.userAgent.includes('Edg/') ? 'msedge' : 'chrome';
const sessionId = Array.from(crypto.getRandomValues(new Uint8Array(16)), n=>n.toString(16).padStart(2,'0')).join('');
let token = null;
let processing = false;
let timer = null;
let lastSuccessfulPoll = 0;
let profileAlias = '';
let profileInstanceId = '';
let boundWindowId = null;
let targetTags = [];
let trackedPdfChildCount = 0;
const BAD_SCHEMES = ['chrome:', 'edge:', 'chrome-extension:', 'about:', 'file:', 'data:', 'javascript:'];
const ASSISTANT_DOMAINS = new Set(['chatgpt.com','chat.openai.com']);

function headers(authorized = true) {
  return {
    'X-WAB-Client':'v1',
    'X-WAB-Browser':chromeOrEdge,
    'X-WAB-Session':sessionId,
    'X-WAB-Profile':profileAlias,
    'X-WAB-Profile-Instance':profileInstanceId,
    'X-WAB-Window':Number.isInteger(boundWindowId)?'bound':'unbound',
    'X-WAB-Targets':targetTags.join(','),
    // Count only: never send popup tab IDs, PDF URLs, or file names to GitHub.
    'X-WAB-Anco1-Pdf-Children':String(trackedPdfChildCount),
    'X-WAB-Features':'target-site-v1,controls-v1,anco1-transfer-v2,profile-window-v1,target-tags-v1,profile-instance-v1',
    ...(authorized && token ? {'X-WAB-Token':token} : {})
  };
}

async function api(path,options = {}, retried=false) {
  const isConnect=path==='/v1/connect';
  const response=await fetch(ENDPOINT+path,{
    ...options,
    mode:'cors',
    credentials:'omit',
    cache:'no-store',
    headers:{...headers(!isConnect),...(options.headers||{})},
    signal:AbortSignal.timeout(7000)
  });
  if(response.status===403 && !isConnect && !retried){
    token=null;
    await connect();
    return api(path,options,true);
  }
  if(!response.ok) throw new Error('RELAY_'+response.status);
  return await response.json();
}

async function connect() {
  const response=await api('/v1/connect');
  if(!/^[a-f0-9]{64}$/.test(response.token??'')) throw new Error('INVALID_LOCAL_BRIDGE');
  token=response.token;
}

function assistantTab(tab) {
  try {return ASSISTANT_DOMAINS.has(new URL(tab.url).hostname.toLowerCase());}
  catch{return false;}
}
function availableTab(tab) {
  if(!tab || !Number.isInteger(tab.id)) return false;
  try {
    const url=new URL(tab.url);
    return (url.protocol==='http:'||url.protocol==='https:') && !BAD_SCHEMES.includes(url.protocol);
  } catch {return false;}
}

function matchesTarget(urlText,targetSite){
  if(typeof targetSite!=='string'||!/^https?:\/\//.test(targetSite)||!targetSite.endsWith('/'))return false;
  try {
    const url=new URL(urlText);
    const target=new URL(targetSite);
    const pathMatches=target.hostname.toLowerCase()==='localhost'
      ?url.pathname.toLowerCase().startsWith(target.pathname.toLowerCase())
      :url.pathname.startsWith(target.pathname);
    return url.origin===target.origin && pathMatches;
  } catch {return false;}
}

function validProfileAlias(value){return typeof value==='string'&&/^[A-Za-z0-9._-]{1,40}$/.test(value);}
function siteHint(urlText){
  try{
    const u=new URL(urlText);
    if(!['http:','https:'].includes(u.protocol)||u.username||u.password)return null;
    const first=u.pathname.split('/').filter(Boolean)[0];
    return u.origin+(first?'/'+first+'/':'/');
  }catch{return null;}
}
function knownTargetTag(urlText){
  try{
    const u=new URL(urlText);
    if(u.origin!=='http://localhost')return null;
    const p=u.pathname.toLowerCase();
    if(p.startsWith('/anco1/'))return 'anco1';
    if(p.startsWith('/ancotrading/'))return 'ancotrading';
    if(p.startsWith('/anhiepluc/'))return 'anhiepluc';
  }catch{}
  return null;
}

/**
 * Observe only PDF popup windows opened by the user-pinned Anco1 tab.
 * No PDF URL, query string, document title or page data is persisted.
 * Child windows are never selected as the business-operation target.
 */
function isAncoPdfUrl(urlText){
  try{
    const u=new URL(urlText);
    return u.origin==='http://localhost' &&
      u.pathname.toLowerCase()==='/anco1/viewpdfpublic/index.aspx';
  }catch{return false;}
}
function pinnableSiteTag(urlText){
  const tag=knownTargetTag(urlText);
  return tag==='anco1' && isAncoPdfUrl(urlText)?null:tag;
}
function isAncoPdfChild(tab,parent){
  return availableTab(tab) && availableTab(parent) &&
    Number.isInteger(tab.windowId) && Number.isInteger(parent.windowId) &&
    tab.windowId!==parent.windowId &&
    tab.openerTabId===parent.id && tab.id!==parent.id &&
    isAncoPdfUrl(tab.url);
}
async function syncChildWindows(){
  const [session,all]=await Promise.all([
    chrome.storage.session.get('pinnedSiteTabs'),
    chrome.tabs.query({})
  ]);
  const pinnedId=session.pinnedSiteTabs?.anco1;
  const parent=Number.isInteger(pinnedId)
    ?all.find(t=>t.id===pinnedId && pinnableSiteTag(t.url)==='anco1')
    :null;
  const children=parent
    ?all.filter(t=>isAncoPdfChild(t,parent)).slice(0,16)
      .map(t=>({site:'anco1',kind:'pdf',parentTabId:parent.id,tabId:t.id,windowId:t.windowId}))
    :[];
  await chrome.storage.session.set({trackedChildWindows:children});
  trackedPdfChildCount=children.length;
  return children;
}
// Serialize updates to avoid late onUpdated events overwriting a newer
// tab-close, unpin or navigation snapshot.
let childWindowSync=Promise.resolve([]);
function queueChildWindowSync(){
  childWindowSync=childWindowSync.catch(()=>[]).then(()=>syncChildWindows());
  return childWindowSync;
}

async function refreshBinding(){
  const saved=await chrome.storage.local.get(['profileAlias','profileInstanceId','boundWindowId','pinnedTabId']);
  profileAlias=validProfileAlias(saved.profileAlias)?saved.profileAlias:'';
  profileInstanceId=typeof saved.profileInstanceId==='string'&&/^[a-f0-9]{32}$/.test(saved.profileInstanceId)
    ? saved.profileInstanceId : '';
  if(!profileInstanceId){
    profileInstanceId=Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
    await chrome.storage.local.set({profileInstanceId});
  }
  boundWindowId=Number.isInteger(saved.boundWindowId)?saved.boundWindowId:null;
  // Backward-compatible migration: an old explicit pinned tab is already a
  // user-selected browser target. Reuse that intent instead of asking again.
  if(!profileAlias && Number.isInteger(saved.pinnedTabId)){
    try{
      const pinned=await chrome.tabs.get(saved.pinnedTabId);
      if(availableTab(pinned) && Number.isInteger(pinned.windowId)){
        profileAlias='main';
        boundWindowId=pinned.windowId;
        await chrome.storage.local.set({profileAlias,boundWindowId});
      }
    }catch{}
  }

  // Zero-click bootstrap for the user's existing Chrome: if this Chrome
  // profile has exactly one window containing a known local business app,
  // bind only that window. Multiple matching windows are intentionally
  // ambiguous and remain unbound until the popup is used.
  const tabs=await chrome.tabs.query({});
  // PDF popups are not business tabs, even when they share /anco1/ origin.
  const candidates=tabs.filter(t=>availableTab(t)&&pinnableSiteTag(t.url));
  const {pinnedSiteTabs,pinnedTabs}=await chrome.storage.session.get(['pinnedSiteTabs','pinnedTabs']);
  // Existing explicit tab pins are sufficient to restore the Chrome window
  // route after an extension update. Never ask the user to bind it again.
  // Only matching, still-open parent tabs can authorize the recovery.
  const genericIds=new Set(Array.isArray(pinnedTabs)?pinnedTabs.filter(Number.isInteger):[]);
  const pinnedParents=[
    ...tabs.filter(t=>genericIds.has(t.id)&&availableTab(t)&&Number.isInteger(t.windowId)),
    ...['anco1','ancotrading','anhiepluc']
      .map(tag=>tabs.find(t=>t.id===pinnedSiteTabs?.[tag] &&
        Number.isInteger(t.windowId) && pinnableSiteTag(t.url)===tag))
      .filter(Boolean)
  ];
  if(pinnedParents.length){
    const chosen=pinnedParents.find(t=>t.windowId===boundWindowId)||pinnedParents[0];
    if(!profileAlias || boundWindowId!==chosen.windowId){
      profileAlias=profileAlias||'main';
      boundWindowId=chosen.windowId;
      await chrome.storage.local.set({profileAlias,boundWindowId});
    }
  }
  const windows=[...new Set(candidates.map(t=>t.windowId).filter(Number.isInteger))];
  if(!profileAlias && windows.length===1){
    profileAlias='main';
    boundWindowId=windows[0];
    await chrome.storage.local.set({profileAlias,boundWindowId});
  }else if(profileAlias && !Number.isInteger(boundWindowId) && windows.length===1){
    boundWindowId=windows[0];
    await chrome.storage.local.set({boundWindowId});
  }
  // Explicit site pins can live in different Chrome windows. Advertise both
  // pinned sites to the relay without allowing either tab to steal focus.
  const pinnedIds=new Set([
    ...Object.values(pinnedSiteTabs||{}).filter(Number.isInteger),
    ...(Array.isArray(pinnedTabs)?pinnedTabs.filter(Number.isInteger):[])
  ]);
  targetTags=[...new Set(candidates
    .filter(t=>!Number.isInteger(boundWindowId)||t.windowId===boundWindowId||pinnedIds.has(t.id))
    .map(t=>pinnableSiteTag(t.url)).filter(Boolean))].sort();
}

async function getTargetTab(targetSite=null) {
  if(targetSite){
    const [all,session,state]=await Promise.all([
      chrome.tabs.query({}),
      chrome.storage.session.get(['pinnedTabs','pinnedSiteTabs']),
      chrome.storage.local.get(['pinnedSitePrefixes','strictPinnedSites','pinnedTabId'])
    ]);
    const ids=new Set([
      ...(Array.isArray(session.pinnedTabs)?session.pinnedTabs.filter(Number.isInteger):[]),
      ...Object.values(session.pinnedSiteTabs||{}).filter(Number.isInteger)
    ]);
    const pinned=all.filter(tab=>ids.has(tab.id)&&availableTab(tab)&&matchesTarget(tab.url,targetSite));
    if(pinned.length===1)return pinned[0];
    if(pinned.length>1)return null;

    // Migrate the explicit pre-generic pinnedTabId. This is user-authorized
    // state from older Bridge versions, not an arbitrary matching open tab.
    if(Number.isInteger(state.pinnedTabId)){
      const legacyPinned=all.find(tab=>tab.id===state.pinnedTabId&&
        availableTab(tab)&&matchesTarget(tab.url,targetSite));
      if(legacyPinned){
        await Promise.all([
          chrome.storage.session.set({pinnedTabs:[...new Set([...(session.pinnedTabs||[]),legacyPinned.id])]}),
          chrome.storage.local.set({pinnedSitePrefixes:{...(state.pinnedSitePrefixes||{}),[targetSite]:true}})
        ]);
        return legacyPinned;
      }
    }

    // Extension reload may clear session IDs. Recover only a site prefix that
    // the user explicitly pinned before, and only when one matching tab exists
    // in the already-bound Chrome window.
    const legacyTag=knownTargetTag(targetSite);
    const authorized=Object.keys(state.pinnedSitePrefixes||{}).some(prefix=>
      targetSite===prefix || targetSite.startsWith(prefix)) ||
      (!!legacyTag && state.strictPinnedSites?.[legacyTag]===true);
    if(authorized&&Number.isInteger(boundWindowId)){
      const recovered=all.filter(tab=>tab.windowId===boundWindowId&&
        availableTab(tab)&&matchesTarget(tab.url,targetSite));
      if(recovered.length===1){
        const next=[...new Set([...(session.pinnedTabs||[]).filter(Number.isInteger),recovered[0].id])];
        await Promise.all([
          chrome.storage.session.set({pinnedTabs:next}),
          chrome.storage.local.set({pinnedSitePrefixes:{...(state.pinnedSitePrefixes||{}),[targetSite]:true}})
        ]);
        return recovered[0];
      }
      if(recovered.length>1)return null;
    }
    return null;
  }

  // Untargeted reads remain conservative and never jump to an arbitrary tab.
  const session=await chrome.storage.session.get(['pinnedTabs','pinnedSiteTabs','lastWorkTabId']);
  const ids=[
    ...(Array.isArray(session.pinnedTabs)?session.pinnedTabs.filter(Number.isInteger):[]),
    ...Object.values(session.pinnedSiteTabs||{}).filter(Number.isInteger)
  ];
  for(const id of [...new Set(ids)]){
    try{
      const pinned=await chrome.tabs.get(id);
      if(availableTab(pinned)&&!assistantTab(pinned))return pinned;
    }catch{}
  }
  const saved=await chrome.storage.local.get(['pinnedTabId']);
  if(Number.isInteger(saved.pinnedTabId)){
    try{
      const pinned=await chrome.tabs.get(saved.pinnedTabId);
      if(availableTab(pinned)&&!assistantTab(pinned))return pinned;
    }catch{}
  }
  const active=await chrome.tabs.query({active:true,lastFocusedWindow:true});
  if(availableTab(active[0])&&!assistantTab(active[0]))return active[0];
  if(Number.isInteger(session.lastWorkTabId)){
    try{
      const previous=await chrome.tabs.get(session.lastWorkTabId);
      if(availableTab(previous)&&!assistantTab(previous))return previous;
    }catch{}
  }
  return null;
}
function isSiteDenied(urlText, deniedSites) {
  let url;
  try {url=new URL(urlText);}catch{return true;}
  if(!['http:','https:'].includes(url.protocol))return true;
  return (deniedSites||[]).some(item=>{
    if(typeof item!=='string')return false;
    if(item.includes('://'))return url.href.startsWith(item);
    return url.hostname===item || url.host===item || url.hostname.endsWith('.'+item);
  });
}

function inspectPage() {
  // Runs in the isolated extension content-script world. No page JavaScript,
  // cookies, localStorage, HTTP requests, arbitrary selectors or form values.
  function visible(el) {
    if(el.closest('[type="password"], [autocomplete="one-time-code"]'))return false;
    const style=getComputedStyle(el);
    return style.display!=='none'&&style.visibility!=='hidden'&&el.getClientRects().length>0;
  }
  function label(el){
    if(el instanceof HTMLInputElement){
      if(!['button','submit'].includes(el.type))return '';
      return el.value || '';
    }
    return el.getAttribute('aria-label') || el.getAttribute('title') || el.innerText || '';
  }
  function collect(selector) {
    return Array.from(document.querySelectorAll(selector))
      .filter(visible).slice(0,30).map(el=>String(label(el)).slice(0,96));
  }
  const count=(selector)=>Math.min(document.querySelectorAll(selector).length,10000);
  return {
    url:location.origin+location.pathname,
    elements:{
      buttons:count('button, input[type=button], input[type=submit], [role="button"]'),
      inputs:count('input, textarea, select'),
      tables:count('table'),
      links:count('a[href]')
    },
    ui:{
      navigation:collect('nav a, nav button, [role="navigation"] a, [role="menuitem"], .navbar a, .sidebar a'),
      actions:collect('button, [role="button"], input[type="button"], input[type="submit"]')
    }
  };
}


/**
 * A single isolated-world, page-scoped operation. No arbitrary JavaScript,
 * CSS selectors, URLs, cookie reads, or page text is accepted from GitHub.
 * The caller must first obtain the exact pageToken and controlId by
 * browser.controls. We rescan before acting to avoid stale-index clicks.
 */
async function operateControls(task) {
  const MAX=50;
  const safeUrl=()=>location.origin+location.pathname;
  const origin=location.origin;
  const site=String(task.targetSite||'');
  let desired;
  try {
    desired=new URL(site);
    const pathMatches=desired.hostname.toLowerCase()==='localhost'
      ? location.pathname.toLowerCase().startsWith(desired.pathname.toLowerCase())
      : location.pathname.startsWith(desired.pathname);
    if(!['http:','https:'].includes(desired.protocol) ||
       desired.origin!==origin || !pathMatches)
      return {status:'unavailable',code:'ACTIVE_TAB_CHANGED',url:safeUrl()};
  }catch{return {status:'unavailable',code:'ACTIVE_TAB_CHANGED',url:safeUrl()};}

  // AncoTrading legacy ribbon menu B is a div.items, not a link or a button.
  // Match the exact server-rendered add_tab(name,url) navigation pattern.
  // Never accept arbitrary inline onclick JavaScript as a control.
  // Anco1's server-rendered sidebar is separate from AncoTrading's ribbon.
  // Recognize only the reviewed navigation handlers on the local test page.
  function anco1Menu(el) {
    const appPath=desired.pathname.toLowerCase();
    if(origin!=='http://localhost' ||
       !['/anco1/','/anhiepluc/'].includes(appPath) ||
       location.pathname.toLowerCase()!==appPath+'mainpage.aspx')return null;
    const handler=String(el.getAttribute('onclick')||'').trim();
    const group=el.matches?.('.menu_td_menuchinh div[id^="div_"][onclick]');
    const leaf=el.matches?.('.menu_td_menuchinh td[id^="td_"][onclick]');
    const nested=el.matches?.('.cl_td_module span[id^="span_"][onclick]');
    if(nested){
      const parsed=/^loadModule\(\s*'(MD_[A-Za-z0-9_]{1,76})'\s*,\s*'([^'\\\r\n]{1,300})'\s*,\s*'([012])'\s*,\s*'([^'\\\r\n]{1,180})'\s*\)\s*;?$/.exec(handler);
      if(!parsed || el.id!=='span_'+parsed[1])return null;
      try{
        const target=new URL(parsed[2],document.baseURI);
        if(target.origin!==origin || target.username || target.password ||
           target.search || target.hash ||
           !/^\/anco1\/View\/Menu\/Content\/[A-Za-z0-9_/-]+\.aspx$/i.test(target.pathname))return null;
      }catch{return null;}
      return {label:String(el.innerText||el.textContent||''),fingerprint:handler,role:'nested'};
    }
    if(!group&&!leaf)return null;
    const parsed=group
      ? /^loadMenucon\(\s*'([A-Za-z0-9_]{1,80})'\s*,\s*'([^'\\\r\n]{1,180})'\s*\)\s*;?$/.exec(handler)
      : /^loadContent\(\s*'([A-Za-z0-9_]{1,80})'\s*,\s*'([^'\\\r\n]{0,300})'\s*,\s*'([^'\\\r\n]{1,180})'\s*,\s*'([^'\\\r\n]{1,180})'\s*\)\s*;?$/.exec(handler);
    if(!parsed || el.id!==(group?'div_':'td_')+parsed[1])return null;
    if(leaf && parsed[2]){
      try {
        const target=new URL(parsed[2],document.baseURI);
        const basePath=desired.pathname.toLowerCase();
        if(target.origin!==origin || !target.pathname.toLowerCase().startsWith(basePath) ||
           target.username || target.password)return null;
      } catch {return null;}
    }
    const name=el.querySelector?.(group?':scope > span':'span.nhan_pre');
    if(!name)return null;
    return {label:String(name.innerText||name.textContent||''),fingerprint:handler,role:group?'group':'leaf'};
  }
  function genericNavigation(el){
    if(!el?.matches?.('a[href],button,[role="button"],[role="menuitem"]'))return false;
    if(!el.closest?.('nav,[role="navigation"],[role="menu"],.navbar,.sidebar,.menu,.menu-container,.navigation'))return false;
    if(el instanceof HTMLAnchorElement){
      try{
        const u=new URL(el.getAttribute('href'),document.baseURI);
        return ['http:','https:'].includes(u.protocol)&&u.origin===desired.origin&&
          (desired.hostname.toLowerCase()==='localhost'
            ?u.pathname.toLowerCase().startsWith(desired.pathname.toLowerCase())
            :u.pathname.startsWith(desired.pathname))&&!u.username&&!u.password&&!el.hasAttribute('download');
      }catch{return false;}
    }
    if(el.closest('form')&&(el instanceof HTMLButtonElement&&el.type!=='button'))return false;
    return true;
  }
  function moduleUrl(el) {
    const anco=anco1Menu(el);
    if(anco)return anco.fingerprint;
    if(!el.matches?.('#ribbon .tab-content .items[onclick]'))return null;
    const handler=String(el.getAttribute('onclick')||'').trim();
    const parsed=/^add_tab\(\s*'([^']{1,128})'\s*,\s*'([^']{1,300})'\s*\)\s*;?$/.exec(handler);
    if(!parsed)return null;
    try {
      const target=new URL(parsed[2],document.baseURI);
      if(!['http:','https:'].includes(target.protocol) ||
         target.origin!==desired.origin || !target.pathname.startsWith(desired.pathname) ||
         target.username||target.password)return null;
      return target.origin+target.pathname;
    }catch{return null;}
  }
  // AncoTrading only: jqGrid's print command is a legacy <td>, not a button.
  // Restrict it to three reviewed read-only report dialogs.
  function isPrintToolbar(el) {
    if (!location.pathname.startsWith('/ancotrading/') ||
        !el.matches?.('td.ui-pg-button[title="Trích Xuất Dữ Liệu"]')) return false;
    const pager = el.closest?.('#grid_ds_ctxkNV-pager, #grid_ds_po-pager, #grid_ds_hoadon-pager');
    return ['grid_ds_ctxkNV-pager','grid_ds_po-pager','grid_ds_hoadon-pager'].includes(pager?.id);
  }
  function isPrintChoice(el) {
    return location.pathname.startsWith('/ancotrading/') &&
      el instanceof HTMLInputElement && el.type === 'radio' &&
      el.name === 'rdoPrintType' &&
      !!el.closest?.('#dialog-print-pkli-ctxk, #dialog-print-po, #dialog-print-hoadon');
  }
  // Anco1's reviewed read-only grids use pager + table.id and jqGrid's
  // generated first/prev/next/last IDs. Never expose arbitrary navGrid commands.
  const reviewedPagerGrids=new Set(['gridMD_00_DVTJQGS','gridMD_00_DSDHJQGS']);
  function anco1Scope(){
    return origin==='http://localhost' &&
      location.pathname.toLowerCase()==='/anco1/mainpage.aspx' &&
      desired.pathname.toLowerCase()==='/anco1/';
  }
  function pagerState(pager){
    if(!anco1Scope() || !pager?.matches?.('div.ui-jqgrid-pager') || !visible(pager))return null;
    const gridId=pager.id?.replace(/^pager/,'');
    if(!reviewedPagerGrids.has(gridId) || pager.id!=='pager'+gridId)return null;
    const box=pager.closest('.ui-jqgrid');
    if(box?.id!=='gbox_'+gridId || box.querySelector?.('#'+pager.id)!==pager)return null;
    const table=box.querySelector?.('#'+gridId);
    if(!table?.matches?.('table.ui-jqgrid-btable') || !visible(table) ||
       table.closest('.ui-jqgrid')!==box)return null;
    const loading=box.querySelector?.('#load_'+gridId);
    if(loading && visible(loading))return null;
    const input=pager.querySelector?.('input.ui-pg-input');
    const end=pager.querySelector?.('#sp_1_'+pager.id);
    if(!(input instanceof HTMLInputElement) || !visible(input) || !end || !visible(end))return null;
    const p=String(input.value), n=String(end.textContent||'').trim();
    // Only numeric page metadata, never cell content or arbitrary pager text.
    if(!/^\d{1,7}$/.test(p) || !/^\d{1,7}$/.test(n))return null;
    const page=Number(p), total=Number(n);
    if((total===0 && page!==0) || (total>0 && (page<1 || page>total)))return null;
    return {gridId,page,total};
  }
  function pagerButton(el){
    if(!el?.matches?.('td.ui-pg-button') || el.classList?.contains('ui-state-disabled') ||
       el.getAttribute('aria-disabled')==='true' || el.hasAttribute('onclick') || !visible(el))return null;
    const pager=el.closest('div.ui-jqgrid-pager');
    const state=pagerState(pager);
    if(!state)return null;
    for(const [direction,icon] of [['first','first'],['prev','prev'],['next','next'],['last','end']]){
      if(el.id!==direction+'_'+pager.id)continue;
      if(pager.querySelector?.('#'+el.id)!==el || !el.querySelector?.('span.ui-icon-seek-'+icon))return null;
      if((direction==='first'||direction==='prev')?state.page<=1:state.page>=state.total)return null;
      return {...state,direction};
    }
    return null;
  }

  // Discover the server-generated ad_case icons generically. Never evaluate
  // arbitrary onclick text; allow only reviewed dialog openers and refresh.
  const footerSelector='span.img_btnmacdinh[onclick][title],img.img_btnmacdinh[onclick][title]';
  // Only the two reviewed local transfer dialogs are recognized. Never
  // execute their submit button or expose arbitrary dialog content.
  function ancoTransferDialog(){
    if(!anco1Scope())return null;
    const dialogs=Array.from(document.querySelectorAll('.ui-dialog'))
      .filter(d=>d.matches?.('.ui-dialog')&&visible(d));
    if(dialogs.length!==1)return null;
    const wrapper=dialogs[0], body=wrapper.querySelector?.('#dlg_gridSmall');
    if(!body||!visible(body))return null;
    const message=body.querySelector?.('.dlg_content');
    const msg=String(message?.textContent||'').replace(/\s+/g,' ').trim();
    const confirm=msg==='Bạn muốn xác nhận phiếu này?';
    const effect=msg.includes('Vui lòng kiểm tra lại thông tin trước khi Hiệu Lực')&&
      !!body.querySelector?.('#txtNgayChuyen')&&!!body.querySelector?.('#chkHL0');
    if(!confirm&&!effect)return null;
    const grid=document.querySelector(confirm?'#gridMD_00_PVCNoiBo_PDN':'#gridMD_00_PVCNoiBo');
    if(!grid?.matches?.('table.ui-jqgrid-btable')||!visible(grid))return null;
    return {wrapper,body,confirm,effect,name:confirm?'Xác nhận phiếu vận chuyển':'Hiệu lực phiếu vận chuyển'};
  }
  function ancoTransferButton(el,dialog=ancoTransferDialog()){
    if(!dialog||!(el instanceof HTMLButtonElement)||!visible(el)||
       el.closest('.ui-dialog')!==dialog.wrapper||!el.closest('.ui-dialog-buttonpane')||
       dialog.wrapper.querySelector?.('#'+el.id)!==el||el.hasAttribute('onclick'))return null;
    const caption=String(el.innerText||el.textContent||'').trim();
    const close=el.id==='btn-close'&&caption==='Thoát';
    if(!close&&!(el.id==='btn-ok'&&caption==='Đồng ý'))return null;
    const busy=Array.from(dialog.body.querySelectorAll?.('.nhan_loading')||[]).some(visible);
    const allowed=close&&!busy&&!el.disabled&&el.getAttribute('aria-disabled')!=='true'&&
      !el.classList?.contains('ui-state-disabled');
    return {allowed,label:dialog.name+' — '+caption+(allowed?' [open]':' [review required]')};
  }
  function ancoFooter(el){
    if(!anco1Scope() || !el?.matches?.(footerSelector) ||
       !el.closest('.div-left-mouse') ||
       el.closest('.ui-dialog,#div_chuotphai'))return null;
    const title=String(el.getAttribute('title')||'').replace(/\s+/g,' ').trim();
    const handler=String(el.getAttribute('onclick')||'').trim();
    const id=String(el.id||'');
    if(!title||title.length>100 || !/^img_btn[A-Za-z0-9_]{1,100}$/.test(id) ||
       !handler||handler.length>512)return null;
    const disabled=el.classList?.contains('case_disable')||el.classList?.contains('case_hidden')||
       el.classList?.contains('ui-state-disabled')||el.getAttribute('aria-disabled')==='true'||
       !!el.closest('.case_disable,.case_hidden,.ui-state-disabled,[aria-disabled="true"]');
    const args=/^([A-Za-z_][A-Za-z0-9_]*)\(\s*tengrid([012])\s*,\s*(null|id_parent[012])\s*,\s*'([A-Za-z0-9_]{1,100})'\s*,\s*Form_infor([012])\s*,\s*Model_infor([012])\s*,\s*load_stt([012])\s*\)\s*;?$/.exec(handler);
    const refresh=/^click_refresh\(\s*tengrid([012])\s*\)\s*;?$/.exec(handler);
    // AdminFunc01.js clones toolbar icons to pager{grid}_left by changing
    // id="img_btn..." to id="img_btn2...". Bind the cloned icon to its exact
    // pager, grid box and capmodule layout; never trust a title or ID alone.
    const left=el.closest('td[id^="pager"][id$="_left"]');
    const pager=el.closest('div.ui-jqgrid-pager');
    const box=el.closest('.ui-jqgrid');
    const region=el.closest('#div_getdt_0,#div_getdt_1,#div_getdt_2');
    const gridId=String(pager?.id||'').replace(/^pager/,'');
    const level=/^div_getdt_([012])$/.exec(region?.id||'')?.[1];
    const grid=/^gridMD_[A-Za-z0-9_]{1,100}$/.test(gridId)?box?.querySelector?.('#'+gridId):null;
    const loading=grid?box.querySelector?.('#load_'+gridId):null;
    const bound=!!(left&&pager&&box&&region&&level!==undefined&&grid&&
      left.id==='pager'+gridId+'_left'&&pager.id==='pager'+gridId&&box.id==='gbox_'+gridId&&
      pager.querySelector?.('#'+left.id)===left&&box.querySelector?.('#'+pager.id)===pager&&
      grid.matches('table.ui-jqgrid-btable')&&grid.closest('.ui-jqgrid')===box&&
      grid.closest('#div_getdt_0,#div_getdt_1,#div_getdt_2')===region&&
      visible(left)&&visible(pager)&&visible(grid)&&(!loading||!visible(loading)));
    const dialogOpen=Array.from(document.querySelectorAll('.ui-dialog')).some(visible);
    let allowed=false;
    if(bound&&!dialogOpen&&args&&args[2]===level&&args[2]===args[5]&&
       args[2]===args[6]&&args[2]===args[7]&&
       (args[3]==='null'||args[3]==='id_parent'+args[2])&&id==='img_btn2'+args[4]){
      const reviewed={
        CA01XacNhanVCNB_MD00PVCNoiBoPDN:'gridMD_00_PVCNoiBo_PDN',
        CA_01_XuLyVanChuyen:'gridMD_00_PVCNoiBo'
      };
      if(reviewed[args[1]]===gridId&&level==='0'){
        const picked=grid.querySelectorAll('tr.jqgrow.ui-state-highlight,tr.jqgrow[aria-selected="true"]');
        allowed=!!(picked.length===1&&visible(picked[0])&&picked[0].closest('table.ui-jqgrid-btable')===grid);
      }
    }
    if(bound&&!dialogOpen&&refresh&&refresh[1]===level&&id==='img_btn2refresh')allowed=true;
    // Fixed-enum diagnostics for the reviewed footer labels only. No raw
    // onclick, arbitrary function names, cell values or IDs leave the tab.
    let diagnostic='';
    if(!allowed&&!disabled&&['làm mới dữ liệu','xác nhận phiếu vận chuyển','hiệu lực'].includes(title.toLowerCase())){
      const shape=/^(click_refresh|CA01XacNhanVCNB_MD00PVCNoiBoPDN|CA_01_XuLyVanChuyen)\s*\(([^()]*)\)\s*;?$/.exec(handler);
      const pieces=shape?shape[2].split(',').map(x=>x.trim()):[];
      const tag=(x)=>{
        if(/^tengrid[012]?$/.test(x))return 'G'+(x.slice(7)||'X');
        if(/^['"]gridMD_[A-Za-z0-9_]+['"]$/.test(x))return 'L';
        if(x==='null')return 'N';
        if(/^id_parent[012]?$/.test(x))return 'P'+(x.slice(9)||'X');
        if(/^'[A-Za-z0-9_]+'$/.test(x))return 'Q';
        if(/^"[A-Za-z0-9_]+"$/.test(x))return 'D';
        if(/^Form_infor[012]?$/.test(x))return 'F'+(x.slice(10)||'X');
        if(/^Model_infor[012]?$/.test(x))return 'M'+(x.slice(11)||'X');
        if(/^load_stt[012]?$/.test(x))return 'S'+(x.slice(8)||'X');
        return 'X';
      };
      const kind=shape?({click_refresh:'R',CA01XacNhanVCNB_MD00PVCNoiBoPDN:'C',CA_01_XuLyVanChuyen:'E'}[shape[1]]):'X';
      const caseCode=pieces[2]&&/^'[A-Za-z0-9_]+'$/.test(pieces[2])?pieces[2].slice(1,-1):null;
      const ik=id==='img_btnrefresh'||(caseCode&&id==='img_btn'+caseCode)?'I1':
        id==='img_btn2refresh'||(caseCode&&id==='img_btn2'+caseCode)?'I2':'IX';
      const scope=el.closest('.ui-jqgrid')?'B':el.closest('.ui-jqgrid-pager')?'P':'X';
      diagnostic=kind+':'+(pieces.length>6?'many':pieces.map(tag).join('-')||'X')+':'+ik+':'+scope;
    }
    return {title,handler,id,disabled:!!disabled,allowed:!!allowed,diagnostic,gridId:bound?gridId:null,level:bound?level:null};
  }

  function label(el) {
    if(el instanceof HTMLButtonElement&&el.closest('.ui-dialog')){
      const button=ancoTransferButton(el);
      if(button)return button.label;
    }
    const footer=ancoFooter(el);
    if(footer)return footer.title+(footer.level!==null?' ['+(footer.level==='0'?'Master':'Detail '+footer.level)+']':'')+(footer.disabled?' [disabled]':footer.allowed?' [open]':(footer.diagnostic?' ['+footer.diagnostic+']':'')+' [review required]');
    const page=pagerState(el);
    if(page)return page.gridId+' page '+page.page+'/'+page.total;
    const step=pagerButton(el);
    if(step)return step.gridId+' '+step.direction+' '+step.page+'/'+step.total;
    if (isPrintToolbar(el)) return 'Trích Xuất Dữ Liệu ('+
      el.closest('[id$="-pager"]').id.replace(/-pager$/,'')+')';
    // Grid probes reveal only grid IDs, row positions and counts; never row content.
    if(el.matches?.('input.cbox[type="checkbox"]')){
      const row=el.closest('tr.jqgrow');
      const table=row?.closest('table.ui-jqgrid-btable');
      if(row && table){
        const position=Array.from(table.querySelectorAll('tr.jqgrow')).indexOf(row)+1;
        return 'Grid '+(table.id||'unknown')+' checkbox row '+position+
          (el.checked?' [checked]':' [unchecked]');
      }
    }
    if(el.matches?.('table.ui-jqgrid-btable')){
      const rows=Array.from(el.querySelectorAll('tr.jqgrow'));
      const selected=rows.filter(row=>row.classList.contains('ui-state-highlight') ||
        row.getAttribute('aria-selected')==='true' ||
        !!row.querySelector('input.cbox:checked')).length;
      const multi=!!el.closest('.ui-jqgrid')?.querySelector('th[id$="_cb"]');
      const full='Grid '+(el.id||'unknown')+': '+rows.length+' rows, '+selected+
        ' selected, multiselect '+(multi?'yes':'no');
      return full.length<=64?full:'Grid '+(el.id||'unknown')+': '+rows.length+
        ' rows, '+selected+' sel, multi '+(multi?'yes':'no');
    }
    if(el.matches?.('tr.jqgrow')){
      const table=el.closest('table.ui-jqgrid-btable');
      const rowNumber=table?Array.from(table.querySelectorAll('tr.jqgrow')).indexOf(el)+1:0;
      const selected=el.classList.contains('ui-state-highlight') ||
        el.getAttribute('aria-selected')==='true' || !!el.querySelector('input.cbox:checked');
      return 'Grid '+(table?.id||'unknown')+' row '+rowNumber+
        (selected?' [selected]':'');
    }
    const anco=anco1Menu(el);
    if(anco)return anco.label;
    if(moduleUrl(el)){
      const name=el.querySelector?.('.name span');
      if(name)return String(name.innerText||name.textContent||'');
    }
    if(el instanceof HTMLInputElement && ['button','submit','reset'].includes(el.type))
      return String(el.value||el.getAttribute('aria-label')||'');
    const attr=el.getAttribute('aria-label')||el.getAttribute('title')||
      el.getAttribute('placeholder')||'';
    if(attr)return String(attr);
    if(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ||
       el instanceof HTMLSelectElement){
      const explicit=el.id ? document.querySelector('label[for="'+CSS.escape(el.id)+'"]'):null;
      if(explicit)return explicit.textContent||'';
      const parent=el.closest('label');
      if(parent)return parent.textContent||'';
      return el.name||el.id||el.localName;
    }
    return el.innerText||el.textContent||'';
  }
  function visible(el) {
    if(!el?.isConnected || el.closest('[hidden],[inert],[aria-hidden="true"]'))return false;
    if(el.matches(':disabled'))return false;
    const r=el.getBoundingClientRect();
    if(r.width<2||r.height<2)return false;
    const cs=getComputedStyle(el);
    if(cs.visibility==='hidden'||cs.display==='none')return false;
    if(cs.opacity!=='0')return true;
    // Anco1 intentionally makes native jqGrid checkboxes transparent and
    // paints the selection marker in the visible cell (css/style.css).
    // Do not generalize this exception to other invisible controls.
    if(origin!=='http://localhost' ||
       location.pathname.toLowerCase()!=='/anco1/mainpage.aspx' ||
       desired.pathname.toLowerCase()!=='/anco1/' ||
       !el.matches?.('input.cbox[type="checkbox"]') ||
       !(el instanceof HTMLInputElement) || el.disabled)return false;
    const row=el.closest('tr.jqgrow');
    const table=row?.closest('table.ui-jqgrid-btable');
    const cell=el.closest('td');
    return !!(row?.id && table?.id && cell &&
       el.id==='jqg_'+table.id+'_'+row.id &&
       visible(cell) && visible(row) && visible(table));
  }
  function kind(el){
    if(ancoFooter(el))return 'gridfooter';
    if(isPrintToolbar(el))return 'printmenu';
    if(isPrintChoice(el))return 'printchoice';
    if(el.matches?.('input.cbox[type="checkbox"]') &&
       el.closest('tr.jqgrow')?.closest('table.ui-jqgrid-btable'))return 'gridcheck';
    if(el.matches?.('table.ui-jqgrid-btable'))return 'gridinfo';
    if(el.matches?.('tr.jqgrow') && el.closest('table.ui-jqgrid-btable'))return 'gridrow';
    if(moduleUrl(el))return 'module';
    if(el instanceof HTMLAnchorElement) {
      if(!el.hasAttribute('href'))return null;
      return 'link';
    }
    if(el instanceof HTMLButtonElement || ['button','menuitem'].includes(el.getAttribute('role')) ||
       (el instanceof HTMLInputElement && ['button','submit','reset'].includes(el.type)))
      return 'button';
    if(el instanceof HTMLTextAreaElement||el instanceof HTMLSelectElement)return 'field';
    if(el instanceof HTMLInputElement){
      if(['text','search','number','email','tel','url'].includes(el.type))return 'field';
    }
    return null;
  }
  function collect() {
    const printMenus=Array.from(document.querySelectorAll('td.ui-pg-button[title="Trích Xuất Dữ Liệu"]'))
      .filter(el=>isPrintToolbar(el) && !el.classList?.contains?.('ui-state-disabled') &&
        visible(el.closest?.('#grid_ds_ctxkNV-pager, #grid_ds_po-pager, #grid_ds_hoadon-pager')))
      .map(el=>({el,kind:'printmenu'}));
    const ordinaryBase=Array.from(document.querySelectorAll('a[href],button,input,textarea,select,[role="button"],[role="menuitem"],#ribbon .tab-content .items[onclick],.menu_td_menuchinh div[id^="div_"][onclick],.menu_td_menuchinh td[id^="td_"][onclick],.cl_td_module span[id^="span_"][onclick],.div-left-mouse span.img_btnmacdinh[onclick][title],.div-left-mouse img.img_btnmacdinh[onclick][title]'))
      .filter(visible).map(el=>({el,kind:kind(el)})).filter(x=>x.kind);
    const ordinary=[...printMenus,...ordinaryBase.filter(x=>!printMenus.some(p=>p.el===x.el))];
    // Reserve a few controls for live jqGrid structure and safe row selection,
    // while keeping the existing 2-stage ribbon and detail tabs accessible.
    const tables=Array.from(document.querySelectorAll('table.ui-jqgrid-btable'))
      .filter(el=>el.matches?.('table.ui-jqgrid-btable') &&
        typeof el.querySelectorAll==='function' && visible(el))
      .sort((a,b)=>a.getBoundingClientRect().top-b.getBoundingClientRect().top);
    const grids=tables.slice(0,3).map(el=>({el,kind:'gridinfo'}));
    const localAnco1=anco1Scope();
    const pageControls=localAnco1?tables.slice(0,3).flatMap(table=>{
      if(!reviewedPagerGrids.has(table.id))return [];
      const pager=table.closest('.ui-jqgrid')?.querySelector?.('#pager'+table.id);
      const state=pagerState(pager);
      if(!state)return [];
      const out=[{el:pager,kind:'gridpage'}];
      for(const direction of ['first','prev','next','last']){
        const el=pager.querySelector?.('#'+direction+'_'+pager.id);
        if(pagerButton(el))out.push({el,kind:'gridpager'});
      }
      return out;
    }):[];
    const scanTables=localAnco1?tables.slice(0,3):tables;
    const rowGroups=scanTables.map(table=>Array.from(table.querySelectorAll('tr.jqgrow'))
      .filter(visible).map(el=>({el,kind:'gridrow'})));
    const checkGroups=scanTables.map(table=>Array.from(table.querySelectorAll('tr.jqgrow input.cbox[type="checkbox"]'))
      .filter(visible).filter(el=>el.closest('tr.jqgrow')?.closest('table.ui-jqgrid-btable')===table)
      .map(el=>({el,kind:'gridcheck'})));
    // Reserve controls for each visible grid, rather than letting the master
    // consume all row/checkbox slots. The bounded protocol remains unchanged.
    function balanced(groups,limit){
      const out=[];
      for(let i=0;out.length<limit && groups.some(g=>g.length>i);i++){
        for(const g of groups){
          if(g[i])out.push(g[i]);
          if(out.length===limit)break;
        }
      }
      return out;
    }
    const gridRows=localAnco1?balanced(rowGroups,6):rowGroups.flat().slice(0,5);
    const gridChecks=localAnco1?balanced(checkGroups,6):checkGroups.flat().slice(0,3);
    // Give the print dialog and its radio choices precedence over numerous
    // jqGrid filter fields, without hiding the top-level ribbon navigation.
    const featured=ordinary.filter(x =>
      x.kind==='gridfooter' || x.kind==='printmenu' || x.kind==='printchoice' ||
      (x.kind==='button' &&
       !!x.el.closest?.('.ui-dialog')?.querySelector?.(
         '#dialog-print-pkli-ctxk, #dialog-print-po, #dialog-print-hoadon')));
    const rest=ordinary.filter(x=>!featured.includes(x) &&
      (!localAnco1 || (!['gridinfo','gridrow','gridcheck'].includes(x.kind) &&
         !x.el.closest?.('div.ui-jqgrid-pager')?.id?.match(/^pagergridMD_00_(?:DVTJQGS|DSDHJQGS)$/))));
    const reserved=[...featured.slice(0,18),...grids,...gridRows,...gridChecks,...pageControls];
    const transferDialog=ancoTransferDialog();
    const entries=transferDialog ? ordinary.filter(x=>ancoTransferButton(x.el,transferDialog)).slice(0,MAX) :
      localAnco1 && grids.length ?
      [...rest.slice(0,Math.max(0,MAX-reserved.length)),...reserved].slice(0,MAX) :
      grids.length ?
      [...rest.slice(0,24),...featured.slice(0,18),...rest.slice(24,37),...grids,
       ...gridRows,...gridChecks,...rest.slice(37)].slice(0,MAX) :
      [...rest.slice(0,24),...featured.slice(0,18),...rest.slice(24)].slice(0,MAX);
    return entries.map((x,i)=>{
        const el=x.el;
        const name=String(label(el)).replace(/\s+/g,' ').trim().slice(0,96);
        let href='';
        if(x.kind==='module')href=moduleUrl(el)||'invalid';
        if(x.kind==='gridfooter')href=ancoFooter(el)?.handler||'invalid';
        if(x.kind==='link') {
          try {
            const u=new URL(el.getAttribute('href'),document.baseURI);
            href=u.origin+u.pathname;
          }catch{href='invalid';}
        }
        const type=String(el.getAttribute('type')||el.localName).slice(0,32);
        return {el,kind:x.kind,id:'c'+i,label:name,
          fingerprint:[x.kind,el.localName,type,el.name||'',el.id||'',name,href].join('|')};
      });
  }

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

  // Owner-authorized localhost test installation. The browser's actual grid
  // is the transaction guard; no IIS or database name discovery is performed.
  const transferTask=['anco1.transfer.status','anco1.transfer.confirm','anco1.transfer.prepare','anco1.transfer.effect'].includes(task.kind);
  function transferCell(row,grid,key){
    const cells=Array.from(row?.querySelectorAll('td[aria-describedby="'+grid+'_'+key+'"]')||[]);
    return cells.length===1&&visible(cells[0])&&cells[0].closest('tr.jqgrow')===row?cells[0]:null;
  }
  function transferText(row,grid,key){
    return String(transferCell(row,grid,key)?.innerText||'').replace(/\s+/g,' ').trim();
  }
  function transferNumber(value){
    const s=String(value??'').trim();
    if(s==='')return 0;
    if(!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(s))return NaN;
    return Number(s.replace(/,/g,''));
  }
  function transferState(row,grid){
    const c=transferCell(row,grid,'md_trangthai_id');
    const vals=[c?.innerText,c?.getAttribute('title'),...Array.from(c?.querySelectorAll?.('[title]')||[]).map(x=>x.getAttribute('title'))];
    const map=new Map([['SOANTHAO','SOANTHAO'],['DANHAN','DANHAN'],['HIEULUC','HIEULUC'],
      ['SOẠN THẢO','SOANTHAO'],['ĐÃ XÁC NHẬN','DANHAN'],['ĐÃ NHẬN','DANHAN'],['HIỆU LỰC','HIEULUC']]);
    const states=new Set(vals.map(x=>map.get(String(x||'').replace(/\s+/g,' ').trim().toUpperCase())).filter(Boolean));
    return states.size===1?[...states][0]:null;
  }
  function transferMaster(stage){
    const candidates=['gridMD_00_PVCNoiBo_PDN','gridMD_00_PVCNoiBo'].map(id=>document.querySelector('#'+id))
      .filter(g=>g?.matches('table.ui-jqgrid-btable')&&visible(g));
    if(candidates.length!==1)return null;
    const grid=candidates[0], id=grid.id;
    if(stage==='confirm'&&id!=='gridMD_00_PVCNoiBo_PDN'||['prepare','effect'].includes(stage)&&id!=='gridMD_00_PVCNoiBo')return null;
    const box=grid.closest('.ui-jqgrid');
    if(box?.id!=='gbox_'+id||box.querySelector('#'+id)!==grid)return null;
    const loading=box.querySelector('#load_'+id);
    if(loading&&visible(loading))return fail('LOADING');
    const selected=Array.from(grid.querySelectorAll('tr.jqgrow.ui-state-highlight,tr.jqgrow[aria-selected="true"]'));
    if(selected.length!==1||!visible(selected[0])||selected[0].closest('table.ui-jqgrid-btable')!==grid)return null;
    const row=selected[0];
    if(transferText(row,id,'sochungtu')!==task.documentNumber||
       transferText(row,id,'tukho')!=='KHO TP THEO LSX'||
       transferText(row,id,'denkho')!=='KHO TP THEO PO')return null;
    const state=transferState(row,id);
    return state?{grid,row,state}:null;
  }
  let transferDetailReason='NONE';
  function transferDetails(master){
    const fail=reason=>{transferDetailReason=reason;return null;};
    const detailId='gridMD_01_CacDongVanChuyen';
    if(master.grid.id!=='gridMD_00_PVCNoiBo')return fail('MODULE');
    const detail=document.querySelector('#'+detailId);
    const box=detail?.closest('.ui-jqgrid');
    if(!detail?.matches('table.ui-jqgrid-btable')||!visible(detail)||box?.id!=='gbox_'+detailId||
       box.querySelector('#'+detailId)!==detail)return fail('GRID');
    const loading=box.querySelector('#load_'+detailId);
    if(loading&&visible(loading))return null;
    const pager=box.querySelector('#pager'+detailId);
    const page=pager?.querySelector('input.ui-pg-input');
    const last=pager?.querySelector('#sp_1_pager'+detailId);
    if(!page||String(page.value)!=='1'||String(last?.textContent||'').trim()!=='1')return fail('PAGER');
    if(Array.from(box.querySelectorAll('tr.ui-search-toolbar input,tr.ui-search-toolbar select')).some(x=>String(x.value||'').trim()!==''))return fail('FILTER');
    const rows=Array.from(detail.querySelectorAll('tr.jqgrow'));
    const link=task.gridLink;
    if(link?.ok===false)return fail('LINK_'+link.reason);
    if(rows.length<1||rows.length>1000||new Set(rows.map(r=>r.id)).size!==rows.length||
       rows.some(r=>!r.id||!visible(r)||r.closest('table.ui-jqgrid-btable')!==detail)||
       link?.masterId!==master.row.id||!Array.isArray(link?.rows)||link.rows.length!==rows.length||
       rows.some((r,i)=>r.id!==link.rows[i]))return fail('LINK_ROWS');
    const entries=rows.map(row=>{
      const rc=transferCell(row,detailId,'soluong_muonchuyen');
      const ac=transferCell(row,detailId,'soluong_dichchuyen');
      if(!rc||!ac)return null;
      const requested=transferNumber(rc.innerText);
      const inputs=Array.from(ac.querySelectorAll('input'));
      const input=inputs[0];
      if(inputs.length>1)return null;
      if(input&&(!(input instanceof HTMLInputElement)||!['text','number'].includes(input.type)||
         input.id!==row.id+'_soluong_dichchuyen'||input.disabled||input.readOnly||!visible(input)))return null;
      const actual=transferNumber(input?input.value:ac.innerText);
      return Number.isFinite(requested)&&Number.isFinite(actual)&&requested>=0&&actual>=0&&actual<=requested?{input,requested,actual}:null;
    });
    if(entries.some(x=>!x))return fail('ENTRIES');
    return {detail,entries};
  }
  if(transferTask&&(!anco1Scope()||!/^PVC\/\d{5}\/\d{2}$/.test(task.documentNumber||'')||task.transferGuard?.localTest!==true))
    return {status:'unavailable',code:'TEST_TRANSFER_GUARD_REQUIRED',url:safeUrl()};
  if(task.kind==='anco1.transfer.status'){
    const master=transferMaster('status');
    if(!master)return {status:'unavailable',code:'TRANSFER_GRID_MISMATCH',url:safeUrl()};
    const detail=transferDetails(master);
    return {status:'ok',code:'TRANSFER_UI_STATUS',url:safeUrl(),state:master.state,
      module:master.grid.id==='gridMD_00_PVCNoiBo_PDN'?'request':'transfer',
      rowCount:detail?.entries.length??null,totalRequested:detail?detail.entries.reduce((a,r)=>a+r.requested,0):null,
      totalActual:detail?detail.entries.reduce((a,r)=>a+r.actual,0):null,
      detailReason:detail?null:transferDetailReason};
  }
  const controls=collect();
  async function controlToken(items){
    const snapshot=JSON.stringify([safeUrl(),items.map(x=>x.fingerprint)]);
    const bytes=new TextEncoder().encode(snapshot);
    const sha=await crypto.subtle.digest('SHA-256',bytes);
    return Array.from(new Uint8Array(sha).slice(0,12),b=>b.toString(16).padStart(2,'0')).join('');
  }
  const pageToken=await controlToken(controls);
  if(task.kind==='menu.open'){
    const target=String(task.menuLabel||'').replace(/\s+/g,' ').trim();
    if(!target||target.length>96)return {status:'unavailable',code:'MENU_TARGET_NOT_FOUND',url:safeUrl()};
    let candidates=controls.filter(x=>
      String(x.label||'').replace(/\s+/g,' ').trim()===target&&
      (x.kind==='module'?!!moduleUrl(x.el):genericNavigation(x.el)));
    // AHL's level-1 menu rows are pre-rendered inside display:none tables.
    // Exact label-only navigation may select one such reviewed loadContent()
    // row even while its parent group is collapsed; never accept arbitrary JS.
    if(candidates.length===0 && desired.pathname.toLowerCase()==='/anhiepluc/' &&
       location.pathname.toLowerCase()==='/anhiepluc/mainpage.aspx'){
      candidates=Array.from(document.querySelectorAll('.menu_td_menuchinh td[id^="td_"][onclick]'))
        .map(el=>({el,kind:'module',label:label(el),fingerprint:moduleUrl(el)}))
        .filter(x=>anco1Menu(x.el)?.role==='leaf' && !!x.fingerprint &&
          String(x.label||'').replace(/\s+/g,' ').trim()===target);
    }
    if((anco1Scope() || (origin==='http://localhost' &&
       location.pathname.toLowerCase()==='/anhiepluc/mainpage.aspx' &&
       desired.pathname.toLowerCase()==='/anhiepluc/'))&&candidates.length>1){
      const weight={leaf:3,nested:2,group:1};
      const ranked=candidates.map(x=>({x,w:weight[anco1Menu(x.el)?.role]||0}));
      const top=Math.max(...ranked.map(x=>x.w));
      candidates=ranked.filter(x=>x.w===top).map(x=>x.x);
    }
    if(candidates.length===0)return {status:'unavailable',code:'MENU_TARGET_NOT_FOUND',url:safeUrl()};
    if(candidates.length!==1)return {status:'unavailable',code:'MENU_AMBIGUOUS',url:safeUrl()};
    const chosen=candidates[0];
    const beforeToken=pageToken;
    const menuMeta=anco1Menu(chosen.el);
    if(desired.pathname.toLowerCase()==='/anhiepluc/' && menuMeta?.role==='group'){
      const menuId=String(chosen.el.id||'').replace(/^div_/,'');
      const tr=menuId?document.querySelector('#tr_'+CSS.escape(menuId)):null;
      const submenu=tr?.querySelector?.(':scope > td > table')||chosen.el.nextElementSibling;
      if(!submenu?.matches?.('table'))return {status:'unavailable',code:'MENU_TARGET_NOT_FOUND',url:safeUrl()};
      const opening=!submenu.classList.contains('menu_btndanhan') || !visible(submenu);
      submenu.classList.toggle('menu_btndanhan',opening);
      if(opening){
        submenu.style.removeProperty('display');
        if(!visible(submenu))submenu.style.display='table';
        chosen.el.style.padding='4px 0 3px 0';
      }else{
        submenu.style.display='none';
        submenu.classList.remove('menu_btndanhan');
        chosen.el.style.padding='0px 0 3px 0';
      }
    }else chosen.el.click();
    const deadline=Date.now()+5000;
    let latest=controls,newToken=beforeToken,verified=false;
    let changedAt=0,stableSince=0,lastToken=beforeToken,gridIds=[];
    while(Date.now()<deadline){
      await new Promise(resolve=>setTimeout(resolve,80));
      if(location.origin!==desired.origin||!location.pathname.startsWith(desired.pathname))
        return {status:'unavailable',code:'ACTIVE_TAB_CHANGED',url:safeUrl()};
      latest=collect();
      newToken=await controlToken(latest);
      const now=Date.now();
      const busy=Array.from(document.querySelectorAll('.nhan_loading,div[id^="load_"]')).some(visible);
      gridIds=[...new Set(latest.filter(x=>x.kind==='gridinfo')
        .map(x=>String(x.el?.id||'')).filter(x=>/^gridMD_[A-Za-z0-9_]{1,76}$/.test(x)))].slice(0,6);
      if(newToken!==beforeToken){
        if(!changedAt)changedAt=now;
        if(!busy&&newToken===lastToken){
          if(!stableSince)stableSince=now;
        }else{
          stableSince=0;
        }
        // Grid-backed modules finish as soon as at least one jqGrid is visible
        // and the post-click snapshot has remained unchanged briefly.
        if(gridIds.length>0&&!busy&&stableSince&&now-stableSince>=160){
          verified=true;break;
        }
        // Some navigation targets legitimately have no jqGrid. Do not mistake
        // the early menu DOM mutation for completion: require a longer stable
        // window before accepting a gridless destination.
        if(!busy&&stableSince&&now-changedAt>=2500&&now-stableSince>=320){
          verified=true;break;
        }
      }
      lastToken=newToken;
    }
    if(!verified)return {status:'unavailable',code:'MENU_VERIFY_TIMEOUT',url:safeUrl()};
    return {status:'ok',code:'MENU_OPENED',url:safeUrl(),menuLabel:target,gridIds};
  }
  if(task.kind==='controls')return {
    status:'ok',url:safeUrl(),pageToken,
    controls:controls.map(({id,kind,label})=>({id,kind,label}))
  };
  if(!['click','fill','unit.read','grid.schema','grid.read','anco1.transfer.confirm','anco1.transfer.prepare','anco1.transfer.effect'].includes(task.kind) || task.pageToken!==pageToken)
    return {status:'unavailable',code:'PAGE_CHANGED',url:safeUrl()};

  // After the asynchronous digest, verify every descriptor still matches the
  // DOM. Dynamic pages must be inspected again rather than acting on old IDs.
  const refreshed=collect();
  if(refreshed.length!==controls.length ||
     refreshed.some((x,i)=>x.fingerprint!==controls[i].fingerprint ||
       x.el!==controls[i].el))
    return {status:'unavailable',code:'PAGE_CHANGED',url:safeUrl()};
  const chosen=controls.find(x=>x.id===task.controlId);
  if(!chosen)return {status:'unavailable',code:'CONTROL_NOT_FOUND',url:safeUrl()};
  const el=chosen.el;
  if(!visible(el))return {status:'unavailable',code:'CONTROL_NOT_ACTIONABLE',url:safeUrl()};
  const beforeUrl=safeUrl();

  if(transferTask){
    const reject=code=>({status:'unavailable',code,url:beforeUrl});
    const stage=task.kind.split('.').at(-1);
    const master=transferMaster(stage);
    if(!master)return reject('TRANSFER_GRID_MISMATCH');
    if(master.state!==(stage==='confirm'?'SOANTHAO':'DANHAN'))return reject('TRANSFER_STATE');
    function validButton(dialog){
      return !!(dialog&&ancoTransferButton(el,dialog)&&el.id==='btn-ok'&&!el.disabled&&
        el.getAttribute('aria-disabled')!=='true'&&!el.classList?.contains('ui-state-disabled')&&
        !Array.from(dialog.body.querySelectorAll?.('.nhan_loading')||[]).some(visible));
    }
    if(stage==='confirm'){
      const dialog=ancoTransferDialog();
      if(!dialog?.confirm||!validButton(dialog))return reject('TRANSFER_DIALOG_MISMATCH');
      el.click();
      return {status:'ok',code:'TRANSFER_SUBMIT_CLICKED',controlId:task.controlId,url:beforeUrl};
    }
    const detail=transferDetails(master);
    if(!detail||detail.entries.some(x=>!x.input)||!detail.entries.some(x=>x.requested>=1))
      return reject('TRANSFER_GRID_MISMATCH');
    const editors=detail.entries;
    function validAmounts(){
      const values=editors.map(x=>transferNumber(x.input.value));
      return values.every((n,i)=>Number.isFinite(n)&&(n===0||n===1)&&n<=editors[i].requested)&&
        values.reduce((a,b)=>a+b,0)===1;
    }
    if(stage==='prepare'){
      if(ancoTransferDialog()||chosen.kind!=='gridinfo'||el!==detail.detail)return reject('TRANSFER_DIALOG_MISMATCH');
      if(validAmounts())return {status:'ok',code:'TRANSFER_PREPARED',controlId:task.controlId,url:beforeUrl};
      if(editors.some(x=>x.actual!==0))return reject('TRANSFER_QUANTITY');
      const target=editors.find(x=>x.requested>=1);
      const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;
      if(!target||!setter)return reject('TRANSFER_QUANTITY');
      setter.call(target.input,'1');
      for(const type of ['input','change','focusout'])target.input.dispatchEvent(new Event(type,{bubbles:true}));
      if(!validAmounts())return reject('TRANSFER_QUANTITY');
      return {status:'ok',code:'TRANSFER_PREPARED',controlId:task.controlId,url:beforeUrl};
    }
    const dialog=ancoTransferDialog();
    if(!dialog?.effect||!validButton(dialog)||
       !String(dialog.body.querySelector('#txtNgayChuyen')?.value||'').trim()||
       dialog.body.querySelector('#chkHL0')?.checked!==false)
      return reject('TRANSFER_DIALOG_MISMATCH');
    if(!validAmounts())return reject('TRANSFER_QUANTITY');
    el.click();
    return {status:'ok',code:'TRANSFER_SUBMIT_CLICKED',controlId:task.controlId,url:beforeUrl};
  }

  if(task.kind==='grid.schema'||task.kind==='grid.read'){
    const reject=code=>({status:'unavailable',code,url:beforeUrl});
    // jqGrid inspection is project-agnostic on the exact user-pinned site.
    // Field-level protection still applies before any row value can be returned.
    if(chosen.kind!=='gridinfo' ||
       !/^[A-Za-z_][A-Za-z0-9_.:-]{0,100}$/.test(el.id||'') ||
       el.id.endsWith('_frozen') || !el.matches('table.ui-jqgrid-btable'))return reject('ACTION_BLOCKED');
    const table=el, id=table.id, box=table.closest('.ui-jqgrid');
    if(box?.id!=='gbox_'+id || box.querySelector('#'+id)!==table)return reject('GRID_STRUCTURE');
    function describe(){
      if(!visible(table)||table.closest('.ui-jqgrid')!==box||
         box.querySelector('#'+id)!==table)return null;
      const load=box.querySelector('#load_'+id);
      if(load&&visible(load))return null;
      const prefix=id+'_', seen=new Set(), columns=[];
      for(const header of box.querySelectorAll('th[id]')){
        if(!header.id.startsWith(prefix)||!visible(header)||
           header.closest('.ui-jqgrid')!==box||!header.closest('.ui-jqgrid-hdiv')||
           header.closest('.frozen-div'))continue;
        const key=header.id.slice(prefix.length);
        if(!/^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/.test(key)||['rn','cb','subgrid'].includes(key))continue;
        if(seen.has(key))return null; // ambiguous header, never guess
        seen.add(key);
        const title=String(header.querySelector?.('.ui-jqgrid-sortable')?.innerText||header.innerText||key)
          .replace(/[\u0000-\u001f\u007f]+/g,' ').replace(/\s+/g,' ').trim().slice(0,80);
        columns.push({key,title:title||key,readable:!gridProtected(key,title)});
      }
      if(!columns.length||columns.length>128)return null;
      const rows=Array.from(table.querySelectorAll('tr.jqgrow')).filter(r=>
        visible(r)&&r.closest('table.ui-jqgrid-btable')===table&&r.id&&r.id!=='0'&&r.id!=='notData(404)');
      if(rows.length>10000||new Set(rows.map(r=>r.id)).size!==rows.length)return null;
      const selectedRows=rows.flatMap((r,i)=>r.classList.contains('ui-state-highlight')||
        r.getAttribute('aria-selected')==='true'||!!r.querySelector('input.cbox:checked')?[i+1]:[]);
      const identity=JSON.stringify([pageToken,id,columns,rows.map(r=>r.id),selectedRows]);
      return {columns,rows,selectedRows,identity};
    }
    const first=describe();
    if(!first)return reject('GRID_STRUCTURE');
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(first.identity));
    const gridToken=Array.from(new Uint8Array(digest).slice(0,12),b=>b.toString(16).padStart(2,'0')).join('');
    const current=describe();
    if(!current||current.identity!==first.identity||current.rows.some((r,i)=>r!==first.rows[i]))return reject('PAGE_CHANGED');
    if(task.kind==='grid.schema')return {status:'ok',code:'GRID_SCHEMA',url:beforeUrl,
      controlId:task.controlId,gridId:id,gridToken,rowCount:current.rows.length,
      selectedCount:current.selectedRows.length,selectedRows:current.selectedRows.slice(0,100),columns:current.columns};
    if(task.gridToken!==gridToken)return reject('GRID_CHANGED');
    if(!Array.isArray(task.columns)||task.columns.length<1||task.columns.length>12||
       new Set(task.columns).size!==task.columns.length)return reject('GRID_COLUMN_BLOCKED');
    const columns=task.columns.map(key=>current.columns.find(c=>c.key===key));
    if(columns.some(c=>!c?.readable))return reject('GRID_COLUMN_BLOCKED');
    let positions;
    if(task.rowMode==='selected'){
      positions=current.selectedRows;
    }else if(task.rowMode==='range'&&Number.isSafeInteger(task.rowStart)&&
       Number.isSafeInteger(task.rowCount)&&task.rowStart>=1&&task.rowCount>=1&&
       task.rowStart+task.rowCount-1<=current.rows.length&&task.rowCount<=48){
      positions=Array.from({length:task.rowCount},(_,i)=>task.rowStart+i);
    }else return reject('GRID_RANGE');
    if(!positions.length||positions.length*columns.length>48)return reject('GRID_RANGE');
    const rows=positions.map(position=>{
      const row=current.rows[position-1];
      return {position,values:columns.map(c=>{
        const cells=Array.from(row.querySelectorAll('td[aria-describedby="'+id+'_'+c.key+'"]'));
        if(cells.length!==1||cells[0].closest('tr.jqgrow')!==row||!visible(cells[0]))return {state:'unavailable'};
        if(cells[0].querySelector('input,textarea,select,button,[contenteditable]'))return {state:'unavailable'};
        return gridValue(String(cells[0].innerText||''));
      })};
    });
    return {status:'ok',code:'GRID_READ',url:beforeUrl,controlId:task.controlId,
      gridId:id,gridToken,columns,rows};
  }

  if(task.kind==='unit.read'){
    // Explicit one-row read of two reviewed visible dictionary columns.
    const table=el.closest('table.ui-jqgrid-btable');
    const id='gridMD_00_DVTJQGS';
    if(!anco1Scope() || chosen.kind!=='gridrow' || !el.matches('tr.jqgrow') ||
       table?.id!==id || !visible(table))return {status:'unavailable',code:'ACTION_BLOCKED',url:beforeUrl};
    const box=table.closest('.ui-jqgrid');
    if(box?.id!=='gbox_'+id || box.querySelector('#'+id)!==table ||
       !pagerState(box.querySelector('#pager'+id)))
      return {status:'unavailable',code:'ACTION_BLOCKED',url:beforeUrl};
    function cell(alias){
      // Reviewed fixed entity/form fields for MD_00_DVTJQGS. No dynamic
      // filter lookup: filter SQL indexes and column aliases differ.
      if(!['ma_edi','ten_dvt'].includes(alias))return {error:'ALIAS'};
      const cells=Array.from(el.querySelectorAll('td[aria-describedby="'+id+'_'+alias+'"]'));
      if(cells.length!==1 || cells[0].closest('tr.jqgrow')!==el)return {error:'CELL'};
      if(!visible(cells[0]))return {error:'HIDDEN'};
      // Formatter links/spans may wrap ordinary displayed text. Do not
      // inspect attributes or URLs, click, or read form values.
      if(cells[0].querySelector('input,textarea,select,button,[contenteditable]'))return {error:'EDITOR'};
      return {value:String(cells[0].innerText||'').trim()};
    }
    const a=cell('ma_edi'), b=cell('ten_dvt');
    const code=a.value, name=b.value;
    const reject=reason=>({status:'unavailable',code:reason,url:beforeUrl});
    if(a.error)return reject('UNIT_CODE_'+a.error);
    if(b.error)return reject('UNIT_NAME_'+b.error);
    if(!code || !/^[A-Za-z0-9_.-]{1,12}$/.test(code) || /\d{6,}/.test(code))
      return reject('UNIT_CODE_FORMAT');
    if(!name || !/^[\p{L}\p{M}0-9 ()²³./-]{1,40}$/u.test(name) ||
       /\d{6,}|(?:https?|www\.)/i.test(name))
      return reject('UNIT_NAME_FORMAT');
    return {status:'ok',code:'UNIT_ROW_READ',controlId:task.controlId,url:beforeUrl,
      unit:{code,name}};
  }

  if(task.kind==='click'){
    const transferDialog=ancoTransferDialog();
    if(transferDialog){
      const button=ancoTransferButton(el,transferDialog);
      if(!button?.allowed)return {status:'unavailable',code:'ACTION_BLOCKED',url:beforeUrl};
      el.click();
      return {status:'ok',code:'CONTROL_CLICKED',controlId:task.controlId,url:beforeUrl};
    }
    if(anco1Scope()&&el.id==='btn-ok'&&el.closest('.ui-dialog'))
      return {status:'unavailable',code:'ACTION_BLOCKED',url:beforeUrl};
    if(chosen.kind==='gridfooter'){
      const footer=ancoFooter(el);
      if(!footer||footer.disabled||!footer.allowed)
        return {status:'unavailable',code:'ACTION_BLOCKED',url:beforeUrl};
      el.click();
      return {status:'ok',code:'CONTROL_CLICKED',controlId:task.controlId,url:beforeUrl};
    }
    if(chosen.kind==='gridpager'){
      if(!pagerButton(el))return {status:'unavailable',code:'ACTION_BLOCKED',url:beforeUrl};
      el.click();
      return {status:'ok',code:'CONTROL_CLICKED',controlId:task.controlId,url:beforeUrl};
    }
    if(chosen.kind==='printmenu' || chosen.kind==='printchoice'){
      if(chosen.kind==='printmenu'?!isPrintToolbar(el):!isPrintChoice(el))
        return {status:'unavailable',code:'ACTION_BLOCKED',url:beforeUrl};
      el.click();
      return {status:'ok',code:'CONTROL_CLICKED',controlId:task.controlId,url:beforeUrl};
    }
    if(chosen.kind==='gridcheck'){
      if(!el.matches('input.cbox[type="checkbox"]') ||
         !el.closest('tr.jqgrow')?.closest('table.ui-jqgrid-btable'))
        return {status:'unavailable',code:'ACTION_BLOCKED',url:beforeUrl};
      el.click();
      return {status:'ok',code:'CONTROL_CLICKED',controlId:task.controlId,url:beforeUrl};
    }
    if(chosen.kind==='gridrow'){
      // Only a visible jqGrid data row can be selected; never a form submit,
      // grid pager command, or arbitrary page element.
      if(!el.matches('tr.jqgrow') || !el.closest('table.ui-jqgrid-btable'))
        return {status:'unavailable',code:'ACTION_BLOCKED',url:beforeUrl};
      el.click();
      return {status:'ok',code:'CONTROL_CLICKED',controlId:task.controlId,url:beforeUrl};
    }
    if(!['link','button','module'].includes(chosen.kind))
      return {status:'unavailable',code:'CONTROL_NOT_ACTIONABLE',url:beforeUrl};
    // Do not submit forms, log out, delete, save, change effectiveness or make
    // irreversible changes in this first navigation-only interaction release.
    const text=chosen.label.toLowerCase();
    if(chosen.kind!=='module' && /(?:\b(?:save|delete|remove|logout|log out|sign out|submit|confirm|checkout|pay|approve|apply|update|cancel|reset)\b|xóa|xoá|lưu|đăng xuất|hiệu lực|thanh toán|duyệt|cập nhật|hủy)/i.test(text))
      return {status:'unavailable',code:'ACTION_BLOCKED',url:beforeUrl};
    if(el.closest('form')&&(el instanceof HTMLButtonElement && el.type!=='button' ||
       el instanceof HTMLInputElement && el.type!=='button'))
      return {status:'unavailable',code:'ACTION_BLOCKED',url:beforeUrl};
    if(chosen.kind==='module' && !moduleUrl(el))
      return {status:'unavailable',code:'ACTION_BLOCKED',url:beforeUrl};
    if(chosen.kind==='link'){
      let link;
      try { link=new URL(el.getAttribute('href'),document.baseURI); }
      catch{return {status:'unavailable',code:'ACTION_BLOCKED',url:beforeUrl};}
      // A javascript: link can post a WebForms form; not safe to invoke yet.
      if(!['http:','https:'].includes(link.protocol)||
          link.origin!==desired.origin||
          !link.pathname.startsWith(desired.pathname)||
          el.hasAttribute('download'))
        return {status:'unavailable',code:'ACTION_BLOCKED',url:beforeUrl};
    }
    el.click();
    return {status:'ok',code:'CONTROL_CLICKED',controlId:task.controlId,url:beforeUrl};
  }
  if(chosen.kind!=='field')
    return {status:'unavailable',code:'CONTROL_NOT_ACTIONABLE',url:beforeUrl};
  const sensitive=/(?:password|one.time.code|otp|cvc|cvv|credit|cc-|secret|token|api.key|credential)/i;
  if(sensitive.test([el.name,el.id,el.autocomplete,el.getAttribute('aria-label')].join('|'))||
     el.type==='password' || el.type==='hidden' || el.readOnly)
    return {status:'unavailable',code:'SENSITIVE_FIELD',url:beforeUrl};
  const value=task.value;
  if(typeof value!=='string'||value.length>160)
    return {status:'unavailable',code:'VALUE_REJECTED',url:beforeUrl};
  if(el instanceof HTMLSelectElement){
    const opt=Array.from(el.options).find(x=>x.value===value);
    if(!opt)return {status:'unavailable',code:'VALUE_REJECTED',url:beforeUrl};
    el.value=value;
  } else {
    const setter=Object.getOwnPropertyDescriptor(
      el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype,
      'value')?.set;
    if(!setter)return {status:'unavailable',code:'VALUE_REJECTED',url:beforeUrl};
    setter.call(el,value);
  }
  el.dispatchEvent(new Event('input',{bubbles:true}));
  el.dispatchEvent(new Event('change',{bubbles:true}));
  // Anco1 jqGrid filterToolbar(searchOnEnter:false) listens to keydown,
  // not input/change. Only emit a non-submitting event inside the local
  // grid's search header; ordinary form fields retain prior behavior.
  if(origin==='http://localhost' &&
     location.pathname.toLowerCase()==='/anco1/mainpage.aspx' &&
     desired.pathname.toLowerCase()==='/anco1/' &&
     el instanceof HTMLInputElement && el.type==='text' &&
     el.id.startsWith('gs_') && el.closest('tr.ui-search-toolbar') &&
     el.closest('.ui-jqgrid-hdiv')) {
    el.dispatchEvent(new Event('keydown',{bubbles:true,cancelable:true}));
  }
  return {status:el.value===value?'ok':'unavailable',
    code:el.value===value?'FIELD_FILLED':'VALUE_REJECTED',
    controlId:task.controlId,url:beforeUrl};
}

// Fixed read of reviewed jqGrid metadata, within the owner-authorized
// local test page only. No arbitrary code or selectors come from commands.
function readAnco1TransferGridLink(){
  if(location.origin!=='http://localhost'||location.pathname.toLowerCase()!=='/anco1/mainpage.aspx')
    return {ok:false,reason:'SCOPE'};
  const master=document.getElementById('gridMD_00_PVCNoiBo');
  const detail=document.getElementById('gridMD_01_CacDongVanChuyen');
  const mp=master?.p, dp=detail?.p;
  if(!mp||!dp)return {ok:false,reason:'GRID_PARAM'};
  if(typeof mp.selrow!=='string'||mp.selrow!==String(dp.postData?.id??''))
    return {ok:false,reason:'PARENT'};
  const rows=Array.from(detail.querySelectorAll('tr.jqgrow'));
  if(rows.length<1||rows.length>1000||Number(dp.page)!==1||Number(dp.lastpage)!==1)
    return {ok:false,reason:'PAGING'};
  return {ok:true,masterId:mp.selrow,rows:rows.map(r=>r.id)};
}

async function readControlJob(job) {
  if(typeof job.targetSite!=='string'||!job.targetSite.endsWith('/'))
    return {status:'unavailable',code:'ACTIVE_TAB_CHANGED',browser:chromeOrEdge};
  let tab;
  try{tab=await getTargetTab(job.targetSite);}
  catch{return {status:'unavailable',code:'BROWSER_TAB_UNAVAILABLE',browser:chromeOrEdge};}
  if(!tab)return {status:'unavailable',code:'TARGET_TAB_NOT_FOUND',browser:chromeOrEdge};
  if(!availableTab(tab)||!matchesTarget(tab.url,job.targetSite))
    return {status:'unavailable',code:'ACTIVE_TAB_CHANGED',browser:chromeOrEdge};
  if(isSiteDenied(tab.url,job.deniedSites))
    return {status:'unavailable',code:'SITE_BLOCKED',browser:chromeOrEdge};
  const before=new URL(tab.url);
  try{
    // Execute directly in the chosen tabId. Never activate tabs or steal
    // Chrome focus while the user is working in another tab or app.
    let gridLink=null;
    if(job.targetSite==='http://localhost/anco1/'&&['anco1.transfer.status','anco1.transfer.prepare','anco1.transfer.effect'].includes(job.kind)){
      const evidence=await chrome.scripting.executeScript({target:{tabId:tab.id},world:'MAIN',func:readAnco1TransferGridLink});
      gridLink=evidence?.[0]?.result??null;
    }
    const result=await chrome.scripting.executeScript({
      target:{tabId:tab.id},world:'ISOLATED',func:operateControls,
      args:[{kind:job.kind,targetSite:job.targetSite,
        controlId:job.controlId,pageToken:job.pageToken,value:job.value,menuLabel:job.menuLabel,
        gridToken:job.gridToken,columns:job.columns,rowMode:job.rowMode,rowStart:job.rowStart,rowCount:job.rowCount,
        transferGuard:job.transferGuard,documentNumber:job.documentNumber,gridLink}]
    });
    const data=result?.[0]?.result;
    if(!data || data.url!==before.origin+before.pathname)
      return {status:'unavailable',code:'ACTIVE_TAB_CHANGED',browser:chromeOrEdge};
    // A click may navigate immediately. The injected code checked origin and
    // target itself BEFORE invoking click; never replay ambiguous results.
    if(job.kind!=='click'){
      const after=await chrome.tabs.get(tab.id);
      if(!availableTab(after)||!matchesTarget(after.url,job.targetSite)||
         isSiteDenied(after.url,job.deniedSites))
        return {status:'unavailable',code:'ACTIVE_TAB_CHANGED',browser:chromeOrEdge};
    }
    return {browser:chromeOrEdge,...data};
  }catch{
    return {status:'unavailable',code:'BROWSER_EXTENSION_PERMISSION_REQUIRED',browser:chromeOrEdge};
  }
}

async function readSnapshot(job) {
  let tab;
  try {tab=await getTargetTab(job.targetSite||null);}
  catch {return {status:'unavailable',code:'BROWSER_TAB_UNAVAILABLE',browser:chromeOrEdge};}
  if(!tab)return {status:'unavailable',code:job.targetSite?'TARGET_TAB_NOT_FOUND':'NO_WORK_TAB',browser:chromeOrEdge};
  if(!availableTab(tab))return {status:'unavailable',code:'TAB_NOT_HTTP',browser:chromeOrEdge};
  if(isSiteDenied(tab.url,job.deniedSites))
    return {status:'unavailable',code:'SITE_BLOCKED',browser:chromeOrEdge};
  try {
    const before=new URL(tab.url);
    const execution=await chrome.scripting.executeScript({
      target:{tabId:tab.id},
      world:'ISOLATED',
      func:inspectPage
    });
    const after=await chrome.tabs.get(tab.id);
    if(!after || !availableTab(after) ||
       new URL(after.url).origin!==before.origin ||
       new URL(after.url).pathname!==before.pathname ||
       (job.targetSite && !matchesTarget(after.url,job.targetSite)))
      return {status:'unavailable',code:'ACTIVE_TAB_CHANGED',browser:chromeOrEdge};
    if(isSiteDenied(after.url,job.deniedSites))
      return {status:'unavailable',code:'SITE_BLOCKED',browser:chromeOrEdge};
    const result=execution?.[0]?.result;
    if(!result || result.url!==before.origin+before.pathname)
      return {status:'unavailable',code:'ACTIVE_TAB_CHANGED',browser:chromeOrEdge};
    return {status:'ok',browser:chromeOrEdge,...result};
  } catch {
    return {status:'unavailable',code:'BROWSER_EXTENSION_PERMISSION_REQUIRED',browser:chromeOrEdge};
  }
}

async function bindWindowJob(job) {
  const alias=String(job.bindProfile||'');
  if(!validProfileAlias(alias)||typeof job.targetSite!=='string'||!job.targetSite.endsWith('/'))
    return {status:'unavailable',code:'BIND_FAILED',browser:chromeOrEdge};
  try{
    const all=await chrome.tabs.query({});
    const found=all.filter(tab=>availableTab(tab)&&matchesTarget(tab.url,job.targetSite));
    const windows=[...new Set(found.map(tab=>tab.windowId).filter(Number.isInteger))];
    if(windows.length===0)return {status:'unavailable',code:'BIND_TARGET_NOT_FOUND',browser:chromeOrEdge};
    if(windows.length!==1)return {status:'unavailable',code:'BIND_TARGET_AMBIGUOUS',browser:chromeOrEdge};
    const windowId=windows[0];
    const candidates=found.filter(tab=>tab.windowId===windowId)
      .sort((a,b)=>(b.active?1:0)-(a.active?1:0)||(b.lastAccessed||0)-(a.lastAccessed||0));
    if(!candidates[0])return {status:'unavailable',code:'BIND_TARGET_NOT_FOUND',browser:chromeOrEdge};
    profileAlias=alias;
    boundWindowId=windowId;
    await chrome.storage.local.set({profileAlias,boundWindowId,pinnedTabId:candidates[0].id});
    return {status:'ok',code:'WINDOW_BOUND',browser:chromeOrEdge,profile:alias,windowBound:true};
  }catch{
    return {status:'unavailable',code:'BIND_FAILED',browser:chromeOrEdge};
  }
}

function submitAncoTradingAutofill() {
  const path=location.pathname.toLowerCase();
  const clean=()=>location.origin+location.pathname;
  if(path==='/ancotrading/default-security.aspx')
    return {status:'ok',code:'AUTHENTICATED',url:clean()};
  if(path!=='/ancotrading/login.aspx')
    return {status:'unavailable',code:'LOGIN_PAGE_CHANGED',url:clean()};
  const user=document.getElementById('txtUserName');
  const pass=document.getElementById('txtPassword');
  const button=document.getElementById('btnLogin');
  if(!(user instanceof HTMLInputElement) || !(pass instanceof HTMLInputElement) ||
     !(button instanceof HTMLInputElement || button instanceof HTMLButtonElement) ||
     pass.type!=='password' || user.form!==pass.form || pass.form!==button.form)
    return {status:'unavailable',code:'LOGIN_PAGE_CHANGED',url:clean()};
  // Privacy boundary: only test presence locally. Never return values, lengths,
  // autocomplete metadata, password-manager state, or credentials.
  if(user.value.length===0 || pass.value.length===0)
    return {status:'unavailable',code:'LOGIN_AUTOFILL_MISSING',url:clean()};
  button.click();
  return {status:'ok',code:'LOGIN_SUBMITTED',url:clean()};
}

async function ancotradingAutofillLoginJob(job) {
  if(job.targetSite!=='http://localhost/ancotrading/')
    return {status:'unavailable',code:'LOGIN_PAGE_CHANGED',browser:chromeOrEdge};
  let tab;
  try{tab=await getTargetTab(job.targetSite);}
  catch{return {status:'unavailable',code:'LOGIN_PAGE_CHANGED',browser:chromeOrEdge};}
  if(!tab)return {status:'unavailable',code:'LOGIN_PAGE_CHANGED',browser:chromeOrEdge};
  try{
    const first=await chrome.scripting.executeScript({
      target:{tabId:tab.id},world:'ISOLATED',func:submitAncoTradingAutofill
    });
    const result=first?.[0]?.result;
    if(!result)return {status:'unavailable',code:'LOGIN_FAILED',browser:chromeOrEdge};
    if(result.code==='AUTHENTICATED')
      return {status:'ok',code:'AUTHENTICATED',browser:chromeOrEdge};
    if(result.code==='LOGIN_AUTOFILL_MISSING'||result.code==='LOGIN_PAGE_CHANGED')
      return {status:'unavailable',code:result.code,browser:chromeOrEdge};
    if(result.code!=='LOGIN_SUBMITTED')
      return {status:'unavailable',code:'LOGIN_FAILED',browser:chromeOrEdge};
    const deadline=Date.now()+10000;
    while(Date.now()<deadline){
      try{
        const current=await chrome.tabs.get(tab.id);
        if(!availableTab(current)||!matchesTarget(current.url,job.targetSite))
          return {status:'unavailable',code:'LOGIN_PAGE_CHANGED',browser:chromeOrEdge};
        const path=new URL(current.url).pathname.toLowerCase();
        if(path==='/ancotrading/default-security.aspx'){
          await refreshBinding();
          return {status:'ok',code:'AUTHENTICATED',browser:chromeOrEdge};
        }
      }catch{return {status:'unavailable',code:'LOGIN_FAILED',browser:chromeOrEdge};}
      await new Promise(resolve=>setTimeout(resolve,200));
    }
    return {status:'unavailable',code:'LOGIN_FAILED',browser:chromeOrEdge};
  }catch{
    return {status:'unavailable',code:'LOGIN_FAILED',browser:chromeOrEdge};
  }
}

async function openTargetJob(job) {
  const allowed=new Set(['http://localhost/anco1/','http://localhost/ancotrading/']);
  if(!allowed.has(job.targetSite))
    return {status:'unavailable',code:'OPEN_TARGET_BLOCKED',browser:chromeOrEdge};
  if(!Number.isInteger(boundWindowId))
    return {status:'unavailable',code:'WINDOW_NOT_BOUND',browser:chromeOrEdge};
  try{
    const tag=knownTargetTag(job.targetSite);
    const {strictPinnedSites}=await chrome.storage.local.get('strictPinnedSites');
    let tab;
    if(tag && strictPinnedSites?.[tag]===true){
      tab=await getTargetTab(job.targetSite);
      if(!tab)return {status:'unavailable',code:'TARGET_TAB_NOT_FOUND',browser:chromeOrEdge};
    }else{
      const tabs=await chrome.tabs.query({windowId:boundWindowId});
      tab=tabs.filter(t=>availableTab(t)&&matchesTarget(t.url,job.targetSite))
        .sort((a,b)=>(b.active?1:0)-(a.active?1:0)||(b.lastAccessed||0))[0];
      if(!tab)tab=await chrome.tabs.create({windowId:boundWindowId,url:job.targetSite,active:false});
    }
    const deadline=Date.now()+10000;
    while(Date.now()<deadline){
      try{
        const current=await chrome.tabs.get(tab.id);
        if(availableTab(current)&&matchesTarget(current.url,job.targetSite)){
          await refreshBinding();
          const u=new URL(current.url);
          return {status:'ok',code:'TARGET_OPENED',browser:chromeOrEdge,path:u.pathname};
        }
      }catch{}
      await new Promise(resolve=>setTimeout(resolve,200));
    }
    return {status:'unavailable',code:'OPEN_TARGET_FAILED',browser:chromeOrEdge};
  }catch{
    return {status:'unavailable',code:'OPEN_TARGET_FAILED',browser:chromeOrEdge};
  }
}

async function poll() {
  if(processing)return;
  processing=true;
  try {
    if(!token) await connect();
    const {job,extensionVersion}=await api('/v1/poll');
    lastSuccessfulPoll=Date.now();
    // Unpacked extension files can change when the Windows Agent self-updates.
    // Once this small bootstrap is installed, reload only this extension when
    // the trusted local Agent advertises a new manifest version. No page reload,
    // no other extension, and no browser restart.
    if (/^\d+\.\d+\.\d+$/.test(extensionVersion??'')
        && extensionVersion!==chrome.runtime.getManifest().version) {
      const state=await chrome.storage.local.get(['autoReloadTargetVersion']);
      if(state.autoReloadTargetVersion!==extensionVersion){
        await chrome.storage.local.set({autoReloadTargetVersion:extensionVersion});
        chrome.runtime.reload();
        return;
      }
      // The source folder was not updated before the first reload. Never loop:
      // keep polling so deployment/diagnostics can recover the extension.
    }
    if(job && /^[a-f0-9]{32}$/.test(job.id??'')) {
      const data=job.kind==='bind'
        ? await bindWindowJob(job)
        : job.kind==='open'
          ? await openTargetJob(job)
          : job.kind==='ancotrading.login.autofill'
            ? await ancotradingAutofillLoginJob(job)
            : job.kind && ['controls','menu.open','click','fill','unit.read','grid.schema','grid.read','anco1.transfer.status','anco1.transfer.confirm','anco1.transfer.prepare','anco1.transfer.effect'].includes(job.kind)
              ? await readControlJob(job) : await readSnapshot(job);
      await api('/v1/result',{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({id:job.id,data})
      });
    }
  } catch {
    token=null; // Agent may be stopped/updating. Retry silently.
  } finally {
    processing=false;
  }
}

function startPolling(){
  if(timer)clearInterval(timer);
  refreshBinding().then(()=>queueChildWindowSync()).then(()=>poll()).catch(()=>{});
  timer=setInterval(()=>{poll().catch(()=>{});},750);
}

chrome.alarms.create('bridge-poll',{periodInMinutes:0.5});
chrome.alarms.onAlarm.addListener(alarm=>{
  if(alarm.name==='bridge-poll')startPolling();
});
chrome.runtime.onStartup.addListener(startPolling);
chrome.runtime.onInstalled.addListener(startPolling);
chrome.tabs.onActivated.addListener(async ({tabId})=>{
  try{
    const tab=await chrome.tabs.get(tabId);
    if(availableTab(tab)&&!assistantTab(tab))
      await chrome.storage.session.set({lastWorkTabId:tabId});
    await refreshBinding();
  }catch{}
});
chrome.tabs.onCreated.addListener(()=>{
  // The popup may start as about:blank; its final URL is handled onUpdated.
  queueChildWindowSync().catch(()=>{});
});
chrome.tabs.onUpdated.addListener((_tabId,changeInfo)=>{
  if(changeInfo.url){
    refreshBinding().catch(()=>{});
    queueChildWindowSync().catch(()=>{});
  }
});
chrome.tabs.onRemoved.addListener(removedId=>{
  (async()=>{
    const {pinnedSiteTabs,pinnedTabs}=await chrome.storage.session.get(['pinnedSiteTabs','pinnedTabs']);
    const pinned={...(pinnedSiteTabs||{})};
    const generic=(pinnedTabs||[]).filter(id=>Number.isInteger(id)&&id!==removedId);
    let changed=generic.length!==(pinnedTabs||[]).length;
    for(const tag of ['anco1','ancotrading','anhiepluc']){
      if(pinned[tag]===removedId){delete pinned[tag];changed=true;}
    }
    if(changed)await chrome.storage.session.set({pinnedSiteTabs:pinned,pinnedTabs:generic});
    await refreshBinding();
    await queueChildWindowSync();
  })().catch(()=>{});
});
chrome.runtime.onMessage.addListener((message,_sender,sendResponse)=>{
  if(message?.kind==='bridge.status'){
    Promise.all([
      chrome.storage.local.get(['pinnedTabId','profileAlias','boundWindowId','strictPinnedSites','pinnedSitePrefixes']),
      chrome.storage.session.get(['pinnedSiteTabs','pinnedTabs']),
      chrome.tabs.query({active:true,currentWindow:true}),
      queueChildWindowSync()
    ]).then(([state,session,tabs,childWindows])=>{
      const current=tabs[0];
      sendResponse({browser:chromeOrEdge,connected:lastSuccessfulPoll>0 && Date.now()-lastSuccessfulPoll<10000,pinnedTabId:state.pinnedTabId??null,
        profileAlias:state.profileAlias??'',boundWindowId:Number.isInteger(state.boundWindowId)?state.boundWindowId:null,
        activeSite:availableTab(current)?siteHint(current.url):null,
        activeTabId:availableTab(current)?current.id:null,
        pinnedSites:session.pinnedSiteTabs||{},
        pinnedTabs:Array.isArray(session.pinnedTabs)?session.pinnedTabs.filter(Number.isInteger):[],
        pinnedSitePrefixes:state.pinnedSitePrefixes||{},
        requiredSites:state.strictPinnedSites||{},
        childWindows});
    }).catch(()=>sendResponse({browser:chromeOrEdge,connected:!!token,code:'STATUS_FAILED'}));
    return true;
  }
  if(message?.kind==='bridge.pinSite'){
    chrome.tabs.query({active:true,currentWindow:true}).then(async tabs=>{
      const tab=tabs[0];
      const hint=availableTab(tab)?siteHint(tab.url):null;
      if(!hint||!Number.isInteger(tab.windowId))
        return sendResponse({ok:false,code:'SITE_NOT_SUPPORTED'});
      const [session,state]=await Promise.all([
        chrome.storage.session.get(['pinnedTabs','pinnedSiteTabs']),
        chrome.storage.local.get(['pinnedSitePrefixes','profileAlias','strictPinnedSites'])
      ]);
      const generic=[...new Set([...(session.pinnedTabs||[]).filter(Number.isInteger),tab.id])];
      const legacy={...(session.pinnedSiteTabs||{})};
      const tag=pinnableSiteTag(tab.url);
      if(tag)legacy[tag]=tab.id;
      await chrome.storage.session.set({pinnedTabs:generic,pinnedSiteTabs:legacy});
      profileAlias=validProfileAlias(state.profileAlias)?state.profileAlias:'main';
      boundWindowId=tab.windowId;
      await chrome.storage.local.set({
        pinnedSitePrefixes:{...(state.pinnedSitePrefixes||{}),[hint]:true},
        strictPinnedSites:state.strictPinnedSites||{},
        profileAlias,boundWindowId
      });
      await refreshBinding();
      await queueChildWindowSync();
      sendResponse({ok:true,site:hint,tabId:tab.id});
    }).catch(()=>sendResponse({ok:false,code:'PIN_FAILED'}));
    return true;
  }
  if(message?.kind==='bridge.unpinSite'){
    chrome.tabs.query({active:true,currentWindow:true}).then(async tabs=>{
      const tab=tabs[0];
      if(!availableTab(tab))return sendResponse({ok:false,code:'SITE_NOT_SUPPORTED'});
      const hint=siteHint(tab.url);
      const [session,state]=await Promise.all([
        chrome.storage.session.get(['pinnedTabs','pinnedSiteTabs']),
        chrome.storage.local.get(['pinnedSitePrefixes'])
      ]);
      const generic=(session.pinnedTabs||[]).filter(id=>Number.isInteger(id)&&id!==tab.id);
      const legacy={...(session.pinnedSiteTabs||{})};
      for(const [tag,id] of Object.entries(legacy))if(id===tab.id)delete legacy[tag];
      const prefixes={...(state.pinnedSitePrefixes||{})};
      if(hint)delete prefixes[hint];
      await Promise.all([
        chrome.storage.session.set({pinnedTabs:generic,pinnedSiteTabs:legacy}),
        chrome.storage.local.set({pinnedSitePrefixes:prefixes})
      ]);
      await refreshBinding();
      await queueChildWindowSync();
      sendResponse({ok:true,site:hint});
    }).catch(()=>sendResponse({ok:false,code:'UNPIN_FAILED'}));
    return true;
  }
  if(message?.kind==='bridge.bindWindow'){
    const alias=String(message.profileAlias||'').trim();
    if(!validProfileAlias(alias)){sendResponse({ok:false,code:'BAD_PROFILE_ALIAS'});return false;}
    chrome.tabs.query({active:true,currentWindow:true}).then(async tabs=>{
      const tab=tabs[0];
      if(!availableTab(tab)||!Number.isInteger(tab.windowId))return sendResponse({ok:false,code:'TAB_NOT_HTTP'});
      profileAlias=alias;boundWindowId=tab.windowId;
      await chrome.storage.local.set({profileAlias,boundWindowId,pinnedTabId:tab.id});
      token=null;
      sendResponse({ok:true,profileAlias,boundWindowId,url:new URL(tab.url).origin+new URL(tab.url).pathname});
    }).catch(()=>sendResponse({ok:false,code:'BIND_FAILED'}));
    return true;
  }
  if(message?.kind==='bridge.unbindWindow'){
    boundWindowId=null;
    chrome.storage.local.remove(['boundWindowId','pinnedTabId']).then(()=>sendResponse({ok:true,profileAlias}));
    return true;
  }
  if(message?.kind==='bridge.pin'){
    chrome.tabs.query({active:true,currentWindow:true}).then(async tabs=>{
      if(!availableTab(tabs[0]))return sendResponse({ok:false});
      await chrome.storage.local.set({pinnedTabId:tabs[0].id,boundWindowId:tabs[0].windowId});
      boundWindowId=tabs[0].windowId;
      sendResponse({ok:true});
    }).catch(()=>sendResponse({ok:false}));
    return true;
  }
  if(message?.kind==='bridge.unpin'){
    chrome.storage.local.remove('pinnedTabId').then(()=>sendResponse({ok:true}));
    return true;
  }
});
startPolling();
