import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { webcrypto } from 'node:crypto';
import { TextEncoder } from 'node:util';

const site='http://localhost/ancotrading/';
const path='/ancotrading/Default-Security.aspx';

async function fixture({ribbon=false,printControls=false}={}){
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
  let printToolbar=null, printChoice=null;
  if(printControls){
    printToolbar=new FakeElement('td',{title:'Trích Xuất Dữ Liệu'});
    printToolbar.matches=selector=>selector==='td.ui-pg-button[title="Trích Xuất Dữ Liệu"]';
    printToolbar.closest=selector=>selector==='[id$="-pager"]'
      ?{id:'grid_ds_ctxkNV-pager'}:null;
    printChoice=new HTMLInputElement('rdoPrintType','radio');
    printChoice.id='printHQ';
    printChoice.attributes['aria-label']='In Tờ Khai Hải Quan';
    printChoice.closest=selector=>selector===
      '#dialog-print-pkli-ctxk, #dialog-print-po, #dialog-print-hoadon'
      ?{id:'dialog-print-pkli-ctxk'}:null;
    nodes.push(printToolbar,printChoice);
  }
  const document={
    baseURI:'http://localhost'+path,
    querySelectorAll:()=>nodes,
    querySelector:()=>null
  };
  const scope={HTMLAnchorElement,HTMLButtonElement,HTMLInputElement,
    HTMLTextAreaElement,HTMLSelectElement,Event,document,
    location:{origin:'http://localhost',pathname:path},
    getComputedStyle:()=>({display:'block',visibility:'visible',opacity:'1'}),
    CSS:{escape:x=>x},URL,crypto:webcrypto,TextEncoder};
  const operate=runInNewContext(source.slice(start,end)+'\noperateControls',scope);
  return {operate,link,field,save,nodes,module,printToolbar,printChoice};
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
  f.printToolbar.closest=()=>({id:'grid_ds_other-pager'});
  const changed=await f.operate({kind:'controls',targetSite:site});
  assert.equal(changed.controls.some(x=>x.kind==='printmenu'),false,
    'must not expose unreviewed jqGrid print toolbar');
  assert.equal(f.printToolbar.clicked,1);
});
