// Narrow browser site denylist mutation. Does not change application data
// and cannot accept an executable path, network destination or shell string.
import { readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import { validateConfig } from './config.mjs';
import { validateDeniedSite } from './active-tab-policy.mjs';

export async function updateDeniedSite(command, config, configFile) {
  let site;
  try { site=validateDeniedSite(command.site); }
  catch {return {status:'denied',result:{code:'BAD_SITE_PATTERN'}};}
  const file=resolve(configFile ?? process.env.WAB_CONFIG_PATH ?? './config/agent.local.json');
  let temp;
  try {
    const local=JSON.parse(await readFile(file,'utf8'));
    const current=validateConfig(local);
    if(current.repo!==config.repo || current.issueNumber!==config.issueNumber)
      return {status:'denied',result:{code:'CONFIG_SCOPE_CHANGED'}};
    const updated=new Set(current.browserBridge.deniedSites);
    if(command.action==='browser.site.block')updated.add(site);
    else updated.delete(site);
    if(updated.size>100)return {status:'denied',result:{code:'DENYLIST_LIMIT_REACHED'}};
    local.browserBridge={...local.browserBridge, enabled:current.browserBridge.enabled,
      port:current.browserBridge.port, deniedSites:[...updated].sort()};
    const checked=validateConfig(local);
    temp=file+'.'+process.pid+'.tmp';
    await writeFile(temp,JSON.stringify(local,null,2)+'\n',{mode:0o600});
    await rename(temp,file);
    temp=null;
    config.browserBridge.deniedSites=checked.browserBridge.deniedSites;
    return {status:'ok',result:{
      code:command.action==='browser.site.block'?'SITE_BLOCKED':'SITE_UNBLOCKED',
      site
    }};
  } catch {
    return {status:'error',result:{code:'SITE_POLICY_UPDATE_FAILED'}};
  } finally {if(temp)await unlink(temp).catch(()=>{});}
}
