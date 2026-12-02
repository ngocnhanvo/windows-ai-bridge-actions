import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { EXTENSION_ID } from './active-tab-relay.mjs';

const FOLDER = fileURLToPath(new URL('../extension/',import.meta.url));

export function openExtensionSetup(open = spawn, platform = process.platform) {
  if(platform!=='win32')
    return Promise.resolve({status:'unavailable',result:{code:'WINDOWS_ONLY'}});
  return new Promise(resolve=>{
    try{
      // Opens only a fixed folder inside the installed bridge. No user-supplied
      // executable, path, URL, command string, terminal or shell is accepted.
      const child=open('explorer.exe',[FOLDER],{
        detached:true,windowsHide:false,stdio:'ignore',shell:false
      });
      let settled=false;
      const done=(answer)=>{
        if(settled)return;
        settled=true;
        resolve(answer);
      };
      child.on('error',()=>done({status:'error',result:{code:'EXPLORER_LAUNCH_FAILED'}}));
      child.on('spawn',()=>{
        child.unref();
        done({status:'ok',result:{
          code:'EXTENSION_FOLDER_OPENED',extensionId:EXTENSION_ID,
          note:'In Chrome open chrome://extensions, turn on Developer mode, Load unpacked, and select the opened extension folder'
        }});
      });
    }catch{
      resolve({status:'error',result:{code:'EXPLORER_LAUNCH_FAILED'}});
    }
  });
}
