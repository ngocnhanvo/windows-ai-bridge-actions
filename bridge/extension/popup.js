const status=document.getElementById('status');
const profile=document.getElementById('profile');
function request(kind,extra={}){return chrome.runtime.sendMessage({kind,...extra});}
function validAlias(value){return /^[A-Za-z0-9._-]{1,40}$/.test(value);}
async function render(){
  try{
    const info=await request('bridge.status');
    if(info.profileAlias)profile.value=info.profileAlias;
    const parts=[info.connected?'Agent: đã kết nối':'Agent: chưa kết nối'];
    parts.push('Profile: '+(info.profileAlias||'chưa đặt'));
    parts.push('Window: '+(Number.isInteger(info.boundWindowId)?info.boundWindowId:'chưa gán'));
    status.textContent=parts.join('\n');
    const tags={anco1:'Anco1',ancotrading:'AncoTrading'};
    const current=info.activeSite;
    document.getElementById('currentTab').textContent=current
      ?'Tab hiện tại: '+tags[current]+' — có thể ghim cho Agent'
      :'Tab hiện tại không phải Anco1/AncoTrading trên localhost.';
    document.getElementById('pinSite').disabled=!current;
    document.getElementById('unpinSite').disabled=!current;
    document.getElementById('pinnedSites').textContent=Object.entries(tags)
      .map(([tag,label])=>label+': '+(Number.isInteger(info.pinnedSites?.[tag])
        ?'đã ghim tab #'+info.pinnedSites[tag]
        :info.requiredSites?.[tag]?'cần ghim lại (Agent tạm dừng)':'chưa ghim'))
      .join(' | ');
    const pdf=(Array.isArray(info.childWindows)?info.childWindows:[])
      .filter(c=>c.site==='anco1'&&c.kind==='pdf'&&Number.isInteger(c.tabId));
    document.getElementById('childWindows').textContent=pdf.length
      ?'Anco1: đang theo dõi '+pdf.length+' cửa sổ PDF con (tab '+pdf.map(c=>'#'+c.tabId).join(', ')+').'
      :'Anco1: không có cửa sổ PDF con đang mở.';
  }catch{status.textContent='Chưa kết nối tới Local Agent';}
}
document.getElementById('bind').addEventListener('click',async()=>{
  const alias=profile.value.trim();
  if(!validAlias(alias)){status.textContent='Alias chỉ gồm chữ, số, dấu . _ - (1–40 ký tự).';return;}
  const result=await request('bridge.bindWindow',{profileAlias:alias});
  status.textContent=result?.ok
    ?'Đã gán profile '+result.profileAlias+' vào window '+result.boundWindowId+'.'
    :'Không thể gán cửa sổ hiện tại: '+(result?.code||'UNKNOWN');
  await render();
});
document.getElementById('unbind').addEventListener('click',async()=>{
  await request('bridge.unbindWindow');
  await render();
});
render();

document.getElementById('pinSite').addEventListener('click',async()=>{
  const result=await request('bridge.pinSite');
  if(!result?.ok)status.textContent='Không thể ghim tab: '+(result?.code||'UNKNOWN');
  await render();
});
document.getElementById('unpinSite').addEventListener('click',async()=>{
  const result=await request('bridge.unpinSite');
  if(!result?.ok)status.textContent='Không thể bỏ ghim: '+(result?.code||'UNKNOWN');
  await render();
});
