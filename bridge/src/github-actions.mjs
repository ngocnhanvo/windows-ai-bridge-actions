const ROOT='https://api.github.com';
const RAW='https://raw.githubusercontent.com';
const API_VERSION='2022-11-28';
const SAFE_ID=/^[A-Za-z0-9][A-Za-z0-9._-]{5,79}$/;

export class GitHubActionsChannel {
  constructor({repo,token,fetchImpl=globalThis.fetch,branch='main'}){
    if(!token)throw new Error('TOKEN_REQUIRED');
    if(!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo))throw new Error('BAD_REPO');
    if(!/^[A-Za-z0-9._/-]{1,100}$/.test(branch))throw new Error('BAD_BRANCH');
    this.base=ROOT+'/repos/'+repo;
    this.raw=RAW+'/'+repo+'/'+encodeURIComponent(branch);
    this.repo=repo; this.token=token; this.fetchImpl=fetchImpl; this.branch=branch;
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
  async readRaw(path,{allow404=false}={}){
    const encoded=path.split('/').map(encodeURIComponent).join('/');
    const response=await this.fetchImpl(this.raw+'/'+encoded+'?wab='+Date.now(),{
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
    const raw=await this.readRaw('wab/queue.json',{allow404:true});
    if(raw===null)return [];
    let ids;
    try{ids=JSON.parse(raw);}catch{throw new Error('COMMAND_QUEUE_INVALID');}
    if(!Array.isArray(ids)||ids.length>250||new Set(ids).size!==ids.length||
       ids.some(id=>typeof id!=='string'||!SAFE_ID.test(id)))throw new Error('COMMAND_QUEUE_INVALID');
    const out=[];
    for(const id of ids){
      const body=await this.readRaw('wab/commands/'+id+'.txt');
      out.push({key:'wab/commands/'+id+'.txt',id,body});
    }
    return out;
  }
  async hasResult(id){
    if(!SAFE_ID.test(id??''))return false;
    return (await this.readRaw('wab/results/'+id+'.txt',{allow404:true}))!==null;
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
