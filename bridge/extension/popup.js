const status=document.getElementById('status');
const tabAction=document.getElementById('tabAction');
let currentAction=null;
function request(kind,extra={}){return chrome.runtime.sendMessage({kind,...extra});}
async function render(){
  try{
    const info=await request('bridge.status');
    document.getElementById('heading').textContent='ANCO Local Agent · v'+chrome.runtime.getManifest().version;
    status.textContent=info.connected?'Agent: đã kết nối':'Agent: đang kết nối lại…';
    const tags={anco1:'Anco1',ancotrading:'AncoTrading',anhiepluc:'AnhHiepLuc'};
    const current=info.activeSite;
    const currentId=info.activeTabId;
    const pinnedId=current?info.pinnedSites?.[current]:null;
    const onPinnedTab=Number.isInteger(pinnedId)&&pinnedId===currentId;
    document.getElementById('currentTab').textContent=current
      ?'Tab hiện tại: '+tags[current]
      :'Mở tab chính Anco1, AncoTrading hoặc AnhHiepLuc để giao cho Agent.';
    currentAction=current?(onPinnedTab?'bridge.unpinSite':'bridge.pinSite'):null;
    tabAction.disabled=!currentAction;
    tabAction.textContent=!current?'Chọn tab Anco1, AncoTrading hoặc AnhHiepLuc'
      :onPinnedTab?'Ngừng giao tab '+tags[current]
      :Number.isInteger(pinnedId)?'Chuyển Agent sang tab '+tags[current]+' này'
      :'Giao tab '+tags[current]+' này cho Agent';
    document.getElementById('pinnedSites').textContent=Object.entries(tags)
      .map(([tag,label])=>label+': '+(Number.isInteger(info.pinnedSites?.[tag])
        ?'đã giao':'chưa giao')).join('  |  ');
    const pdf=(Array.isArray(info.childWindows)?info.childWindows:[])
      .filter(c=>c.site==='anco1'&&c.kind==='pdf'&&Number.isInteger(c.tabId));
    document.getElementById('childWindows').textContent=pdf.length
      ?'Anco1: đang theo dõi '+pdf.length+' cửa sổ PDF con.'
      :'Anco1: không có cửa sổ PDF con đang mở.';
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
