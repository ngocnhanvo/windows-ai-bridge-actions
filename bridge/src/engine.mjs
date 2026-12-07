import { parseCommand, parseResult, checkFresh, formatResult, formatActionResult } from './protocol.mjs';
import { observeBrowser, inspectBrowser } from './browser.mjs';
import { detectForeground } from './desktop.mjs';
import { updateDesktopDenylist } from './desktop-policy.mjs';
import { openExtensionSetup } from './extension-setup.mjs';
import { updateDeniedSite } from './browser-site-policy.mjs';
import { runWindowsAction } from './windows-automation.mjs';
import { installPublicTool, inspectPublicTool, approvedToolNames } from './public-tools.mjs';
import { readState, writeState, isStopped } from './state.mjs';
import { readFile } from 'node:fs/promises';
import { localTransferGuard } from './anco1-transfer.mjs';
import { isSiteDenied } from './active-tab-policy.mjs';

export async function execute(command, config, { activeTabRelay, restartRelay } = {}) {
  const stale = checkFresh(command);
  if (stale) return { status: 'denied', result: { code: stale } };
  if (command.action === 'ping') return { status: 'ok', result: { message: 'pong', protocol: 1 } };
  if (command.action === 'capabilities') return { status: 'ok',
    result: { protocol: 1, mode: 'scoped-browser-controls', approvedPublicTools: approvedToolNames(), actions: ['ping', 'capabilities', 'agent.status', 'agent.relay.restart', 'tool.install', 'tool.status', 'desktop.block', 'desktop.unblock', 'browser.site.block', 'browser.site.unblock', ...(config.browserBridge?.enabled !== false ? ['browser.active','browser.controls','browser.menu.open','browser.click','browser.fill','browser.unit.read','browser.grid.schema','browser.grid.read','browser.anco1.transfer.status','browser.anco1.transfer.confirm','browser.anco1.transfer.prepare','browser.anco1.transfer.effect','browser.setup','browser.bridge.status','browser.extension.reload','browser.chrome.open-extensions','browser.ancotrading.export.open'] : []), ...(config.updates?.enabled ? ['agent.update'] : []), ...(config.browser.enabled ? ['browser.observe', ...(Object.values(config.browser.apps).some(app => app.exposeUiLabels) ? ['browser.inspect'] : [])] : []), ...(config.desktop?.enabled ? ['desktop.active','desktop.excel.open','desktop.excel.open.latest-ancotrading-export','desktop.excel.inspect','desktop.excel.read','desktop.excel.selftest'] : [])],
      apps: config.browser.enabled ? Object.keys(config.browser.apps) : [] } };
  if (command.action === 'agent.status') {
    const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
    return { status: 'ok', result: {
      version, mode: 'scoped-browser-controls', selfUpdateEnabled: config.updates?.enabled !== false && process.env.WAB_UPDATE_PAUSED !== '1',
      selfUpdatePaused: process.env.WAB_UPDATE_PAUSED === '1',
      note: 'Self-update changes only this bridge repository; not application data'
    } };
  }
  if (command.action === 'agent.update') {
    if (config.updates?.enabled === false)
      return { status: 'denied', result: { code: 'UPDATES_DISABLED' } };
    if (process.env.WAB_UPDATE_PAUSED === '1')
      return { status: 'denied', result: { code: 'UPDATES_PAUSED' } };
    return { status: 'ok', result: {
      code: 'UPDATE_QUEUED',
      note: 'Supervised launcher checks trusted main branch and tests before restarting'
    } };
  }
  if (command.action === 'agent.relay.restart') {
    if (config.browserBridge?.enabled === false)
      return { status: 'denied', result: { code: 'BROWSER_BRIDGE_DISABLED' } };
    if (typeof restartRelay !== 'function')
      return { status: 'unavailable', result: { code: 'BROWSER_RELAY_RESTART_UNAVAILABLE' } };
    return restartRelay();
  }
  // Public CI artifacts are reviewed/pinned in private Bridge source. Install only
  // deposits the exact verified file; it never executes a downloaded tool.
  if (command.action === 'tool.status') return inspectPublicTool(command.toolId);
  if (command.action === 'tool.install') return installPublicTool(command.toolId);
  if (command.action === 'browser.ancotrading.export.open') {
    if (command.site !== 'http://localhost/ancotrading/' || config.browserBridge?.enabled === false ||
        isSiteDenied(command.site,config.browserBridge.deniedSites))
      return {status:'denied',result:{code:'SITE_BLOCKED'}};
    if(!activeTabRelay)return {status:'unavailable',result:{code:'BROWSER_RELAY_OFFLINE'}};
    const snapshot=await activeTabRelay.requestSnapshot(command.site);
    if(snapshot.status!=='ok')return snapshot;
    return runWindowsAction(command.action,config,undefined,undefined,command);
  }
  if (command.action === 'desktop.block' || command.action === 'desktop.unblock')
    return updateDesktopDenylist(command, config);
  if (command.action === 'browser.site.block' || command.action === 'browser.site.unblock')
    return updateDeniedSite(command, config);
  if (command.action === 'browser.chrome.open-extensions' ||
      command.action === 'browser.extension.reload' ||
      command.action === 'desktop.excel.open' ||
      command.action === 'desktop.excel.open.latest-ancotrading-export' ||
      command.action === 'desktop.excel.inspect' ||
      command.action === 'desktop.excel.read' ||
      command.action === 'desktop.excel.selftest')
    return runWindowsAction(command.action,config,undefined,undefined,command);
  if (command.action.startsWith('browser.anco1.transfer.')) {
    if (command.site !== 'http://localhost/anco1/' || config.browserBridge?.enabled === false ||
        isSiteDenied(command.site,config.browserBridge.deniedSites)) return {status:'denied',result:{code:'SITE_BLOCKED'}};
    const guard=localTransferGuard(command);
    if(!guard)return {status:'denied',result:{code:'BAD_TRANSFER_TARGET'}};
    if(!activeTabRelay)return {status:'unavailable',result:{code:'BROWSER_RELAY_OFFLINE'}};
    const expired=checkFresh(command);
    if(expired)return {status:'denied',result:{code:expired}};
    return activeTabRelay.requestControl(command,guard);
  }
  if (command.action === 'browser.bridge.status')
    return activeTabRelay?.getStatus() ?? {status:'unavailable',result:{code:'BROWSER_RELAY_OFFLINE'}};
  if (command.action === 'browser.setup') return openExtensionSetup();
  if (command.action === 'browser.active') {
    if (config.browserBridge?.enabled === false)
      return {status:'denied',result:{code:'BROWSER_BRIDGE_DISABLED'}};
    if (!activeTabRelay)
      return {status:'unavailable',result:{code:'BROWSER_RELAY_OFFLINE'}};
    return activeTabRelay.requestSnapshot(command.site ?? null);
  }
  if (['browser.controls','browser.menu.open','browser.click','browser.fill','browser.unit.read','browser.grid.schema','browser.grid.read'].includes(command.action)) {
    if (config.browserBridge?.enabled === false)
      return {status:'denied',result:{code:'BROWSER_BRIDGE_DISABLED'}};
    if(!activeTabRelay)
      return {status:'unavailable',result:{code:'BROWSER_RELAY_OFFLINE'}};
    return activeTabRelay.requestControl(command);
  }
  if (command.action === 'desktop.active') return detectForeground(config);
  if (command.action === 'browser.observe') return observeBrowser(command.appId, config, command.pageId ?? 'home');
  if (command.action === 'browser.inspect') return inspectBrowser(command.appId, config, command.pageId ?? 'home');
  return { status: 'denied', result: { code: 'ACTION_NOT_ALLOWED' } };
}

// An executing command is never replayed blindly after process restart.
export async function processOnce({ channel, config, directory, activeTabRelay, restartRelay, logger = () => {} }) {
  if (await isStopped(directory)) return { stopped: true, handled: 0 };
  const comments = await channel.listComments();
  const responded = new Set(comments.filter(c =>
    (c.user?.login ?? '').toLowerCase() === config.authorizedAuthors[0]
  ).map(c => parseResult(c.body)?.replyTo).filter(Boolean));
  const state = await readState(directory);
  let handled = 0;
  let stateDirty = false;
  for (const comment of comments.sort((a, b) => a.id - b.id)) {
    if (await isStopped(directory)) return { stopped: true, handled };
    if (!config.authorizedAuthors.includes((comment.user?.login ?? '').toLowerCase())) continue;
    let command;
    try { command = parseCommand(comment.body); }
    catch (error) { logger('Rejected malformed command ' + comment.id + ': ' + error.message); continue; }
    if (!command) continue;
    const key = String(comment.id);
    let entry = state.commands[key];
    if (responded.has(comment.id)) {
      if (!entry || entry.phase !== 'done') {
        state.commands[key] = { phase: 'done', id: command.id };
        stateDirty = true;
      }
      continue;
    }
    // Legacy Issue threads can contain hundreds of already-answered commands.
    // Flush those harmless "done" markers once before a new command instead of
    // rewriting journal.json once per historical comment.
    if (stateDirty) {
      await writeState(state, directory);
      stateDirty = false;
    }
    if (!entry) {
      if (Object.values(state.commands).some(e => e.id === command.id)) {
        entry = { phase: 'ready', id: command.id,
          outcome: { status: 'denied', result: { code: 'DUPLICATE_ID' } } };
      } else {
        entry = { phase: 'executing', id: command.id };
        state.commands[key] = entry;
        await writeState(state, directory);
        try { entry.outcome = await execute(command, config, { activeTabRelay, restartRelay }); }
        catch { entry.outcome = { status: 'error', result: { code: 'EXECUTION_FAILED' } }; }
        entry.phase = 'ready';
      }
      state.commands[key] = entry;
      await writeState(state, directory);
    }
    if (entry.phase === 'executing') {
      entry.outcome = { status: 'denied', result: { code: 'UNCERTAIN_AFTER_RESTART_NOT_REPLAYED' } };
      entry.phase = 'ready';
      await writeState(state, directory);
    }
    if (entry.phase === 'ready') {
      const resultBody = formatResult(command, comment.id, entry.outcome.status, entry.outcome.result);
      if (typeof channel.replaceComment === 'function') {
        try {
          await channel.replaceComment(comment.id, resultBody);
        } catch (error) {
          logger('In-place result update failed for ' + comment.id + ': ' + String(error.message).replace(/[^A-Z0-9_ -]/gi, '').slice(0, 60));
          await channel.postComment(resultBody);
        }
      } else {
        await channel.postComment(resultBody);
      }
      entry.phase = 'done';
      await writeState(state, directory);
      handled++;
      if (command.action === 'agent.update' && entry.outcome.status === 'ok')
        return { stopped: false, handled, updateRequested: true };
    }
  }
  if (stateDirty) await writeState(state, directory);
  return { stopped: false, handled, updateRequested: false };
}


export async function processActionsOnce({channel,config,directory,activeTabRelay,logger=()=>{}}){
  if(await isStopped(directory))return {stopped:true,handled:0};
  const messages=await channel.listCommands();
  const state=await readState(directory);
  let handled=0;
  for(const message of messages){
    if(await isStopped(directory))return {stopped:true,handled};
    let command;
    try{command=parseCommand(message.body);}
    catch(error){logger('Rejected malformed Actions command '+message.id+': '+error.message);continue;}
    if(!command||command.id!==message.id)continue;
    const key='actions:'+message.key;
    let entry=state.commands[key];
    if(entry?.phase==='done')continue;
    if(await channel.hasResult(command.id,message.ref)){
      if(!entry||entry.phase!=='done'){state.commands[key]={phase:'done',id:command.id};await writeState(state,directory);}
      continue;
    }
    if(!entry){
      if(Object.values(state.commands).some(e=>e.id===command.id&&e.phase!=='done')){
        entry={phase:'ready',id:command.id,outcome:{status:'denied',result:{code:'DUPLICATE_ID'}}};
      }else{
        entry={phase:'executing',id:command.id};
        state.commands[key]=entry; await writeState(state,directory);
        try{entry.outcome=await execute(command,config,{activeTabRelay});}
        catch{entry.outcome={status:'error',result:{code:'EXECUTION_FAILED'}};}
        entry.phase='ready';
      }
      state.commands[key]=entry; await writeState(state,directory);
    }
    if(entry.phase==='executing'){
      entry.outcome={status:'denied',result:{code:'UNCERTAIN_AFTER_RESTART_NOT_REPLAYED'}};
      entry.phase='ready'; await writeState(state,directory);
    }
    if(entry.phase==='ready'){
      await channel.postResult(command,formatActionResult(command,entry.outcome.status,entry.outcome.result));
      entry.phase='done'; await writeState(state,directory); handled++;
      if(command.action==='agent.update'&&entry.outcome.status==='ok')
        return {stopped:false,handled,updateRequested:true};
    }
  }
  return {stopped:false,handled,updateRequested:false};
}
