const status=document.getElementById('status');
function request(kind){return chrome.runtime.sendMessage({kind});}
async function render(){
  try{
    const info=await request('bridge.status');
    status.textContent=(info.connected?'Agent: đã kết nối':'Agent: chưa kết nối')+
      (Number.isInteger(info.pinnedTabId)?' · đã ghim tab':' · tự chọn tab');
  }catch{status.textContent='Chưa kết nối tới Agent';}
}
document.getElementById('pin').addEventListener('click',async()=>{
  const result=await request('bridge.pin');
  status.textContent=result?.ok?'Đã ghim tab này.':'Không thể ghim tab này.';
  await render();
});
document.getElementById('unpin').addEventListener('click',async()=>{
  await request('bridge.unpin');
  await render();
});
render();
