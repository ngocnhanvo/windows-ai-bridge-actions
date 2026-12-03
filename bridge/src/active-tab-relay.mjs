import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { sanitizeActiveTabResult } from './active-tab-policy.mjs';
import { sanitizeBrowserControlResult } from './browser-control-policy.mjs';

export const EXTENSION_ID = 'namkommocdlkehnjnmfdncklmnojeokd';
export const EXTENSION_ORIGIN = 'chrome-extension://' + EXTENSION_ID;
const MAX_BODY = 65536; // bounded schema and explicit reads
const EXPIRY_MS = 70000;
const LEASE_MS = 18000;

function equalSecret(value, expected) {
  if (typeof value !== 'string' || value.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(value), Buffer.from(expected));
}

export class ActiveTabRelay {
  constructor(config, {port = config.browserBridge.port, host = '127.0.0.1', now = () => Date.now(), extensionVersion = null} = {}) {
    this.config = config;
    this.expectedExtensionVersion=extensionVersion ?? JSON.parse(readFileSync(new URL('../extension/manifest.json',import.meta.url),'utf8')).version;
    this.port = port;
    this.host = host;
    this.now = now;
    this.token = randomBytes(32).toString('hex');
    this.server = null;
    this.lastPoll = 0;
    this.lastTargetPoll = 0;
    this.lastControlPoll = 0;
    this.lastTransferPoll = 0;
    this.connectAttempts = 0;
    this.rejectedRequests = 0;
    this.lastRejection = null;
    this.lastConnect = 0;
    this.pending = new Map();
    this.clients = new Map();
  }

  async start() {
    if (this.server) throw new Error('RELAY_ALREADY_STARTED');
    this.server = createServer((req, res) => {
      this.handle(req,res).catch(() => { if (!res.headersSent) this.reply(res,500,{code:'RELAY_ERROR'}); else res.end(); });
    });
    try {
      await new Promise((resolve,reject) => {
        this.server.once('error',reject);
        this.server.listen(this.port,this.host,() => {
          this.server.off('error',reject);
          resolve();
        });
      });
    } catch (error) {
      this.server = null;
      throw error;
    }
    this.port = this.server.address().port;
    return this;
  }

  headers(res) {
    res.setHeader('Access-Control-Allow-Origin',EXTENSION_ORIGIN);
    res.setHeader('Vary','Origin');
    res.setHeader('Access-Control-Allow-Headers','Content-Type, X-WAB-Client, X-WAB-Token, X-WAB-Browser, X-WAB-Session, X-WAB-Features, X-WAB-Profile, X-WAB-Profile-Instance, X-WAB-Window, X-WAB-Targets, X-WAB-Anco1-Pdf-Children');
    res.setHeader('Access-Control-Allow-Methods','GET,POST,OPTIONS');
    res.setHeader('Access-Control-Allow-Private-Network','true');
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
  }

  reply(res,code,payload) {
    if (res.headersSent) return;
    res.writeHead(code,{'Content-Type':'application/json; charset=utf-8'});
    res.end(JSON.stringify(payload));
  }

  async readBody(req) {
    let size=0;
    const chunks=[];
    for await (const chunk of req) {
      size+=chunk.length;
      if(size>MAX_BODY) throw new Error('BODY_TOO_LARGE');
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }

  async handle(req,res) {
    // Bind to loopback; reject DNS-rebinding and cross-origin web pages.
    // MV3 extension service workers may omit Origin on privileged host-permission
    // fetches. Ordinary web pages cannot set X-WAB-Client without a CORS preflight,
    // which is rejected for every non-extension Origin. Never accept "null" Origin.
    const origin=req.headers.origin;
    const originAllowed = origin === undefined || origin === EXTENSION_ORIGIN;
    const originBlocked = !originAllowed;
    const badHost = req.headers.host !== '127.0.0.1:' + this.port;
    const badClient = req.headers['x-wab-client'] !== 'v1';
    if (badHost || originBlocked || badClient) {
      this.rejectedRequests++;
      this.lastRejection=badHost?'HOST':originBlocked?'ORIGIN':'CLIENT_HEADER';
      this.reply(res,403,{code:'FORBIDDEN'});
      return;
    }
    this.headers(res);
    if(req.method === 'OPTIONS'){res.writeHead(204);res.end();return;}
    const pathname = new URL(req.url,'http://127.0.0.1').pathname;
    if(pathname==='/v1/connect' && req.method==='GET') {
      this.connectAttempts++;
      this.lastConnect=this.now();
      this.reply(res,200,{token:this.token,protocol:1});
      return;
    }
    if(!equalSecret(req.headers['x-wab-token'],this.token)){
      this.reply(res,403,{code:'NOT_PAIRED'});
      return;
    }
    const browser = req.headers['x-wab-browser'];
    if(!['chrome','msedge'].includes(browser)) {
      this.reply(res,403,{code:'UNSUPPORTED_BROWSER'});
      return;
    }
    if (pathname==='/v1/poll' && req.method==='GET') {
      this.lastPoll = this.now();
      const features=String(req.headers['x-wab-features']??'').split(',');
      if(features.includes('target-site-v1'))this.lastTargetPoll=this.now();
      if(features.includes('controls-v1'))this.lastControlPoll=this.now();
      if(features.includes('anco1-transfer-v2'))this.lastTransferPoll=this.now();
      if (this.config.desktop.deniedProcesses.includes(browser)) {
        this.reply(res,200,{job:null,extensionVersion:this.expectedExtensionVersion});return;
      }
      const clientId=req.headers['x-wab-session'];
      if(typeof clientId!=='string'||!/^[a-f0-9]{32}$/.test(clientId)){
        this.reply(res,403,{code:'BAD_CLIENT'});return;
      }
      const profile=String(req.headers['x-wab-profile']??'');
      const profileValid=/^[A-Za-z0-9._-]{1,40}$/.test(profile);
      const profileInstanceId=String(req.headers['x-wab-profile-instance']??'');
      const profileInstanceValid=/^[a-f0-9]{32}$/.test(profileInstanceId);
      const windowBound=req.headers['x-wab-window']==='bound';
      const targets=String(req.headers['x-wab-targets']??'').split(',').filter(x=>['anco1','ancotrading','anhiepluc'].includes(x));
      const countHeader=req.headers['x-wab-anco1-pdf-children'];
      // Untrusted client metadata is strictly bounded; never accept paths,
      // PDF details, or tab identifiers from this header.
      const pdfChildWindows=typeof countHeader==='string'&&/^(?:[0-9]|1[0-6])$/.test(countHeader)
        ?Number(countHeader):0;
      this.clients.set(clientId,{browser,profile:profileValid?profile:null,profileInstanceId:profileInstanceValid?profileInstanceId:null,windowBound,targets:[...new Set(targets)].sort(),pdfChildWindows,lastPoll:this.now()});
      for(const [id,job] of this.pending) {
        if(job.profile && (!profileValid || profile!==job.profile || !windowBound)) continue;
        if(job.targetTag && !targets.includes(job.targetTag)) continue;
        if(job.clientId && job.clientId!==clientId && job.lease > this.now()) continue;
        // Never replay a business-side effect after an uncertain delivery.
        if(job.transferGuard && (job.clientId || !features.includes('anco1-transfer-v2')))continue;
        job.clientId=clientId;
        job.browser=browser;
        job.clientProfile=profileValid?profile:null;
        job.lease=this.now()+LEASE_MS;
        this.reply(res,200,{job:{
          id,deniedSites:this.config.browserBridge.deniedSites,
          targetSite:job.targetSite,
          ...(job.kind==='bind'?{kind:'bind',bindProfile:job.bindProfile}: {}),
          ...(job.kind==='open'?{kind:'open'}: {}),
          ...(job.kind==='ancotrading.login.autofill'?{kind:'ancotrading.login.autofill'}: {}),
          ...(job.kind && !['snapshot','bind','open','ancotrading.login.autofill'].includes(job.kind)?{kind:job.kind,controlId:job.command.controlId,
            pageToken:job.command.pageToken,value:job.command.value,menuLabel:job.command.menuLabel,
            gridToken:job.command.gridToken,columns:job.command.columns,rowMode:job.command.rowMode,
            rowStart:job.command.rowStart,rowCount:job.command.rowCount,
            ...(job.transferGuard?{transferGuard:job.transferGuard,documentNumber:job.command.documentNumber}: {})}: {})
        },extensionVersion:this.expectedExtensionVersion});
        return;
      }
      this.reply(res,200,{job:null,extensionVersion:this.expectedExtensionVersion});
      return;
    }
    if(pathname==='/v1/result' && req.method==='POST') {
      let body;
      try {body=await this.readBody(req);}
      catch {this.reply(res,400,{code:'BAD_BODY'});return;}
      if(!body || typeof body!=='object'||typeof body.id!=='string'){
        this.reply(res,400,{code:'BAD_RESULT'});return;
      }
      const job=this.pending.get(body.id);
      const resultProfile=String(req.headers['x-wab-profile']??'');
      if(!job || job.clientId!==req.headers['x-wab-session'] || job.browser!==browser ||
         (job.profile && resultProfile!==job.profile)){
        this.reply(res,409,{code:'NO_SUCH_JOB'});return;
      }
      this.pending.delete(body.id);
      clearTimeout(job.timeout);
      if(body.data?.browser !== browser){
        job.resolve({status:'error',result:{code:'BROWSER_ID_MISMATCH'}});
      } else if(job.kind==='bind'){
        const data=body.data;
        const ok=data?.status==='ok'&&data?.code==='WINDOW_BOUND'&&
          data?.profile===job.bindProfile&&data?.windowBound===true;
        job.resolve(ok
          ? {status:'ok',result:{code:'WINDOW_BOUND',profile:job.bindProfile,windowBound:true}}
          : {status:'unavailable',result:{code:['BIND_TARGET_NOT_FOUND','BIND_TARGET_AMBIGUOUS','BIND_FAILED'].includes(data?.code)?data.code:'BIND_FAILED'}});
      } else if(job.kind==='open'){
        const data=body.data;
        const ok=data?.status==='ok'&&data?.code==='TARGET_OPENED';
        job.resolve(ok
          ? {status:'ok',result:{code:'TARGET_OPENED',profile:job.profile,path:data.path??null}}
          : {status:'unavailable',result:{code:['WINDOW_NOT_BOUND','OPEN_TARGET_BLOCKED','OPEN_TARGET_FAILED'].includes(data?.code)?data.code:'OPEN_TARGET_FAILED'}});
      } else if(job.kind==='ancotrading.login.autofill'){
        const data=body.data;
        const allowed=['AUTHENTICATED','LOGIN_AUTOFILL_MISSING','LOGIN_FAILED','LOGIN_PAGE_CHANGED'];
        const code=allowed.includes(data?.code)?data.code:'LOGIN_FAILED';
        job.resolve(data?.status==='ok'&&code==='AUTHENTICATED'
          ? {status:'ok',result:{code:'AUTHENTICATED',profile:job.profile,path:'/ancotrading/Default-Security.aspx'}}
          : {status:'unavailable',result:{code}});
      } else {
        job.resolve(job.kind==='snapshot'
          ? sanitizeActiveTabResult(body.data,this.config)
          : sanitizeBrowserControlResult(body.data,this.config,job.command));
      }
      this.reply(res,200,{ok:true});
      return;
    }
    this.reply(res,404,{code:'NOT_FOUND'});
  }

  getStatus() {
    if(!this.server)return {status:'unavailable',result:{code:'BROWSER_RELAY_OFFLINE'}};
    const age=(timestamp)=>timestamp>0?Math.max(0,Math.floor((this.now()-timestamp)/1000)):null;
    const clients=[...this.clients.entries()]
      .filter(([,c])=>this.now()-c.lastPoll<80000)
      .map(([id,c])=>({client:id.slice(0,8),browser:c.browser,profile:c.profile,profileInstance:c.profileInstanceId?.slice(0,8)??null,windowBound:c.windowBound,targets:c.targets??[],pdfChildWindows:c.pdfChildWindows??0,secondsSincePoll:age(c.lastPoll)}))
      .sort((a,b)=>String(a.profile??'').localeCompare(String(b.profile??'')));
    return {status:'ok',result:{
      code:'BROWSER_RELAY_RUNNING',
      connectionAttempts:this.connectAttempts,
      rejectedRequests:this.rejectedRequests,
      lastRejection:this.lastRejection,
      secondsSinceConnect:age(this.lastConnect),
      secondsSincePoll:age(this.lastPoll),
      targetedTabSupported:this.lastTargetPoll>0 && this.now()-this.lastTargetPoll<80000,
      browserControlsSupported:this.lastControlPoll>0 && this.now()-this.lastControlPoll<80000,
      pendingJobs:this.pending.size,
      port:this.port,
      clients,
      note:'Local relay metadata only; profile aliases, binding state and PDF popup count; no URLs, tab IDs, cookies or page data'
    }};
  }

  dedupeClientEntries(entries) {
    const fresh=entries.filter(([,c])=>this.now()-c.lastPoll<80000);
    const modern=fresh.filter(([,c])=>typeof c.profileInstanceId==='string');
    const source=modern.length?modern:fresh;
    const byInstance=new Map();
    for(const entry of source){
      const [id,c]=entry;
      const key=c.profileInstanceId||('session:'+id);
      const prev=byInstance.get(key);
      if(!prev||prev[1].lastPoll<c.lastPoll)byInstance.set(key,entry);
    }
    return [...byInstance.values()];
  }

  requestBind(profile,targetSite) {
    if(typeof profile!=='string'||!/^[A-Za-z0-9._-]{1,40}$/.test(profile)||
       typeof targetSite!=='string'||!/^https?:\/\//.test(targetSite)||!targetSite.endsWith('/'))
      return Promise.resolve({status:'denied',result:{code:'INVALID_BIND_REQUEST'}});
    if(!this.server)return Promise.resolve({status:'unavailable',result:{code:'BROWSER_RELAY_OFFLINE'}});
    const tag=this.targetTag(targetSite);
    const connected=this.dedupeClientEntries([...this.clients.entries()]);
    const active=connected.filter(([,c])=>!tag||(c.targets??[]).includes(tag));
    if(connected.length===0)return Promise.resolve({status:'unavailable',result:{code:'BROWSER_EXTENSION_OFFLINE'}});
    if(active.length===0)return Promise.resolve({status:'unavailable',result:{code:'BIND_TARGET_NOT_FOUND'}});
    if(active.length!==1)return Promise.resolve({status:'denied',result:{code:'BROWSER_BIND_AMBIGUOUS',clientCount:active.length}});
    if(this.pending.size>=1)return Promise.resolve({status:'denied',result:{code:'BROWSER_JOB_BUSY'}});
    const [clientId,client]=active[0];
    if(client.profile===profile&&client.windowBound)
      return Promise.resolve({status:'ok',result:{code:'WINDOW_ALREADY_BOUND',profile,windowBound:true}});
    const id=randomBytes(16).toString('hex');
    return new Promise(resolve=>{
      const timeout=setTimeout(()=>{
        this.pending.delete(id);
        resolve({status:'unavailable',result:{code:'BROWSER_EXTENSION_TIMEOUT'}});
      },EXPIRY_MS);
      timeout.unref?.();
      this.pending.set(id,{resolve,timeout,clientId,lease:this.now()+EXPIRY_MS,browser:client.browser,
        clientProfile:client.profile,targetSite,kind:'bind',command:null,transferGuard:null,profile:null,bindProfile:profile});
    });
  }

  requestOpen(profile,targetSite) {
    const allowed=new Set(['http://localhost/anco1/','http://localhost/ancotrading/','http://localhost/anhiepluc/']);
    if(typeof profile!=='string'||!/^[A-Za-z0-9._-]{1,40}$/.test(profile)||
       !allowed.has(targetSite))
      return Promise.resolve({status:'denied',result:{code:'INVALID_OPEN_REQUEST'}});
    if(!this.server)return Promise.resolve({status:'unavailable',result:{code:'BROWSER_RELAY_OFFLINE'}});
    const active=this.dedupeClientEntries([...this.clients.entries()]).filter(([,c])=>
      c.profile===profile && c.windowBound);
    if(active.length===0)return Promise.resolve({status:'unavailable',result:{code:'BOUND_BROWSER_NOT_FOUND'}});
    if(active.length!==1)return Promise.resolve({status:'denied',result:{code:'BOUND_BROWSER_AMBIGUOUS',clientCount:active.length}});
    if(this.pending.size>=1)return Promise.resolve({status:'denied',result:{code:'BROWSER_JOB_BUSY'}});
    const [clientId,client]=active[0];
    const id=randomBytes(16).toString('hex');
    return new Promise(resolve=>{
      const timeout=setTimeout(()=>{
        this.pending.delete(id);
        resolve({status:'unavailable',result:{code:'BROWSER_EXTENSION_TIMEOUT'}});
      },EXPIRY_MS);
      timeout.unref?.();
      this.pending.set(id,{resolve,timeout,clientId,lease:this.now()+EXPIRY_MS,browser:client.browser,
        clientProfile:client.profile,targetSite,targetTag:null,kind:'open',command:null,transferGuard:null,profile});
    });
  }

  requestAncotradingAutofillLogin(profile,targetSite) {
    if(typeof profile!=='string'||!/^[A-Za-z0-9._-]{1,40}$/.test(profile)||
       targetSite!=='http://localhost/ancotrading/')
      return Promise.resolve({status:'denied',result:{code:'INVALID_LOGIN_REQUEST'}});
    if(!this.server)return Promise.resolve({status:'unavailable',result:{code:'BROWSER_RELAY_OFFLINE'}});
    const active=this.dedupeClientEntries([...this.clients.entries()]).filter(([,c])=>
      c.profile===profile && c.windowBound && (c.targets??[]).includes('ancotrading'));
    if(active.length===0)return Promise.resolve({status:'unavailable',result:{code:'ANCOTRADING_BROWSER_NOT_FOUND'}});
    if(active.length!==1)return Promise.resolve({status:'denied',result:{code:'ANCOTRADING_BROWSER_AMBIGUOUS',clientCount:active.length}});
    if(this.pending.size>=1)return Promise.resolve({status:'denied',result:{code:'BROWSER_JOB_BUSY'}});
    const [clientId,client]=active[0];
    const id=randomBytes(16).toString('hex');
    return new Promise(resolve=>{
      const timeout=setTimeout(()=>{
        this.pending.delete(id);
        resolve({status:'unavailable',result:{code:'BROWSER_EXTENSION_TIMEOUT'}});
      },EXPIRY_MS);
      timeout.unref?.();
      this.pending.set(id,{resolve,timeout,clientId,lease:this.now()+EXPIRY_MS,browser:client.browser,
        clientProfile:client.profile,targetSite,targetTag:'ancotrading',kind:'ancotrading.login.autofill',
        command:null,transferGuard:null,profile});
    });
  }

  requestControl(command,transferGuard=null) {
    const transfer=['browser.anco1.transfer.status','browser.anco1.transfer.confirm','browser.anco1.transfer.prepare','browser.anco1.transfer.effect'].includes(command?.action);
    if(transfer&&(!transferGuard||!this.lastTransferPoll||this.now()-this.lastTransferPoll>80000))
      return Promise.resolve({status:'denied',result:{code:'TEST_TRANSFER_GUARD_REQUIRED'}});
    if(!transfer&&!['browser.controls','browser.menu.open','browser.click','browser.fill','browser.unit.read','browser.grid.schema','browser.grid.read'] .includes(command?.action) ||
       typeof command?.site!=='string')
      return Promise.resolve({status:'denied',result:{code:'INVALID_CONTROL_REQUEST'}});
    if(!this.server)return Promise.resolve({status:'unavailable',result:{code:'BROWSER_RELAY_OFFLINE'}});
    if(!this.lastControlPoll || this.now()-this.lastControlPoll>80000)
      return Promise.resolve({status:'unavailable',result:{code:'BROWSER_EXTENSION_RELOAD_REQUIRED'}});
    if(this.now()-this.lastPoll>80000)
      return Promise.resolve({status:'unavailable',result:{code:'BROWSER_EXTENSION_OFFLINE'}});
    if(this.pending.size>=1)
      return Promise.resolve({status:'denied',result:{code:'BROWSER_JOB_BUSY'}});
    const profile=command.profile??null;
    if(this.eligibleClients(profile,command.site).length>1)
      return Promise.resolve({status:'denied',result:{code:'AMBIGUOUS_BROWSER_TARGET'}});
    return this.enqueue(command.site,command.action.slice('browser.'.length),command,transferGuard,profile);
  }

  targetTag(targetSite){
    try{
      const u=new URL(targetSite);
      if(u.origin!=='http://localhost')return null;
      const p=u.pathname.toLowerCase();
      if(p.startsWith('/anco1/'))return 'anco1';
      if(p.startsWith('/ancotrading/'))return 'ancotrading';
      if(p.startsWith('/anhiepluc/'))return 'anhiepluc';
    }catch{}
    return null;
  }

  eligibleClients(profile,targetSite){
    const tag=this.targetTag(targetSite);
    const now=this.now();
    return this.dedupeClientEntries([...this.clients.entries()]).map(([,c])=>c).filter(c=>
      now-c.lastPoll<80000 &&
      (!profile || (c.profile===profile && c.windowBound)) &&
      (!tag || (c.targets??[]).includes(tag)));
  }

  enqueue(targetSite,kind='snapshot',command=null,transferGuard=null,profile=null) {
    const id=randomBytes(16).toString('hex');
    return new Promise(resolve=>{
      const timeout=setTimeout(()=>{
        this.pending.delete(id);
        resolve({status:'unavailable',result:{code:'BROWSER_EXTENSION_TIMEOUT'}});
      },EXPIRY_MS);
      timeout.unref?.();
      this.pending.set(id,{resolve,timeout,clientId:null,lease:0,browser:null,clientProfile:null,targetSite,targetTag:this.targetTag(targetSite),kind,command,transferGuard,profile});
    });
  }

  async requestSnapshot(targetSite = null, profile = null) {
    if(!this.server) return {status:'unavailable',result:{code:'BROWSER_RELAY_OFFLINE'}};
    // Never dispatch a targeted task to an older extension which would ignore
    // targetSite and potentially inspect an unrelated (e.g. chat) tab.
    if(targetSite && (this.lastTargetPoll===0 || this.now()-this.lastTargetPoll>80000))
      return {status:'unavailable',result:{code:'BROWSER_EXTENSION_RELOAD_REQUIRED'}};
    if(this.now()-this.lastPoll>80000)
      return {status:'unavailable',result:{code:'BROWSER_EXTENSION_OFFLINE'}};
    if(this.pending.size>=1)
      return {status:'denied',result:{code:'BROWSER_JOB_BUSY'}};
    if(this.eligibleClients(profile,targetSite).length>1)
      return {status:'denied',result:{code:'AMBIGUOUS_BROWSER_TARGET'}};
    return this.enqueue(targetSite,'snapshot',null,null,profile);
  }

  async close(){
    for(const job of this.pending.values()){
      clearTimeout(job.timeout);
      job.resolve({status:'unavailable',result:{code:'BROWSER_RELAY_STOPPED'}});
    }
    this.pending.clear();
    const server=this.server;
    this.server=null;
    if(server) await new Promise(resolve=>server.close(resolve));
  }
}

export async function startActiveTabRelay(config) {
  if(config.browserBridge?.enabled===false) return null;
  const relay=new ActiveTabRelay(config);
  try{return await relay.start();}
  catch{return null;}
}
