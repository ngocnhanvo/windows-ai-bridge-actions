const status=document.getElementById('status');
const tabAction=document.getElementById('tabAction');
let currentAction=null;
function request(kind,extra={}){return chrome.runtime.sendMessage({kind,...extra});}
function shortSite(site){
  if(typeof site!=='string'||!site)return 'tab hiện tại';
  try{
    const u=new URL(site);
    return u.host+u.pathname;
  }catch{return site;}
}
async function render(){
  try{
    const info=await request('bridge.status');
    document.getElementById('heading').textContent='Windows AI Bridge · v'+chrome.runtime.getManifest().version;
    status.textContent=info.connected?'Agent: đã kết nối':'Agent: đang kết nối lại…';
    const current=info.activeSite;
    const currentId=info.activeTabId;
    const pinnedIds=new Set((info.pinnedTabs||[]).filter(Number.isInteger));
    const onPinnedTab=Number.isInteger(currentId)&&pinnedIds.has(currentId);
    document.getElementById('currentTab').textContent=current
      ?'Tab hiện tại: '+shortSite(current)
      :'Mở tab HTTP/HTTPS của dự án cần giao cho Agent.';
    currentAction=current?(onPinnedTab?'bridge.unpinSite':'bridge.pinSite'):null;
    tabAction.disabled=!currentAction;
    tabAction.textContent=!current?'Chọn một tab dự án'
      :onPinnedTab?'Ngừng giao tab này cho Agent'
      :'Giao tab này cho Agent';
    const prefixes=Object.keys(info.pinnedSitePrefixes||{});
    document.getElementById('pinnedSites').textContent=prefixes.length
      ?'Đã ghim: '+prefixes.map(shortSite).join('  |  ')
      :'Chưa ghim tab dự án nào.';
    const pdf=(Array.isArray(info.childWindows)?info.childWindows:[])
      .filter(c=>c.site==='anco1'&&c.kind==='pdf'&&Number.isInteger(c.tabId));
    document.getElementById('childWindows').textContent=pdf.length
      ?'Anco1: đang theo dõi '+pdf.length+' cửa sổ PDF con.'
      :'';
  }catch{
    currentAction=null;
    tabAction.disabled=true;
    status.textContent='Không thể đọc trạng thái Extension';
    tabAction.textContent='Thử mở lại tiện ích';
  }
}
tabAction.addEventListener('click',async()=>{
  const action=currentAction;
  if(!action)return;
  tabAction.disabled=true;
  try{
    const result=await request(action);
    if(!result?.ok){
      status.textContent='Không thực hiện được: '+(result?.code||'UNKNOWN');
      return;
    }
    await render();
  }catch{
    status.textContent='Không thể thực hiện thao tác với Extension';
  }finally{
    if(currentAction)tabAction.disabled=false;
  }
});
render();
