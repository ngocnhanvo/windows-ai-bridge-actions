import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { webcrypto } from 'node:crypto';
import { TextEncoder } from 'node:util';

const site='http://localhost/ancotrading/';
const path='/ancotrading/Default-Security.aspx';

async function fixture({ribbon=false,printControls=false,anco1=false}={}){
  const path=anco1?'/anco1/MainPage.aspx':'/ancotrading/Default-Security.aspx';
  const source=await readFile(new URL('../extension/background.js',import.meta.url),'utf8');
  const start=source.indexOf('async function operateControls(task) {');
  const end=source.indexOf('\nasync function readControlJob(job)',start);
  assert.ok(start>=0 && end>start,'operateControls must be a standalone injected function');
  class FakeElement {
    constructor(tag,attributes={},text=''){
      this.localName=tag;this.attributes=attributes;this.innerText=text;
      this.textContent=text;this.name=attributes.name||'';
      this.id=attributes.id||'';
      this.autocomplete=attributes.autocomplete||'';
      this.isConnected=true;this.readOnly=false;this.disabled=false;
      this.clicked=0;this.events=[];
    }
    getAttribute(name){return this.attributes[name]??null;}
    hasAttribute(name){return Object.hasOwn(this.attributes,name);}
    getBoundingClientRect(){return {width:120,height:25};}
    matches(){return false;}
    closest(){return null;}
    click(){this.clicked++;}
    dispatchEvent(event){this.events.push(event.type);return true;}
  }
  class HTMLAnchorElement extends FakeElement {
    constructor(href,text){super('a',{href},text);}
  }
  class HTMLButtonElement extends FakeElement {
    constructor(text){super('button',{},text);this.type='button';}
  }
  class HTMLInputElement extends FakeElement {
    constructor(name,type='text'){
      super('input',{name,type,placeholder:name},'');
      this.type=type;this._value='';
    }
    get value(){return this._value;}
    set value(value){this._value=String(value);}
  }
  class HTMLTextAreaElement extends FakeElement {}
  class HTMLSelectElement extends FakeElement {}
  class Event {constructor(type){this.type=type;}}
  const link=new HTMLAnchorElement('/ancotrading/Products.aspx','Sản phẩm');
  const field=new HTMLInputElement('search');
  const save=new HTMLButtonElement('Lưu');
  const nodes=[link,field,save];
  let module=null;
  if(ribbon){
    let secondLevelVisible=false;
    const priorClick=link.click.bind(link);
    link.click=()=>{priorClick();secondLevelVisible=true;};
    module=new FakeElement('div',{onclick:"add_tab('SITE', 'inc-site.aspx')"},'SITE');
    module.matches=selector=>selector==='#ribbon .tab-content .items[onclick]';
    module.querySelector=selector=>selector==='.name span'?{innerText:'SITE'}:null;
    module.getBoundingClientRect=()=>({width:secondLevelVisible?120:0,height:secondLevelVisible?25:0});
    module.opened=false;
    module.click=()=>{module.clicked++;module.opened=true;};
    nodes.push(module);
  }
  let group=null,leaf=null;
  if(anco1){
    let expanded=false;
    group=new FakeElement('div',{id:'div_MN_01',onclick:"loadMenucon('MN_01','Danh mục')"},'Danh mục');
    group.matches=s=>s==='.menu_td_menuchinh div[id^="div_"][onclick]';
    group.querySelector=s=>s===':scope > span'?{innerText:'Danh mục'}:null;
    group.click=()=>{group.clicked++;expanded=!expanded;};
    leaf=new FakeElement('td',{id:'td_MN_02',onclick:"loadContent('MN_02','Menu/Content/Content.aspx','Hàng hóa','Danh mục')"},'Hàng hóa');
    leaf.matches=s=>s==='.menu_td_menuchinh td[id^="td_"][onclick]';
    leaf.querySelector=s=>s==='span.nhan_pre'?{innerText:'Hàng hóa'}:null;
    leaf.getBoundingClientRect=()=>({width:expanded?120:0,height:expanded?25:0});
    nodes.push(group,leaf);
  }
  let printToolbar=null, printChoice=null, printClose=null;
  if(printControls){
    printToolbar=new FakeElement('td',{title:'Trích Xuất Dữ Liệu'});
    printToolbar.matches=selector=>selector==='td.ui-pg-button[title="Trích Xuất Dữ Liệu"]';
    printToolbar.closest=selector=>{
      if(selector==='[id$="-pager"]')return {id:'pg_grid_ds_ctxkNV-pager'};
      if(selector==='#grid_ds_ctxkNV-pager, #grid_ds_po-pager, #grid_ds_hoadon-pager')
        return {id:'grid_ds_ctxkNV-pager'};
      return null;
    };
    printChoice=new HTMLInputElement('rdoPrintType','radio');
    printChoice.id='printHQ';
    printChoice.attributes['aria-label']='In Tờ Khai Hải Quan';
    printChoice.closest=selector=>selector===
      '#dialog-print-pkli-ctxk, #dialog-print-po, #dialog-print-hoadon'
      ?{id:'dialog-print-pkli-ctxk'}:null;
    const dialogShell={querySelector:selector=>
      selector==='#dialog-print-pkli-ctxk, #dialog-print-po, #dialog-print-hoadon'
        ?{id:'dialog-print-pkli-ctxk'}:null};
    printClose=new HTMLButtonElement('Thoát');
    printClose.closest=selector=>selector==='.ui-dialog'?dialogShell:null;
    nodes.push(printToolbar,printChoice,printClose);
  }
  const document={
    baseURI:'http://localhost'+path,
    querySelectorAll:()=>nodes,
    querySelector:()=>null
  };
  const scope={HTMLAnchorElement,HTMLButtonElement,HTMLInputElement,
    HTMLTextAreaElement,HTMLSelectElement,Event,document,
    location:{origin:'http://localhost',pathname:path},
    getComputedStyle:el=>({display:'block',visibility:'visible',opacity:el.opacity||'1'}),
    CSS:{escape:x=>x},URL,crypto:webcrypto,TextEncoder};
  const operate=runInNewContext(source.slice(start,end)+'\noperateControls',scope);
  return {operate,link,field,save,nodes,module,printToolbar,printChoice,printClose,group,leaf,FakeElement,HTMLInputElement,HTMLButtonElement,document};
}

test('extension enumerates controls, then clicks exact matching safe link',async()=>{
  const f=await fixture();
  const listing=await f.operate({kind:'controls',targetSite:site});
  assert.equal(listing.status,'ok');
  assert.match(listing.pageToken,/^[0-9a-f]{24}$/);
  assert.deepEqual(Array.from(listing.controls,x=>x.id),['c0','c1','c2']);
  const click=await f.operate({kind:'click',targetSite:site,
    controlId:'c0',pageToken:listing.pageToken});
  assert.equal(click.code,'CONTROL_CLICKED');
  assert.equal(f.link.clicked,1);
  assert.equal(f.save.clicked,0);
});

test('extension fills ordinary field without submitting and rejects stale pages',async()=>{
  const f=await fixture();
  const listing=await f.operate({kind:'controls',targetSite:site});
  const result=await f.operate({kind:'fill',targetSite:site,
    controlId:'c1',pageToken:listing.pageToken,value:'sample'});
  assert.equal(result.code,'FIELD_FILLED');
  assert.equal(f.field.value,'sample');
  assert.deepEqual(f.field.events,['input','change']);
  assert.equal(f.save.clicked,0);
  const stale=await f.operate({kind:'click',targetSite:site,
    controlId:'c0',pageToken:'0'.repeat(24)});
  assert.equal(stale.code,'PAGE_CHANGED');
  assert.equal(f.link.clicked,0);
  f.link.innerText='Other page';
  const changed=await f.operate({kind:'click',targetSite:site,
    controlId:'c0',pageToken:listing.pageToken});
  assert.equal(changed.code,'PAGE_CHANGED');
});

test('extension refuses submit, dangerous labels, sensitive fields and wrong origin',async()=>{
  const f=await fixture();
  const listing=await f.operate({kind:'controls',targetSite:site});
  const blocked=await f.operate({kind:'click',targetSite:site,
    controlId:'c2',pageToken:listing.pageToken});
  assert.equal(blocked.code,'ACTION_BLOCKED');
  assert.equal(f.save.clicked,0);
  f.field.name='password_token';
  const second=await f.operate({kind:'controls',targetSite:site});
  const sensitive=await f.operate({kind:'fill',targetSite:site,
    controlId:'c1',pageToken:second.pageToken,value:'secret'});
  assert.equal(sensitive.code,'SENSITIVE_FIELD');
  assert.equal(f.field.value,'');
  const wrong=await f.operate({kind:'controls',targetSite:'https://evil.example/'});
  assert.equal(wrong.code,'ACTIVE_TAB_CHANGED');
});


test('AncoTrading uses CLICK A -> visible div.items B -> CLICK B to open content',async()=>{
  const f=await fixture({ribbon:true});
  const initial=await f.operate({kind:'controls',targetSite:site});
  assert.equal(initial.status,'ok');
  assert.equal(initial.controls.length,3,'Menu B must be hidden before click A');
  const clickA=await f.operate({kind:'click',targetSite:site,
    controlId:'c0',pageToken:initial.pageToken});
  assert.equal(clickA.code,'CONTROL_CLICKED');
  const second=await f.operate({kind:'controls',targetSite:site});
  assert.notEqual(second.pageToken,initial.pageToken);
  assert.equal(second.controls.length,4);
  assert.equal(second.controls[3].kind,'module');
  assert.equal(second.controls[3].label,'SITE');
  const clickB=await f.operate({kind:'click',targetSite:site,
    controlId:'c3',pageToken:second.pageToken});
  assert.equal(clickB.code,'CONTROL_CLICKED');
  assert.equal(f.module.clicked,1);
  assert.equal(f.module.opened,true,'Click B must invoke the module content opening handler');
});

test('AncoTrading menu B never grants arbitrary inline onclick scripts',async()=>{
  const f=await fixture({ribbon:true});
  const initial=await f.operate({kind:'controls',targetSite:site});
  await f.operate({kind:'click',targetSite:site,
    controlId:'c0',pageToken:initial.pageToken});
  const before=await f.operate({kind:'controls',targetSite:site});
  assert.equal(before.controls[3].kind,'module');
  f.module.attributes.onclick="add_tab('SITE', 'inc-site.aspx');alert('bad')";
  const after=await f.operate({kind:'controls',targetSite:site});
  assert.equal(after.controls.length,3,'Arbitrary appended JavaScript is not a recognized module');
  assert.equal(f.module.opened,false);
});

test('AncoTrading scoped jqGrid print toolbar and print choice are click-safe',async()=>{
  const f=await fixture({printControls:true});
  const listed=await f.operate({kind:'controls',targetSite:site});
  const toolbar=listed.controls.find(x=>x.kind==='printmenu');
  const choice=listed.controls.find(x=>x.kind==='printchoice');
  assert.ok(toolbar,'must expose explicitly allowlisted jqGrid print toolbar');
  assert.ok(choice,'must expose print dialog radio but no other radio');
  const close=listed.controls.find(x=>x.kind==='button'&&x.label==='Thoát');
  assert.ok(close,'must prioritize reviewed print dialog close button');
  assert.match(toolbar.label,/Trích Xuất Dữ Liệu/);
  const opened=await f.operate({kind:'click',targetSite:site,
    controlId:toolbar.id,pageToken:listed.pageToken});
  assert.equal(opened.code,'CONTROL_CLICKED');
  assert.equal(f.printToolbar.clicked,1);
  const picked=await f.operate({kind:'click',targetSite:site,
    controlId:choice.id,pageToken:listed.pageToken});
  assert.equal(picked.code,'CONTROL_CLICKED');
  assert.equal(f.printChoice.clicked,1);
  assert.equal(f.save.clicked,0,'not a general submit mechanism');
  const closed=await f.operate({kind:'click',targetSite:site,controlId:close.id,pageToken:listed.pageToken});
  assert.equal(closed.code,'CONTROL_CLICKED');
  assert.equal(f.printClose.clicked,1);
  f.printToolbar.closest=()=>({id:'grid_ds_other-pager'});
  const changed=await f.operate({kind:'controls',targetSite:site});
  assert.equal(changed.controls.some(x=>x.kind==='printmenu'),false,
    'must not expose unreviewed jqGrid print toolbar');
  assert.equal(f.printToolbar.clicked,1);
});

test('Anco1 sidebar requires click group then visible leaf, with a fresh page token',async()=>{
  const f=await fixture({anco1:true});
  const targetSite='http://localhost/anco1/';
  const a=await f.operate({kind:'controls',targetSite});
  const group=a.controls.find(x=>x.kind==='module'&&x.label==='Danh mục');
  assert.ok(group);
  assert.equal(a.controls.some(x=>x.label==='Hàng hóa'),false);
  assert.equal((await f.operate({kind:'click',targetSite,controlId:group.id,pageToken:a.pageToken})).code,'CONTROL_CLICKED');
  const b=await f.operate({kind:'controls',targetSite});
  const leaf=b.controls.find(x=>x.kind==='module'&&x.label==='Hàng hóa');
  assert.ok(leaf);
  assert.notEqual(a.pageToken,b.pageToken);
  assert.equal((await f.operate({kind:'click',targetSite,controlId:leaf.id,pageToken:a.pageToken})).code,'PAGE_CHANGED');
  assert.equal((await f.operate({kind:'click',targetSite,controlId:leaf.id,pageToken:b.pageToken})).code,'CONTROL_CLICKED');
  assert.equal(f.leaf.clicked,1);
  for(const bad of ["loadContent('MN_02','https://evil.example/','Hàng hóa','Danh mục')","loadContent('MN_02','Menu/Content/Content.aspx','Hàng hóa','Danh mục');alert(1)","loadContent('OTHER','Menu/Content/Content.aspx','Hàng hóa','Danh mục')"]){
    f.leaf.attributes.onclick=bad;
    const snapshot=await f.operate({kind:'controls',targetSite});
    assert.equal(snapshot.controls.some(x=>x.label==='Hàng hóa'),false);
  }
  const wrong=await f.operate({kind:'controls',targetSite:'http://localhost/'});
  assert.equal(wrong.controls.some(x=>x.kind==='module'&&x.label==='Danh mục'),false);
});

test('Anco1 jqGrid text filter emits keydown only in a search header',async()=>{
  const f=await fixture({anco1:true});
  const targetSite='http://localhost/anco1/';
  f.field.id='gs_ma_edi';
  f.field.closest=s=>s==='tr.ui-search-toolbar'||s==='.ui-jqgrid-hdiv'?{}:null;
  let listing=await f.operate({kind:'controls',targetSite});
  assert.equal((await f.operate({kind:'fill',targetSite,controlId:'c1',pageToken:listing.pageToken,value:'WAB_TEST'})).code,'FIELD_FILLED');
  assert.deepEqual(f.field.events,['input','change','keydown']);
  assert.equal(f.save.clicked,0);
  f.field.events=[];
  f.field.closest=()=>null;
  listing=await f.operate({kind:'controls',targetSite});
  assert.equal((await f.operate({kind:'fill',targetSite,controlId:'c1',pageToken:listing.pageToken,value:''})).code,'FIELD_FILLED');
  assert.deepEqual(f.field.events,['input','change']);
  const other=await fixture();
  other.field.id='gs_ma_edi';
  other.field.closest=s=>s==='tr.ui-search-toolbar'||s==='.ui-jqgrid-hdiv'?{}:null;
  const a=await other.operate({kind:'controls',targetSite:site});
  await other.operate({kind:'fill',targetSite:site,controlId:'c1',pageToken:a.pageToken,value:'WAB_TEST'});
  assert.deepEqual(other.field.events,['input','change']);
});

test('Anco1 internal module navigation accepts only exact same-site content ASPX handler',async()=>{
  const f=await fixture({anco1:true});
  const targetSite='http://localhost/anco1/';
  const nested=f.leaf;
  nested.id='span_MD_01_SAMPLE';
  nested.attributes.onclick="loadModule('MD_01_SAMPLE','View/Menu/Content/Module/MD_01_SAMPLE.aspx','1','Chi tiết')";
  nested.matches=s=>s==='.cl_td_module span[id^="span_"][onclick]';
  nested.getBoundingClientRect=()=>({width:120,height:25});
  nested.innerText='Chi tiết';
  let a=await f.operate({kind:'controls',targetSite});
  let item=a.controls.find(x=>x.kind==='module'&&x.label==='Chi tiết');
  assert.ok(item);
  assert.equal((await f.operate({kind:'click',targetSite,controlId:item.id,pageToken:a.pageToken})).code,'CONTROL_CLICKED');
  assert.equal(nested.clicked,1);
  for(const bad of [
    "loadModule('MD_01_SAMPLE','https://other.example/View/Menu/Content/Module/MD_01_SAMPLE.aspx','1','Chi tiết')",
    "loadModule('MD_01_SAMPLE','Controller/Delete.ashx','1','Chi tiết')",
    "loadModule('MD_01_SAMPLE','View/Menu/Content/Module/MD_01_SAMPLE.aspx','1','Chi tiết');alert(1)",
    "loadModule('MD_OTHER','View/Menu/Content/Module/MD_01_SAMPLE.aspx','1','Chi tiết')"]){
    nested.attributes.onclick=bad;
    a=await f.operate({kind:'controls',targetSite});
    assert.equal(a.controls.some(x=>x.label==='Chi tiết'),false);
  }
});

test('Anco1 transparent jqGrid checkbox is recognized only in its visible real grid cell',async()=>{
  const f=await fixture({anco1:true});
  const targetSite='http://localhost/anco1/';
  const table=new f.FakeElement('table',{id:'gridMD_01_SAMPLE'});
  const row=new f.FakeElement('tr',{id:'sample_row'});
  const cell=new f.FakeElement('td');
  const check=new f.HTMLInputElement('sample','checkbox');
  check.id='jqg_'+table.id+'_'+row.id;
  check.opacity='0';
  check.checked=false;
  check.click=()=>{check.clicked++;check.checked=!check.checked;};
  table.matches=s=>s==='table.ui-jqgrid-btable';
  table.querySelectorAll=s=>s==='tr.jqgrow'?[row]:s==='tr.jqgrow input.cbox[type="checkbox"]'?[check]:[];
  table.closest=()=>null;
  row.matches=s=>s==='tr.jqgrow';
  row.closest=s=>s==='table.ui-jqgrid-btable'?table:null;
  row.querySelector=s=>s==='input.cbox:checked'&&check.checked?check:null;
  row.classList={contains:()=>false};
  check.matches=s=>s==='input.cbox[type="checkbox"]';
  check.closest=s=>s==='tr.jqgrow'?row:s==='td'?cell:null;
  f.nodes.push(table,row,check,cell);
  let a=await f.operate({kind:'controls',targetSite});
  let item=a.controls.find(x=>x.kind==='gridcheck');
  assert.ok(item);
  assert.match(item.label,/unchecked/);
  assert.equal((await f.operate({kind:'click',targetSite,controlId:item.id,pageToken:a.pageToken})).code,'CONTROL_CLICKED');
  a=await f.operate({kind:'controls',targetSite});
  assert.match(a.controls.find(x=>x.kind==='gridcheck').label,/\[checked\]/);
  check.id='unrelated';
  a=await f.operate({kind:'controls',targetSite});
  assert.equal(a.controls.some(x=>x.kind==='gridcheck'),false);
  check.id='jqg_'+table.id+'_'+row.id;
  cell.opacity='0';
  a=await f.operate({kind:'controls',targetSite});
  assert.equal(a.controls.some(x=>x.kind==='gridcheck'),false);
  assert.equal(check.clicked,1);
});

test('Anco1 reserves nonduplicate row and checkbox controls across master and detail grids',async()=>{
  const f=await fixture({anco1:true});
  const targetSite='http://localhost/anco1/';
  function makeGrid(id,count,top){
    const table=new f.FakeElement('table',{id});
    table.getBoundingClientRect=()=>({width:120,height:25,top});
    const rows=[], checks=[];
    table.matches=s=>s==='table.ui-jqgrid-btable';
    table.querySelectorAll=s=>s==='tr.jqgrow'?rows:s==='tr.jqgrow input.cbox[type="checkbox"]'?checks:[];
    table.closest=()=>null;
    for(let i=0;i<count;i++){
      const row=new f.FakeElement('tr',{id:'test_'+i});
      const cell=new f.FakeElement('td');
      const check=new f.HTMLInputElement('test','checkbox');
      check.id='jqg_'+id+'_'+row.id;check.opacity='0';check.checked=false;
      row.matches=s=>s==='tr.jqgrow';
      row.closest=s=>s==='table.ui-jqgrid-btable'?table:null;
      row.querySelector=s=>s==='input.cbox:checked'&&check.checked?check:null;
      row.classList={contains:()=>false};
      check.matches=s=>s==='input.cbox[type="checkbox"]';
      check.closest=s=>s==='tr.jqgrow'?row:s==='td'?cell:null;
      rows.push(row);checks.push(check);f.nodes.push(row,check,cell);
    }
    f.nodes.push(table);
  }
  makeGrid('gridMD_00_MASTER',12,10);
  makeGrid('gridMD_01_DETAIL',4,100);
  const a=await f.operate({kind:'controls',targetSite});
  const checks=a.controls.filter(x=>x.kind==='gridcheck');
  assert.equal(checks.length,6);
  assert.equal(new Set(checks.map(x=>x.label)).size,6);
  assert.ok(checks.some(x=>x.label.includes('gridMD_00_MASTER checkbox row 2')));
  assert.ok(checks.some(x=>x.label.includes('gridMD_01_DETAIL checkbox row 2')));
  assert.ok(a.controls.some(x=>x.kind==='gridrow'&&x.label.includes('gridMD_01_DETAIL row 2')));
  assert.ok(a.controls.length<=50);
});

test('Anco1 reviewed pager exposes numeric page state, blocks stale and disabled controls, not arbitrary nav commands',async()=>{
  const f=await fixture({anco1:true});
  const targetSite='http://localhost/anco1/';
  const id='gridMD_00_DSDHJQGS';
  const box=new f.FakeElement('div',{id:'gbox_'+id});
  const table=new f.FakeElement('table',{id});
  table.matches=s=>s==='table.ui-jqgrid-btable';
  table.querySelectorAll=()=>[];
  table.closest=s=>s==='.ui-jqgrid'?box:null;
  const pager=new f.FakeElement('div',{id:'pager'+id});
  pager.matches=s=>s==='div.ui-jqgrid-pager';
  pager.closest=s=>s==='.ui-jqgrid'?box:null;
  const input=new f.HTMLInputElement('page');
  input.value='1';
  const end=new f.FakeElement('span',{id:'sp_1_'+pager.id},'3');
  const buttons={};
  for(const [dir,icon] of [['first','first'],['prev','prev'],['next','next'],['last','end']]){
    const b=new f.FakeElement('td',{id:dir+'_'+pager.id});
    b.matches=s=>s==='td.ui-pg-button';
    b.closest=s=>s==='div.ui-jqgrid-pager'?pager:null;
    b.classList={contains:s=>s==='ui-state-disabled'&&(['first','prev'].includes(dir)?input.value==='1':input.value==='3')};
    b.querySelector=s=>s==='span.ui-icon-seek-'+icon?{}:null;
    b.click=()=>{b.clicked++;input.value=String(dir==='next'?Number(input.value)+1:dir==='prev'?Number(input.value)-1:dir==='first'?1:3);};
    buttons[dir]=b;
  }
  box.querySelector=s=>s==='#'+table.id?table:s==='#'+pager.id?pager:null;
  pager.querySelector=s=>s==='input.ui-pg-input'?input:s==='#'+end.id?end:Object.values(buttons).find(b=>s==='#'+b.id)||null;
  f.nodes.push(table,pager,input,end,...Object.values(buttons));
  let a=await f.operate({kind:'controls',targetSite});
  assert.equal(a.controls.find(x=>x.kind==='gridpage').label,id+' page 1/3');
  assert.equal(a.controls.filter(x=>x.kind==='gridpager').length,2);
  assert.equal(a.controls.some(x=>x.label===id+' prev 1/3'),false);
  const next=a.controls.find(x=>x.label===id+' next 1/3');
  assert.ok(next);
  assert.equal((await f.operate({kind:'click',targetSite,controlId:next.id,pageToken:a.pageToken})).code,'CONTROL_CLICKED');
  let b=await f.operate({kind:'controls',targetSite});
  assert.equal(b.controls.find(x=>x.kind==='gridpage').label,id+' page 2/3');
  assert.equal(b.controls.filter(x=>x.kind==='gridpager').length,4);
  assert.notEqual(a.pageToken,b.pageToken);
  assert.equal((await f.operate({kind:'click',targetSite,controlId:next.id,pageToken:a.pageToken})).code,'PAGE_CHANGED');
  const prev=b.controls.find(x=>x.label===id+' prev 2/3');
  assert.equal((await f.operate({kind:'click',targetSite,controlId:prev.id,pageToken:b.pageToken})).code,'CONTROL_CLICKED');
  buttons.next.attributes.onclick='unreviewed()';
  a=await f.operate({kind:'controls',targetSite});
  assert.equal(a.controls.some(x=>x.label===id+' next 1/3'),false);
  delete buttons.next.attributes.onclick;
  end.textContent='private row text';
  a=await f.operate({kind:'controls',targetSite});
  assert.equal(a.controls.some(x=>['gridpage','gridpager'].includes(x.kind)),false);
  assert.equal(JSON.stringify(a).includes('private row text'),false);
  end.textContent='3';
  a=await f.operate({kind:'controls',targetSite:'http://localhost/'});
  assert.equal(a.controls.some(x=>['gridpage','gridpager'].includes(x.kind)),false);
  assert.equal(buttons.next.clicked,1);
  assert.equal(f.save.clicked,0);
});

test('explicit unit read returns only two reviewed visible cells; no click, other grid, hidden or suspicious content',async()=>{
  const f=await fixture({anco1:true});
  const targetSite='http://localhost/anco1/';
  const id='gridMD_00_DVTJQGS';
  const box=new f.FakeElement('div',{id:'gbox_'+id});
  const table=new f.FakeElement('table',{id});
  const row=new f.FakeElement('tr',{id:'test-unit'});
  const pager=new f.FakeElement('div',{id:'pager'+id});
  const input=new f.HTMLInputElement('page');
  input.value='1';
  const end=new f.FakeElement('span',{},'1');
  table.matches=s=>s==='table.ui-jqgrid-btable';
  table.querySelectorAll=s=>s==='tr.jqgrow'?[row]:[];
  table.closest=s=>s==='.ui-jqgrid'?box:null;
  row.matches=s=>s==='tr.jqgrow';
  row.closest=s=>s==='table.ui-jqgrid-btable'?table:null;
  row.classList={contains:()=>false};
  row.querySelector=()=>null;
  pager.matches=s=>s==='div.ui-jqgrid-pager';
  pager.closest=s=>s==='.ui-jqgrid'?box:null;
  box.querySelector=s=>s==='#'+id?table:s==='#'+pager.id?pager:null;
  pager.querySelector=s=>s==='input.ui-pg-input'?input:s==='#sp_1_'+pager.id?end:null;
  const code=new f.FakeElement('td',{},'PCS');
  const name=new f.FakeElement('td',{},'Cái');
  for(const cell of [code,name]){
    cell.closest=s=>s==='tr.jqgrow'?row:null;
    cell.querySelector=()=>null;
  }
  row.querySelectorAll=s=>s==='td[aria-describedby="'+id+'_ma_edi"]'?[code]:
    s==='td[aria-describedby="'+id+'_ten_dvt"]'?[name]:[];
  f.nodes.push(table,row,pager);
  let a=await f.operate({kind:'controls',targetSite});
  assert.ok(!JSON.stringify(a).includes('PCS'),'no automatic cell export');
  const c=a.controls.find(x=>x.kind==='gridrow');
  const args={kind:'unit.read',targetSite,controlId:c.id,pageToken:a.pageToken};
  const good=await f.operate(args);
  assert.equal(good.code,'UNIT_ROW_READ');
  assert.equal(good.unit.code,'PCS');
  assert.equal(good.unit.name,'Cái');
  assert.equal(row.clicked,0);
  assert.equal((await f.operate({...args,pageToken:'0'.repeat(24)})).code,'PAGE_CHANGED');
  name.opacity='0';
  assert.equal((await f.operate(args)).code,'UNIT_NAME_HIDDEN');
  name.opacity='1';name.innerText='test@example.com';
  assert.equal((await f.operate(args)).code,'UNIT_NAME_FORMAT');
  name.innerText='Cái';
  const originalCells=row.querySelectorAll;
  row.querySelectorAll=s=>s==='td[aria-describedby="'+id+'_ma_edi"]'?[]:originalCells(s);
  assert.equal((await f.operate(args)).code,'UNIT_CODE_CELL');
  row.querySelectorAll=originalCells;
  assert.equal((await f.operate(args)).code,'UNIT_ROW_READ');
  table.id='gridMD_00_OTHER';
  a=await f.operate({kind:'controls',targetSite});
  assert.equal((await f.operate({...args,pageToken:a.pageToken,controlId:a.controls.find(x=>x.kind==='gridrow').id})).code,'ACTION_BLOCKED');
});

test('generic Anco1 grid reader discovers novel schema, reads range and selected rows, blocks protected cells',async()=>{
  const f=await fixture({anco1:true}), targetSite='http://localhost/anco1/';
  const id='gridMD_01_NEW_MODULE';
  const box=new f.FakeElement('div',{id:'gbox_'+id});
  const table=new f.FakeElement('table',{id});
  const hdiv=new f.FakeElement('div');
  const specs=[['ma_hang','Mã hàng'],['sl','Số lượng'],['email','Email'],['hidden','Hidden']];
  const heads=specs.map(([key,title])=>{
    const h=new f.FakeElement('th',{id:id+'_'+key},title);
    h.closest=s=>s==='.ui-jqgrid'?box:s==='.ui-jqgrid-hdiv'?hdiv:null;
    h.querySelector=()=>null;
    if(key==='hidden')h.opacity='0';
    return h;
  });
  let rows=['r1','r2'].map((rid,i)=>{
    const row=new f.FakeElement('tr',{id:rid,'aria-selected':i===1?'true':'false'});
    row.matches=s=>s==='tr.jqgrow';
    row.closest=s=>s==='table.ui-jqgrid-btable'?table:null;
    row.classList={contains:()=>false};
    row.querySelector=()=>null;
    const cells=specs.map(([key],j)=>{
      const c=new f.FakeElement('td',{'aria-describedby':id+'_'+key},['SP-'+(i+1),String(10+i),'secret@example.com','HIDDEN'][j]);
      c.closest=s=>s==='tr.jqgrow'?row:null;c.querySelector=()=>null;return c;
    });
    row.querySelectorAll=s=>cells.filter(c=>s==='td[aria-describedby="'+c.getAttribute('aria-describedby')+'"]');
    return row;
  });
  table.matches=s=>s==='table.ui-jqgrid-btable';
  table.querySelectorAll=s=>s==='tr.jqgrow'?rows:[];
  table.closest=s=>s==='.ui-jqgrid'?box:null;
  box.querySelector=s=>s==='#'+id?table:null;
  box.querySelectorAll=s=>s==='th[id]'?heads:[];
  f.nodes.push(table,...rows);
  const list=await f.operate({kind:'controls',targetSite});
  const c=list.controls.find(x=>x.kind==='gridinfo');
  const base={targetSite,controlId:c.id,pageToken:list.pageToken};
  const schema=await f.operate({...base,kind:'grid.schema'});
  assert.equal(schema.code,'GRID_SCHEMA');
  assert.deepEqual(Array.from(schema.columns,x=>x.key),['ma_hang','sl','email']);
  assert.equal(schema.columns[2].readable,false);
  assert.equal(schema.rowCount,2);
  assert.deepEqual(Array.from(schema.selectedRows),[2]);
  const args={...base,kind:'grid.read',gridToken:schema.gridToken,columns:['ma_hang','sl'],rowMode:'range',rowStart:1,rowCount:2};
  const result=await f.operate(args);
  assert.equal(result.code,'GRID_READ');
  assert.equal(result.rows[0].values[0].value,'SP-1');
  assert.equal(result.rows[1].values[1].value,'11');
  assert.equal(JSON.stringify(result).includes('secret@example.com'),false);
  assert.equal(JSON.stringify(result).includes('HIDDEN'),false);
  assert.equal((await f.operate({...args,columns:['email']})).code,'GRID_COLUMN_BLOCKED');
  assert.equal((await f.operate({...args,columns:['hidden']})).code,'GRID_COLUMN_BLOCKED');
  const selected=await f.operate({...args,rowMode:'selected'});
  assert.equal(selected.rows.length,1);
  assert.equal(selected.rows[0].position,2);
  assert.equal(rows[0].clicked+rows[1].clicked,0);
  assert.equal((await f.operate({...args,gridToken:'0'.repeat(24)})).code,'GRID_CHANGED');
  rows=rows.slice().reverse();
  const changed=await f.operate({...args});
  assert.ok(['PAGE_CHANGED','GRID_CHANGED'].includes(changed.code));
});

function footerGrid(f, gridId, level){
  const e=(tag,id)=>new f.FakeElement(tag,{id});
  const region=e('div','div_getdt_'+level);
  const box=e('div','gbox_'+gridId);
  const grid=e('table',gridId);
  const pager=e('div','pager'+gridId);
  const left=e('td','pager'+gridId+'_left');
  const container=e('div','');
  const row=e('tr','selected');
  const loading=e('div','load_'+gridId);
  loading.getBoundingClientRect=()=>({width:0,height:0});
  grid.matches=s=>s==='table.ui-jqgrid-btable';
  let selected=[row];
  grid.querySelectorAll=s=>s==='tr.jqgrow.ui-state-highlight,tr.jqgrow[aria-selected="true"]'?selected:[];
  grid.closest=s=>s==='.ui-jqgrid'?box:s==='#div_getdt_0,#div_getdt_1,#div_getdt_2'?region:null;
  row.closest=s=>s==='table.ui-jqgrid-btable'?grid:null;
  box.querySelector=s=>s==='#'+grid.id?grid:s==='#'+pager.id?pager:s==='#'+loading.id?loading:null;
  pager.querySelector=s=>s==='#'+left.id?left:null;
  const make=(id,title,handler,disabled=false)=>{
    const el=e('span',id);
    Object.assign(el.attributes,{title,onclick:handler});
    el.matches=s=>s==='span.img_btnmacdinh[onclick][title],img.img_btnmacdinh[onclick][title]';
    el.closest=s=>({
      '.div-left-mouse':container,'td[id^="pager"][id$="_left"]':left,
      'div.ui-jqgrid-pager':pager,'.ui-jqgrid':box,
      '#div_getdt_0,#div_getdt_1,#div_getdt_2':region
    }[s]||null);
    el.classList={contains:k=>disabled&&k==='case_disable'};
    return el;
  };
  return {make,region,box,grid,pager,left,loading,row,select:rows=>{selected=rows;}};
}

test('Anco1 footer clone uses img_btn2 and verifies exact pager, level and reviewed dialog',async()=>{
  const f=await fixture({anco1:true});
  const targetSite='http://localhost/anco1/';
  let dialogs=[];
  const query=f.document.querySelectorAll;
  f.document.querySelectorAll=s=>s==='.ui-dialog'?dialogs:query(s);
  const master=footerGrid(f,'gridMD_00_PVCNoiBo_PDN',0);
  const detail=footerGrid(f,'gridMD_01_CacDongVanChuyen_PDN',1);
  const confirm="CA01XacNhanVCNB_MD00PVCNoiBoPDN(tengrid0,null,'CA01XacNhanVCNB_MD00PVCNoiBoPDN',Form_infor0,Model_infor0,load_stt0)";
  const refresh=master.make('img_btn2refresh','Làm mới dữ liệu','click_refresh(tengrid0)');
  const ok=master.make('img_btn2CA01XacNhanVCNB_MD00PVCNoiBoPDN','Xác Nhận Phiếu Vận Chuyển',confirm);
  const detailRefresh=detail.make('img_btn2refresh','Làm mới dữ liệu','click_refresh(tengrid1)');
  const custom=master.make('img_btn2CA_UNKNOWN','Nghiệp vụ mới',"CA_UNKNOWN(tengrid0,null,'CA_UNKNOWN',Form_infor0,Model_infor0,load_stt0)");
  const injected=master.make('img_btn2refresh','Làm mới dữ liệu','click_refresh(tengrid0);steal()');
  const disabled=master.make('img_btn2refresh','Làm mới dữ liệu','click_refresh(tengrid0)',true);
  const old=master.make('img_btnrefresh','Làm mới dữ liệu','click_refresh(tengrid0)');
  const wrongLevel=detail.make('img_btn2refresh','Làm mới dữ liệu','click_refresh(tengrid0)');
  const wrongGrid=detail.make('img_btn2CA01XacNhanVCNB_MD00PVCNoiBoPDN','Xác Nhận Phiếu Vận Chuyển',confirm);
  const unbound=master.make('img_btn2refresh','Làm mới dữ liệu','click_refresh(tengrid0)');
  const originalClosest=unbound.closest;
  unbound.closest=s=>s==='td[id^="pager"][id$="_left"]'?null:originalClosest(s);
  f.nodes.push(refresh,ok,detailRefresh,custom,injected,disabled,old,wrongLevel,wrongGrid,unbound);
  const listing=await f.operate({kind:'controls',targetSite});
  const footers=listing.controls.filter(x=>x.kind==='gridfooter');
  assert.equal(footers.length,10);
  assert.match(footers[0].label,/\[Master\] \[open\]$/);
  assert.match(footers[1].label,/\[Master\] \[open\]$/);
  assert.match(footers[2].label,/\[Detail 1\] \[open\]$/);
  assert.match(footers[5].label,/\[disabled\]$/);
  for(let i=0;i<footers.length;i++){
    const result=await f.operate({kind:'click',targetSite,pageToken:listing.pageToken,controlId:footers[i].id});
    assert.equal(result.code,i<3?'CONTROL_CLICKED':'ACTION_BLOCKED');
  }
  assert.equal(refresh.clicked+ok.clicked+detailRefresh.clicked,3);
  assert.equal(custom.clicked+injected.clicked+disabled.clicked+old.clicked+wrongLevel.clicked+wrongGrid.clicked+unbound.clicked,0);
  const check=async(label)=>{
    const list=await f.operate({kind:'controls',targetSite});
    const target=list.controls.filter(x=>x.kind==='gridfooter').find(x=>x.label.startsWith(label));
    assert.match(target.label,/\[review required\]$/);
    assert.equal((await f.operate({kind:'click',targetSite,pageToken:list.pageToken,controlId:target.id})).code,'ACTION_BLOCKED');
  };
  master.select([]);
  await check('Xác Nhận Phiếu Vận Chuyển');
  master.select([master.row]);
  dialogs=[new f.FakeElement('div')];
  await check('Xác Nhận Phiếu Vận Chuyển');
  dialogs=[];
  master.loading.getBoundingClientRect=()=>({width:120,height:25});
  await check('Làm mới dữ liệu');
  master.loading.getBoundingClientRect=()=>({width:0,height:0});
  const fresh=await f.operate({kind:'controls',targetSite});
  refresh.attributes.onclick='click_refresh(tengrid0);other()';
  const stale=await f.operate({kind:'click',targetSite,pageToken:fresh.pageToken,controlId:fresh.controls.find(x=>x.kind==='gridfooter').id});
  assert.equal(stale.code,'PAGE_CHANGED');
});

test('footer diagnostics are fixed enums only and do not grant execution',async()=>{
  const f=await fixture({anco1:true});
  const targetSite='http://localhost/anco1/';
  const container=new f.FakeElement('div');
  const make=(id,title,handler)=>{
    const el=new f.FakeElement('span',{id,title,onclick:handler});
    el.matches=s=>s==='span.img_btnmacdinh[onclick][title],img.img_btnmacdinh[onclick][title]';
    el.closest=s=>s==='.div-left-mouse'?container:null;
    return el;
  };
  const variant=make('img_btn2refresh','Làm mới dữ liệu',"click_refresh('gridMD_00_PRIVATE')");
  const unknown=make('img_btnPRIVATE','Xác Nhận Phiếu Vận Chuyển',"private_function('private_value')");
  f.nodes.push(variant,unknown);
  const list=await f.operate({kind:'controls',targetSite});
  const footers=list.controls.filter(x=>x.kind==='gridfooter');
  assert.equal(footers.length,2);
  assert.match(footers[0].label,/\[R:L:I2:X\] \[review required\]$/);
  assert.match(footers[1].label,/\[X:X:IX:X\] \[review required\]$/);
  assert.doesNotMatch(JSON.stringify(footers),/PRIVATE|private_function|private_value/);
  for(const footer of footers){
    const result=await f.operate({kind:'click',targetSite,pageToken:list.pageToken,controlId:footer.id});
    assert.equal(result.code,'ACTION_BLOCKED');
  }
  assert.equal(variant.clicked+unknown.clicked,0);
});

test('reviewed transfer modal isolates its controls and only allows dismissal',async()=>{
  const f=await fixture({anco1:true}),targetSite='http://localhost/anco1/';
  const wrapper=new f.FakeElement('div'),body=new f.FakeElement('div',{id:'dlg_gridSmall'});
  const msg=new f.FakeElement('div',{},'Bạn muốn xác nhận phiếu này?');
  const grid=new f.FakeElement('table',{id:'gridMD_00_PVCNoiBo_PDN'});
  const pane=new f.FakeElement('div');
  const ok=new f.HTMLButtonElement('Đồng ý'),close=new f.HTMLButtonElement('Thoát');
  ok.id='btn-ok';close.id='btn-close';
  wrapper.matches=s=>s==='.ui-dialog';
  wrapper.querySelector=s=>({'#dlg_gridSmall':body,'#btn-ok':ok,'#btn-close':close}[s]||null);
  body.querySelector=s=>s==='.dlg_content'?msg:null;
  grid.matches=s=>s==='table.ui-jqgrid-btable';
  for(const el of [ok,close])el.closest=s=>s==='.ui-dialog'?wrapper:s==='.ui-dialog-buttonpane'?pane:null;
  f.nodes.push(ok,close);
  f.document.querySelector=s=>s==='#gridMD_00_PVCNoiBo_PDN'?grid:null;
  let opened=true;
  f.document.querySelectorAll=s=>s==='.ui-dialog'?(opened?[wrapper]:[]):f.nodes;
  close.click=()=>{close.clicked++;opened=false;};
  const list=await f.operate({kind:'controls',targetSite});
  assert.equal(list.controls.length,2);
  assert.match(list.controls[0].label,/Đồng ý \[review required\]$/);
  assert.match(list.controls[1].label,/Thoát \[open\]$/);
  const cmd={kind:'click',targetSite,pageToken:list.pageToken};
  assert.equal((await f.operate({...cmd,controlId:list.controls[0].id})).code,'ACTION_BLOCKED');
  assert.equal(ok.clicked,0);
  close.disabled=true;
  const disabled=await f.operate({kind:'controls',targetSite});
  assert.match(disabled.controls[1].label,/\[review required\]$/);
  assert.equal((await f.operate({...cmd,pageToken:disabled.pageToken,controlId:disabled.controls[1].id})).code,'ACTION_BLOCKED');
  close.disabled=false;
  assert.equal((await f.operate({...cmd,controlId:list.controls[1].id})).code,'CONTROL_CLICKED');
  assert.equal(close.clicked,1);
  assert.equal(f.save.clicked,0);
  assert.equal((await f.operate({...cmd,controlId:list.controls[1].id})).code,'PAGE_CHANGED');
});


test('scoped Anco1 transfer status and confirm require the exact selected voucher, warehouses and state',async()=>{
  const f=await fixture({anco1:true}),targetSite='http://localhost/anco1/';
  const g=footerGrid(f,'gridMD_00_PVCNoiBo_PDN',0);
  const row=g.row;
  const cells={};
  for(const [key,value] of Object.entries({sochungtu:'PVC/01543/26',tukho:'KHO TP THEO LSX',denkho:'KHO TP THEO PO',md_trangthai_id:'Soạn thảo'})){
    const td=new f.FakeElement('td',{},value);
    td.closest=s=>s==='tr.jqgrow'?row:null;
    td.querySelectorAll=()=>[];
    cells[key]=td;
  }
  row.querySelectorAll=s=>Object.keys(cells).filter(k=>s==='td[aria-describedby="'+g.grid.id+'_'+k+'"]').map(k=>cells[k]);
  const wrapper=new f.FakeElement('div'),body=new f.FakeElement('div',{id:'dlg_gridSmall'});
  const msg=new f.FakeElement('div',{},'Bạn muốn xác nhận phiếu này?');
  const pane=new f.FakeElement('div');
  const ok=new f.HTMLButtonElement('Đồng ý');ok.id='btn-ok';
  wrapper.matches=s=>s==='.ui-dialog';
  wrapper.querySelector=s=>({'#dlg_gridSmall':body,'#btn-ok':ok}[s]||null);
  body.querySelector=s=>s==='.dlg_content'?msg:null;
  ok.closest=s=>s==='.ui-dialog'?wrapper:s==='.ui-dialog-buttonpane'?pane:null;
  f.nodes.push(ok);
  f.document.querySelector=s=>s==='#'+g.grid.id?g.grid:null;
  f.document.querySelectorAll=s=>s==='.ui-dialog'?[wrapper]:f.nodes;
  const cmd={targetSite,documentNumber:'PVC/01543/26',transferGuard:{localTest:true}};
  const status=await f.operate({...cmd,kind:'anco1.transfer.status'});
  assert.equal(status.code,'TRANSFER_UI_STATUS');
  assert.equal(status.state,'SOANTHAO');
  assert.equal(status.totalActual,null);
  const list=await f.operate({targetSite,kind:'controls'});
  const submit={...cmd,kind:'anco1.transfer.confirm',pageToken:list.pageToken,controlId:list.controls[0].id};
  assert.equal((await f.operate({...submit,documentNumber:'PVC/00000/26'})).code,'TRANSFER_GRID_MISMATCH');
  assert.equal((await f.operate({...submit,transferGuard:null})).code,'TEST_TRANSFER_GUARD_REQUIRED');
  cells.md_trangthai_id.innerText='Hiệu lực';
  assert.equal((await f.operate(submit)).code,'TRANSFER_STATE');
  cells.md_trangthai_id.innerText='Soạn thảo';
  cells.denkho.innerText='KHO KHAC';
  assert.equal((await f.operate(submit)).code,'TRANSFER_GRID_MISMATCH');
  cells.denkho.innerText='KHO TP THEO PO';
  assert.equal(ok.clicked,0);
  assert.equal((await f.operate(submit)).code,'TRANSFER_SUBMIT_CLICKED');
  assert.equal(ok.clicked,1);
});
