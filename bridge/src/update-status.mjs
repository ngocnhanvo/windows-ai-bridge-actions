// Only generic status codes and local commit IDs are transmitted; no paths,
// credentials, git error output, local config or application data.
import { readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';

export const UPDATE_STATUS_FILE='pending-update-report.json';
const SHA=/^[0-9a-f]{40}$/;
const CODES=new Set(['UPDATED','UP_TO_DATE','ROLLED_BACK','FAILED','BLOCKED']);
export function sanitizeUpdateStatus(data){
  if(!data||typeof data!=='object'||Array.isArray(data)||!CODES.has(data.code))throw new Error('INVALID_UPDATE_STATUS');
  return {code:data.code,commit:SHA.test(data.commit??'')?data.commit:null};
}
export async function reportUpdateStatus(channel,directory){
  const path=join(directory,UPDATE_STATUS_FILE);
  let data;try{data=JSON.parse(await readFile(path,'utf8'));}catch(err){if(err.code==='ENOENT')return false;return false;}
  let clean;try{clean=sanitizeUpdateStatus(data);}catch{return false;}
  if(typeof channel.postStatus==='function')await channel.postStatus('WAB_UPDATE_V1\n'+JSON.stringify(clean)+'\n');
  else if(typeof channel.postComment==='function')await channel.postComment('WAB_UPDATE_V1\n'+JSON.stringify(clean));
  else return false;
  await unlink(path).catch(()=>{});return true;
}
