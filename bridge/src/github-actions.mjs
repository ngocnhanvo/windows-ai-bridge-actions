import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync=promisify(execFile);
const ROOT='https://api.github.com';
const RAW='https://raw.githubusercontent.com';
const API_VERSION='2022-11-28';
const SAFE_ID=/^[A-Za-z0-9][A-Za-z0-9._-]{5,79}$/;
const SHA=/^[0-9a-f]{40}$/;

export class GitHubActionsChannel {
  constructor({repo,token,fetchImpl=globalThis.fetch,branch='main',headResolver=null}){
    if(!token)throw new Error('TOKEN_REQUIRED');
    if(!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo))throw new Error('BAD_REPO');
    if(!/^[A-Za-z0-9._/-]{1,100}$/.test(branch))throw new Error('BAD_BRANCH');
    this.base=ROOT+'/repos/'+repo;
    this.repo=repo; this.token=token; this.fetchImpl=fetchImpl; this.branch=branch; this.headResolver=headResolver;
  }
  async resolveHead(){
    if(this.headResolver){
      const sha=await this.headResolver();
      if(!SHA.test(sha??''))throw new Error('BAD_HEAD_SHA');
      return sha;
    }
    const url='https://github.com/'+this.repo+'.git';
    let stdout;
    try{
      ({stdout}=await execFileAsync('git',['ls-remote',url,'refs/heads/'+this.branch],{
        encoding:'utf8',timeout:15000,windowsHide:true,
        env:{...process.env,GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never'}
      }));
    }catch{throw new Error('GITHUB_HEAD_UNAVAILABLE');}
    const line=String(stdout).trim();
    const parts=line.split(/\s+/);
    if(parts.length!==2||!SHA.test(parts[0])||parts[1]!=='refs/heads/'+this.branch)
      throw new Error('GITHUB_HEAD_INVALID');
    return parts[0];
  }
  async apiPut(path,payload){
    const response=await this.fetchImpl(this.base+path,{
      method:'PUT',redirect:'error',signal:AbortSignal.timeout(15000),
      headers:{Authorization:'Bearer '+this.token,Accept:'application/vnd.github+json',
        'X-GitHub-Api-Version':API_VERSION,'User-Agent':'windows-ai-bridge-actions-v1',
        'Content-Type':'application/json'},
      body:JSON.stringify(payload)
    });
    if(!response.ok)throw new Error('GITHUB_WRITE_HTTP_'+response.status);
    return response.json();
  }
  async readRaw(path,{allow404=false,ref=null}={}){
    const sha=ref??await this.resolveHead();
    const encoded=path.split('/').map(encodeURIComponent).join('/');
    const response=await this.fetchImpl(RAW+'/'+this.repo+'/'+sha+'/'+encoded,{
      method:'GET',redirect:'error',signal:AbortSignal.timeout(15000),
      headers:{Accept:'text/plain','User-Agent':'windows-ai-bridge-actions-v1','Cache-Control':'no-cache'}
    });
    if(allow404&&response.status===404)return null;
    if(!response.ok)throw new Error('GITHUB_RAW_HTTP_'+response.status);
    const text=await response.text();
    if(text.length>8192)throw new Error('GITHUB_RESPONSE_TOO_LARGE');
    return text;
  }
  async listCommands(){
    const ref=await this.resolveHead();
    const raw=await this.readRaw('wab/queue.json',{allow404:true,ref});
    if(raw===null)return [];
    let ids;
    try{ids=JSON.parse(raw);}catch{throw new Error('COMMAND_QUEUE_INVALID');}
    if(!Array.isArray(ids)||ids.length>250||new Set(ids).size!==ids.length||
       ids.some(id=>typeof id!=='string'||!SAFE_ID.test(id)))throw new Error('COMMAND_QUEUE_INVALID');
    const out=[];
    for(const id of ids){
      const body=await this.readRaw('wab/commands/'+id+'.txt',{ref});
      out.push({key:'wab/commands/'+id+'.txt',id,body,ref});
    }
    return out;
  }
  async hasResult(id,ref=null){
    if(!SAFE_ID.test(id??''))return false;
    const head=ref??await this.resolveHead();
    if(!SHA.test(head??''))throw new Error('BAD_HEAD_SHA');
    return (await this.readRaw('wab/results/'+id+'.txt',{allow404:true,ref:head}))!==null;
  }
  async putNewText(path,body,message){
    if(typeof body!=='string'||body.length>8192)throw new Error('BAD_RESULT_BODY');
    const encoded=path.split('/').map(encodeURIComponent).join('/');
    const payload={message,content:Buffer.from(body,'utf8').toString('base64'),branch:this.branch};
    await this.apiPut('/contents/'+encoded,payload);
  }
  async postResult(command,body){
    await this.putNewText('wab/results/'+command.id+'.txt',body,'result: '+command.id);
  }
  async postStatus(body){
    await this.putNewText('wab/status/'+Date.now()+'.txt',body,'status: Windows AI Bridge');
  }
}
