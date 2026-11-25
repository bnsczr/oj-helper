var ojBrowser=globalThis.browser??globalThis.chrome;
if(typeof importScripts==='function')importScripts('qoj.js','qoj-page.js','qoj-worker.js','nowcoder.js','nowcoder-page.js','nowcoder-worker.js','problem.js','dashboard.js','standings.js');
const taskBridgePort=27123,taskBridgeBase='http://127.0.0.1:'+taskBridgePort;
const openedSubmissions=new Map();
const trackingKey=key=>'submission-route:'+key;
const cfPageWatches=new Map();
function stopCfPageRetry(watch){
  clearTimeout(watch.retry);clearTimeout(watch.timeout);watch.load=null;
}
function forgetCfPage(key){
  const watch=cfPageWatches.get(key);if(!watch)return;
  stopCfPageRetry(watch);cfPageWatches.delete(key);
}
function watchCfPage(watch,path){
  const nowcoder=watch.oj==='nowcoder',origin=nowcoder?'https://ac.nowcoder.com':'https://codeforces.com';
  const url=new URL(path,origin);
  if(url.origin!==origin||!(nowcoder?/^\/acm\/contest\/[1-9]\d*\/[A-Z]+\d*\/?$/i:/^\/(?:problemset\/(?:status|submit)|(?:contest|gym)\/[1-9]\d*\/(?:my|status|submit))\/?$/).test(url.pathname))return;
  url.hash='';
  if(watch.load?.url===url.href)return;
  stopCfPageRetry(watch);
  const load={url:url.href,attempt:0};watch.load=load;
  const retry=()=>{
    if(watch.load!==load)return;
    if(Number.isInteger(watch.tabId)){
      // Use a fresh GET. Replaying a navigation which followed Submit could
      // otherwise resend the previous form POST.
      const next=new URL(load.url);next.searchParams.set('ojhelper_retry',String(Date.now()));next.hash=(nowcoder?'ojhelper=':'cfhelper=')+watch.key;
      void ojBrowser.tabs.update(watch.tabId,{url:next.href}).catch(()=>{});
    }
    if(++load.attempt<2)watch.retry=setTimeout(retry,10000);
  };
  watch.retry=setTimeout(retry,10000);
  watch.timeout=setTimeout(()=>{
    if(watch.load!==load)return;
    const entry=openedSubmissions.get(watch.key);if(entry)entry.failed=true;
    forgetCfPage(watch.key);
    const page=url.pathname.endsWith('/submit')?'提交表单':'个人提交记录';
    const message=`${nowcoder?'牛客题目与提交页面':'Codeforces '+page}在 30 秒内未能正常加载（已尝试刷新）。请检查网络或网站状态。`+(watch.posting?'提交可能已发出，请先核对网站记录，避免重复提交。':'本次未继续提交。');
    void fetch(`${watch.base}/result?token=${watch.token}`,{method:'POST',body:JSON.stringify({message,final:true,ok:false}),signal:AbortSignal.timeout(3000)})
      .then(()=>ojBrowser.storage.session?.remove(trackingKey(watch.key))).catch(()=>{});
  },30000);
}
ojBrowser.tabs?.onRemoved?.addListener(id=>{
  for(const [key,watch] of cfPageWatches)if(watch.tabId===id)forgetCfPage(key);
});
async function openSubmissionTask(task,url){
  const token=task.key.split(':')[1];
  const port=task.trackingPort??taskBridgePort;
  if(!Number.isInteger(port)||port<1024||port>65535)return;
  const now=Date.now();
  for(const [key,entry] of openedSubmissions)if(entry.expires<=now)openedSubmissions.delete(key);
  if(openedSubmissions.has(task.key))return;
  openedSubmissions.set(task.key,{expires:now+1200000});
  const session=ojBrowser.storage.session,key=trackingKey(task.key),base=`http://127.0.0.1:${port}`;
  try{
    if(task.trackingPort){
      const entries=await session.get(null);
      const expired=Object.keys(entries).filter(key=>key.startsWith('submission-route:')&&entries[key].expires<=now);
      if(expired.length)await session.remove(expired);
      await session.set({[key]:{port,expires:now+1200000}});
    }
    await fetch(`${base}/claim?token=${token}`,{method:'POST',signal:AbortSignal.timeout(700)}).catch(()=>{});
    let watch;
    if(task.oj!=='qoj'){
      watch={key:task.key,token,base,initial:url,oj:task.oj};cfPageWatches.set(task.key,watch);watchCfPage(watch,url);
    }
    try{const tab=await ojBrowser.tabs.create({active:false,url});if(watch)watch.tabId??=tab?.id;}
    catch(error){
      forgetCfPage(task.key);
      const result={message:'无法打开提交页面：'+error.message,final:true,ok:false};
      if(task.trackingPort)await session.remove(key);
      await fetch(`${base}/result?token=${token}`,{method:'POST',body:JSON.stringify(result),signal:AbortSignal.timeout(700)});
    }
  }catch(error){
    openedSubmissions.delete(task.key);
    throw error;
  }
}
let pendingRead=false,pollQueued=false;
async function readPendingTask(){
  if(pendingRead){pollQueued=true;return;}
  pendingRead=true;
  try{
    const {bridgeSecret}=await ojBrowser.storage.local.get('bridgeSecret');if(!bridgeSecret)return;
    const headers={Authorization:`Bearer ${bridgeSecret}`,'X-Oj-Helper-Platforms':'cf,qoj,nowcoder','X-Oj-Helper-Contest-Mode':'1','X-Oj-Helper-Gym':'1','X-Oj-Helper-Receipt':'1'};
    if(ojBrowser.storage.session)headers['X-Oj-Helper-Tracking-Port']='1';
    const r=await fetch(taskBridgeBase+'/pending',{headers,cache:'no-store',signal:AbortSignal.timeout(900)});if(!r.ok)return;
    return await r.json();
  }finally{
    pendingRead=false;
    // A native notification can arrive while an earlier empty poll is pending.
    // Preserve that notification and check again as soon as the read completes.
    if(pollQueued){pollQueued=false;void poll();}
  }
}
async function poll(){
  try{
    const task=await readPendingTask();if(!task||!/^27121:[a-f0-9]{48}$/.test(task.key))return;
    if(task.oj==='nowcoder'){
      if(!/^[1-9]\d*$/.test(task.contest))return;
      if(task.action==='open-standings'){
        let result;try{result={message:'已读取牛客比赛榜单。',standings:await openNowcoderStandingsTab(task),final:true,ok:true};}
        catch(error){result={message:error.message,final:true,ok:false};}
        await fetch(taskBridgeBase+'/result?token='+task.key.split(':')[1],{method:'POST',body:JSON.stringify(result),signal:AbortSignal.timeout(4000)});return;
      }
      if(task.action||!/^[A-Z]+\d*$/.test(task.problem))return;
      await openSubmissionTask(task,nowcoderTarget(task.contest+task.problem).url+'#ojhelper='+task.key);return;
    }
    if(task.oj==='qoj'&&task.action==='qoj-inspect'){
      const pages=[];const tabs=await ojBrowser.tabs.query({url:'https://qoj.ac/*'});
      for(const tab of tabs){try{await fetch(taskBridgeBase+'/result?token='+task.key.split(':')[1],{method:'POST',body:JSON.stringify({message:'正在读取页面结构：'+tab.url})});const result=await qojScript({target:{tabId:tab.id},func:inspectQojPage});if(result[0]?.result)pages.push(result[0].result);}catch(error){pages.push({url:tab.url,error:error.message});}}
      await fetch(taskBridgeBase+'/result?token='+task.key.split(':')[1],{method:'POST',body:JSON.stringify({message:'已读取 QOJ 页面结构',pages,final:true,ok:pages.length>0}),signal:AbortSignal.timeout(4000)});return;
    }
    if(task.oj==='qoj'&&task.action==='qoj-audit'){
      const pages=[],tabs=await ojBrowser.tabs.query({url:'https://qoj.ac/*'});let downloaded=false,reader;
      const urls=Array.from(new Set(tabs.map(tab=>tab.url).filter(Boolean)));
      try{for(const url of urls){
        try{
          if(reader)await ojBrowser.tabs.update(reader.id,{url,active:true});else reader=await ojBrowser.tabs.create({url,active:true});
          const tab={id:reader.id,url};
          await fetch(taskBridgeBase+'/result?token='+task.key.split(':')[1],{method:'POST',body:JSON.stringify({message:'正在核验 QOJ 读取器：'+tab.url})});
          const result=await qojReadTab(tab.id,expected=>{
            if(qojBlocked(document))return {error:'页面需要登录或验证'};
            if(location.pathname.replace(/\/$/,'')!==new URL(expected).pathname.replace(/\/$/,''))return {waiting:true};
            if(qojDashboard(location.href))return {dashboard:readQojDashboard()};
            if(/^\/submission\//.test(location.pathname))return {judgement:readQojJudgement()};
            if(/^\/results\//.test(location.pathname)){const link=Array.from(document.querySelectorAll('a[href]')).map(a=>{try{return qojDashboard(new URL(a.getAttribute('href'),location.href).href);}catch{return null;}}).find(Boolean);return link?readQojExternalStandings({contest:link.contest}):{error:'没有比赛链接'};}
            try{qojTarget(location.href);const page=readQojProblemPage(),source=qojSourceForm();if(source.form)page.sourceContract={base:source.base,radioValues:Array.from(source.form.querySelectorAll('input[type="radio"]')).map(input=>input.value),fileField:source.file?.name,editorField:source.editor?.name,languages:Array.from(source.language?.options||[]).map(option=>option.value)};return page;}catch{return {submissions:qojSubmissionRows()};}
          },[url]);
          if(result?.problem&&!downloaded){result.downloaded=await qojCollectProblem(tab.id,tab.url);downloaded=true;}
          pages.push({url:tab.url,result});
        }catch(error){pages.push({url,error:error.message});}
      }}finally{if(reader?.id)await ojBrowser.tabs.remove(reader.id).catch(()=>{});}
      await fetch(taskBridgeBase+'/result?token='+task.key.split(':')[1],{method:'POST',body:JSON.stringify({message:'QOJ 页面读取器核验已结束',pages,final:true,ok:pages.some(page=>page.result&&!page.result.error)}),signal:AbortSignal.timeout(10000)});return;
    }
    if(task.oj==='qoj'){
      if(task.contest!==null&&task.contest!==undefined&&!/^[1-9]\d*$/.test(task.contest))return;
      if(task.action==='open-standings'){
        let result;try{if(!task.contest)throw Error('QOJ 比赛编号缺失。');const standings=await openQojStandingsTab(task);result={message:'已读取 QOJ External Standings 完整榜单。',standings,final:true,ok:true};}catch(error){result={message:error.message,final:true,ok:false};}
        await fetch(taskBridgeBase+'/result?token='+task.key.split(':')[1],{method:'POST',body:JSON.stringify(result),signal:AbortSignal.timeout(4000)});return;
      }
      if(task.action||! /^[1-9]\d*$/.test(task.problem))return;
      await openSubmissionTask(task,'https://qoj.ac/'+(task.contest?'contest/'+task.contest+'/':'')+'submissions#qojhelper='+task.key);return;
    }
    if(! /^[1-9]\d*$/.test(task.contest))return;
    if(task.action==='open-standings'){
      if(!['contest','gym'].includes(task.section))return;
      let result;
      try{const standings=await openStandingsTab(task);result={message:'已读取 Friends standings 完整榜单。',standings,final:true,ok:true};}
      catch(e){result={message:'打开榜单失败：'+e.message,final:true,ok:false};}
      await fetch(taskBridgeBase+'/result?token='+task.key.split(':')[1],{method:'POST',body:JSON.stringify(result),signal:AbortSignal.timeout(4000)});return;
    }
    if(task.action||! /^[A-Z]\d*$/.test(task.problem))return;
    const section=task.section==='gym'?'gym':'contest';
    await openSubmissionTask(task,`https://codeforces.com/${section}/${task.contest}/my#cfhelper=${task.key}`);
  }catch{}
}
ojBrowser.alarms.create('cfhelper-poll',{periodInMinutes:0.5});
let wakePort=null,wakeReady=false,wakeConnecting=false,reconnectTimer,reconnectDelay=200,taskCheckTimer;
function scheduleTaskCheck(){
  if(taskCheckTimer!==undefined||typeof setTimeout!=='function')return;
  // Localhost only: native notifications remain immediate. This backup also
  // works during extension reloads or when the native connection silently hangs.
  taskCheckTimer=setTimeout(()=>{
    taskCheckTimer=undefined;void poll();void connectWakeup();scheduleTaskCheck();
  },wakeReady?2000:1000);
  taskCheckTimer?.unref?.();
}
function reconnectWakeup(){
  if(reconnectTimer)return;
  reconnectTimer=setTimeout(()=>{reconnectTimer=undefined;connectWakeup();},reconnectDelay);
  reconnectTimer?.unref?.();
  reconnectDelay=Math.min(reconnectDelay*2,2000);
}
async function connectWakeup(){
  if(!ojBrowser.runtime.connectNative||wakePort||wakeConnecting||reconnectTimer)return;
  wakeConnecting=true;
  try{
    const {bridgeSecret}=await ojBrowser.storage.local.get('bridgeSecret');if(!bridgeSecret)return;
    const port=ojBrowser.runtime.connectNative('com.codeforces_helper.local');wakePort=port;wakeReady=false;
    const readyTimer=typeof setTimeout==='function'?setTimeout(()=>{
      if(wakePort!==port||wakeReady)return;
      wakePort=null;wakeReady=false;try{port.disconnect();}catch{}
      reconnectWakeup();void poll();
    },1500):undefined;
    readyTimer?.unref?.();
    const clearReadyTimer=()=>{if(readyTimer!==undefined)clearTimeout(readyTimer);};
    port.onMessage.addListener(message=>{
      if(wakePort!==port)return;
      if(message.event==='ready'||message.event==='bridge-ready'){clearReadyTimer();wakeReady=true;reconnectDelay=200;poll();}
      else if(message.error){clearReadyTimer();wakePort=null;wakeReady=false;try{port.disconnect();}catch{}reconnectWakeup();}
    });
    port.onDisconnect.addListener(()=>{
      void ojBrowser.runtime.lastError;
      clearReadyTimer();
      if(wakePort===port){wakePort=null;wakeReady=false;reconnectWakeup();}
    });
    port.postMessage({action:'watch',secret:bridgeSecret});
  }catch{
    wakeReady=false;
    if(wakePort){const old=wakePort;wakePort=null;try{old.disconnect();}catch{}}
    reconnectWakeup();
  }
  finally{wakeConnecting=false;}
}
ojBrowser.alarms.onAlarm.addListener(a=>{if(a.name==='cfhelper-poll'){poll();connectWakeup();}});
ojBrowser.storage.onChanged?.addListener((changes,area)=>{
  if(area==='local'&&changes.bridgeSecret){
    if(reconnectTimer){clearTimeout(reconnectTimer);reconnectTimer=undefined;}
    reconnectDelay=200;
    if(wakePort){const old=wakePort;wakePort=null;wakeReady=false;try{old.disconnect();}catch{}}
    connectWakeup();poll();
  }
});
async function restoreShortcuts(){
  if(!ojBrowser.scripting?.executeScript||!ojBrowser.tabs?.query)return;
  const tabs=await ojBrowser.tabs.query({url:['https://codeforces.com/*','https://www.codeforces.com/*','https://qoj.ac/*','https://ac.nowcoder.com/*']});
  await Promise.allSettled(tabs.filter(tab=>Number.isInteger(tab.id)).map(tab=>ojBrowser.scripting.executeScript({target:{tabId:tab.id},files:[...(tab.url?.startsWith('https://qoj.ac/')?['qoj.js','qoj-page.js','qoj-worker.js']:[]),...(tab.url?.startsWith('https://ac.nowcoder.com/')?['nowcoder.js','nowcoder-page.js','nowcoder-worker.js']:[]),'problem.js','samples.js','statement.js','open-settings.js','dashboard.js','shortcut.js']})));
}
function start(){poll();connectWakeup();scheduleTaskCheck();restoreShortcuts().catch(()=>{});}
async function recoverAfterUpdate(details){
  const parts=details?.previousVersion?.split('.').map(Number);
  const legacy=parts&&parts[0]===1&&(parts[1]<5||(parts[1]===5&&parts[2]===0));
  if(details?.reason!=='update'||!legacy||!ojBrowser.scripting?.executeScript||!ojBrowser.tabs?.reload)return;
  const tabs=await ojBrowser.tabs.query({url:['https://codeforces.com/*','https://www.codeforces.com/*']});
  await Promise.allSettled(tabs.filter(tab=>Number.isInteger(tab.id)).map(async tab=>{
    const results=await ojBrowser.scripting.executeScript({target:{tabId:tab.id},func:()=>{
      if(!/^\/(?:problemset\/problem\/[1-9]\d*\/[a-z]\d*|(?:contest|gym)\/[1-9]\d*\/problem\/[a-z]\d*)\/?$/i.test(location.pathname))return false;
      const edited=[...document.querySelectorAll('input,textarea')].some(field=>field.type==='file'?field.files?.length:!['hidden','checkbox','radio','submit','button'].includes(field.type)&&field.value!==field.defaultValue);
      const editor=document.querySelector('[contenteditable="true"],.monaco-editor,.CodeMirror,.ace_editor');
      if(edited||editor){
        const notice=document.createElement('div');notice.textContent='扩展已更新：请保存页面输入并刷新此题目页一次，以恢复 Shift+N。';notice.style='position:fixed;top:12px;right:12px;z-index:2147483647;background:#fff3cd;color:#111;padding:14px';document.documentElement.append(notice);return false;
      }
      return true;
    }});
    if(results[0]?.result===true)await ojBrowser.tabs.reload(tab.id);
  }));
}
ojBrowser.runtime.onStartup.addListener(start);
ojBrowser.runtime.onInstalled.addListener(details=>{start();recoverAfterUpdate(details).catch(()=>{});});start();
ojBrowser.runtime.onMessage.addListener((m,s,reply)=>{
  if(m.action==='nowcoder-add'){
    (async()=>{
      const source=s.tab||((s.url===ojBrowser.runtime.getURL('popup.html')&&Number.isInteger(m.tabId))?await ojBrowser.tabs.get(m.tabId):null);
      if(!source)throw Error('牛客添加来源无效。');
      const url=s.tab?s.url:source.url;if(!nowcoderDashboard(url))nowcoderTarget(url);
      return nowcoderAddFromTab(source.id,url,s.tab?m.startedAt:m.startedAt);
    })().then(reply).catch(error=>reply({error:error.message}));return true;
  }
  if(m.action==='qoj-add'){
    (async()=>{
      const source=s.tab||((s.url===ojBrowser.runtime.getURL('popup.html')&&Number.isInteger(m.tabId))?await ojBrowser.tabs.get(m.tabId):null);
      if(!source)throw Error('QOJ 添加来源无效。');
      const url=s.tab?s.url:source.url;if(!qojDashboard(url))qojTarget(url);
      return qojAddFromTab(source.id,url,s.tab?m.startedAt:undefined);
    })().then(reply).catch(error=>reply({error:error.message}));return true;
  }
  if(m.action==='cfhelper-add-dashboard'){
    (async()=>{
      const source=s.tab||((s.url===ojBrowser.runtime.getURL('popup.html')&&Number.isInteger(m.tabId))?await ojBrowser.tabs.get(m.tabId):null);
      if(!source)throw Error('批量操作来源无效。');
      const url=s.tab?s.url:source.url;
      return createDashboardFiles(source.id,url,m.problems,s.tab?m.startedAt:undefined,s.tab?m.clock:undefined);
    })().then(reply).catch(e=>reply({error:e.message}));return true;
  }
  if(m.action==='cfhelper-add-problem'){
    if(s.tab){
      try{problemFromUrl(s.url);}catch{return;}
    }else if(!Number.isInteger(m.tabId)||s.url!==ojBrowser.runtime.getURL('popup.html'))return;
    (async()=>{
      const source=s.tab||((s.url===ojBrowser.runtime.getURL('popup.html')&&Number.isInteger(m.tabId))?await ojBrowser.tabs.get(m.tabId):null);
      if(!source)throw Error('题目来源无效。');
      const url=s.tab?s.url:source.url;
      problemFromUrl(url);
      return createCfProblem(source.id,url,m);
    })().then(reply).catch(e=>reply({error:e.message}));return true;
  }
  if(m.poll&&s.url===ojBrowser.runtime.getURL('options.html')){poll();connectWakeup();reply({});return;}
  const qojSource=m.oj==='qoj'&&s.url?.startsWith('https://qoj.ac/');
  const nowcoderSource=m.oj==='nowcoder'&&s.tab&&s.url?.startsWith('https://ac.nowcoder.com/');
  if((!qojSource&&!nowcoderSource&&!s.url?.startsWith('https://codeforces.com/'))||!/^27121:[a-f0-9]{48}$/.test(m.key))return;
  (async()=>{
    if(openedSubmissions.get(m.key)?.failed)throw Error('网页加载超时，任务已停止');
    const watch=!qojSource&&cfPageWatches.get(m.key);
    if(watch&&Number.isInteger(s.tab?.id)){
      if(watch.tabId!==undefined&&watch.tabId!==s.tab.id)throw Error('提交任务与网页标签不匹配');
      watch.tabId=s.tab.id;
    }
    if(nowcoderSource&&m.editor){
      if(!['account','prepare','submit','progress'].includes(m.editor)||m.job?.key!==m.key||nowcoderTarget(s.url).url!==nowcoderTarget(m.job.contest+m.job.problem).url)throw Error('牛客编辑器任务与当前页面不匹配。');
      return {data:await nowcoderScript(s.tab.id,nowcoderEditorAction,[m.editor,m.job],'MAIN')};
    }
    if(m.cfPage){
      if(watch&&m.cfPage==='ready')stopCfPageRetry(watch);
      if(watch&&m.cfPage==='loading')watchCfPage(watch,m.path);
      return {data:{}};
    }
    if(watch&&m.attention)stopCfPageRetry(watch);
    if(m.attention&&s.tab){await ojBrowser.tabs.update(s.tab.id,{active:true});await ojBrowser.windows.update(s.tab.windowId,{focused:true});}
    const [,token]=m.key.split(':');
    const key=trackingKey(m.key),session=ojBrowser.storage.session;
    const route=session?(await session.get(key))[key]:null;
    const port=route?.port??taskBridgePort;
    const r=await fetch(`http://127.0.0.1:${port}/${m.result?'result':'job'}?token=${token}`,m.result?{method:'POST',body:JSON.stringify(m.result)}:{});
    if(!r.ok)throw Error('本机任务不存在或已领取');const data=await r.json();
    if(watch&&m.result?.phase==='submitting'&&!data.cancelled){watch.posting=true;if(!nowcoderSource)watchCfPage(watch,m.statusPath||watch.initial);}
    if(m.result?.final)forgetCfPage(m.key);
    if(m.result?.final&&route)void session.remove(key).catch(()=>{});
    if(m.result?.final&&m.result?.ok&&s.tab)setTimeout(()=>ojBrowser.tabs.remove(s.tab.id).catch(()=>{}),500);
    return {data};
  })().then(reply).catch(e=>reply({error:e.message}));return true;
});
