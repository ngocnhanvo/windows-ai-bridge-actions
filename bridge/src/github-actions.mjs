const ROOT='https://api.github.com';
const API_VERSION='2022-11-28';
const SAFE_FILE=/^[A-Za-z0-9][A-Za-z0-9._-]{5,79}\.txt$/;

export class GitHubActionsChannel {
  constructor({repo,token,fetchImpl=globalThis.fetch,branch='main'}){
    if(!token)throw new Error('TOKEN_REQUIRED');
    if(!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo))throw new Error('BAD_REPO');
    this.base=ROOT+'/repos/'+repo; this.repo=repo; this.token=token; this.fetchImpl=fetchImpl; this.branch=branch;
  }
  async request(method,path,payload,{allow404=false}={}){
    const response=await this.fetchImpl(this.base+path,{
      method,redirect:'error',signal:AbortSignal.timeout(15000),
      headers:{Accept:'application/vnd.github+json',
        'X-GitHub-Api-Version':API_VERSION,'User-Agent':'windows-ai-bridge-actions-v1',
        ...(method==='GET'?{}:{Authorization:'Bearer '+this.token}),
        ...(payload?{'Content-Type':'application/json'}:{})},
      ...(payload?{body:JSON.stringify(payload)}:{})
    });
    if(allow404&&response.status===404)return {data:null,status:404};
    if(!response.ok)throw new Error('GITHUB_HTTP_'+response.status);
    return {data:await response.json(),status:response.status};
  }
  async readText(path,{allow404=false}={}){
    const encoded=path.split('/').map(encodeURIComponent).join('/');
    const {data,status}=await this.request('GET','/contents/'+encoded+'?ref='+encodeURIComponent(this.branch),null,{allow404});
    if(status===404)return null;
    if(!data||data.type!=='file'||data.encoding!=='base64'||typeof data.content!=='string'||data.size>8192)
      throw new Error('GITHUB_RESPONSE_INVALID');
    return Buffer.from(data.content.replace(/\s/g,''),'base64').toString('utf8');
  }
  async listCommands(){
    const {data,status}=await this.request('GET','/contents/wab/commands?ref='+encodeURIComponent(this.branch),null,{allow404:true});
    if(status===404)return [];
    if(!Array.isArray(data)||data.length>250)throw new Error('COMMAND_QUEUE_INVALID');
    const files=data.filter(x=>x&&x.type==='file'&&SAFE_FILE.test(x.name??'')&&x.size<=4096).sort((a,b)=>a.name.localeCompare(b.name));
    const out=[];
    for(const file of files){
      const body=await this.readText(file.path);
      out.push({key:file.path,id:file.name.slice(0,-4),body});
    }
    return out;
  }
  async hasResult(id){
    if(!/^[A-Za-z0-9][A-Za-z0-9._-]{5,79}$/.test(id))return false;
    return (await this.readText('wab/results/'+id+'.txt',{allow404:true}))!==null;
  }
  async putText(path,body,message){
    if(typeof body!=='string'||body.length>8192)throw new Error('BAD_RESULT_BODY');
    const encoded=path.split('/').map(encodeURIComponent).join('/');
    const existing=await this.request('GET','/contents/'+encoded+'?ref='+encodeURIComponent(this.branch),null,{allow404:true});
    const payload={message,content:Buffer.from(body,'utf8').toString('base64'),branch:this.branch,
      ...(existing.data?.sha?{sha:existing.data.sha}:{})};
    await this.request('PUT','/contents/'+encoded,payload);
  }
  async postResult(command,body){
    await this.putText('wab/results/'+command.id+'.txt',body,'result: '+command.id);
  }
  async postStatus(body){
    await this.putText('wab/status/latest.txt',body,'status: Windows AI Bridge');
  }
}
