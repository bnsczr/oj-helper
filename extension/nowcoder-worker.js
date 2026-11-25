var ojBrowser=globalThis.browser??globalThis.chrome;
async function nowcoderExecute(options,timeout=5000){
 let timer;
 try{return await Promise.race([ojBrowser.scripting.executeScript(options),new Promise((resolve,reject)=>{timer=setTimeout(()=>reject(Error('牛客页面脚本响应超时；请核对网站记录后重试。')),timeout);})]);}
 finally{clearTimeout(timer);}
}
async function nowcoderScript(tabId,func,args=[],world,timeout){
 const results=await nowcoderExecute({target:{tabId},func,args,...(world?{world}:{})},timeout);
 return results[0]?.result;
}
async function nowcoderApi(tabId,path,params){return nowcoderScript(tabId,nowcoderReadApi,[path,params],undefined,12000);}
async function nowcoderReadTab(tabId,func,args=[]){
 const deadline=Date.now()+30000;let nextRetry=Date.now()+10000,lastError;
 while(Date.now()<deadline){
  try{
   await nowcoderExecute({target:{tabId},files:['nowcoder.js','nowcoder-page.js']},Math.min(5000,deadline-Date.now()));
   const result=await nowcoderScript(tabId,func,args,undefined,Math.max(1,Math.min(5000,deadline-Date.now())));
   if(result&&!result.waiting)return result;
  }catch(error){lastError=error;}
  if(Date.now()>=deadline)break;
  if(Date.now()>=nextRetry){nextRetry+=10000;await ojBrowser.tabs.reload(tabId).catch(()=>{});}
  await new Promise(resolve=>setTimeout(resolve,Math.min(500,deadline-Date.now())));
 }
 throw Error('牛客页面在 30 秒内未正常加载（已尝试刷新）。请检查网络、登录或比赛权限。'+(lastError?' '+lastError.message:''));
}
async function recoverNowcoderSession(tabId,dashboard,items,info,account){
 const startedAt=Number(info.startTime),endsAt=Number(info.endTime),userId=account?.userId;
 if(!userId||!info.isSignUp||!Number.isSafeInteger(startedAt)||!Number.isSafeInteger(endsAt)||Date.now()<startedAt||Date.now()>=endsAt)return null;
 if(info.isTeamSignUp)throw Error('团队参赛记录暂不支持自动恢复，请使用个人参赛场次。');
 const submissions=[],indices=new Set(items.map(item=>item.index));
 let page=1,total=1;
 do{
  const data=await nowcoderApi(tabId,'/acm-heavy/acm/contest/status-list',{id:dashboard.contest,page,pageSize:20,onlyMyStatusFilter:'true',contestTypeList:'contest'});
  const records=data.data;
  if(!Array.isArray(records))throw Error('牛客赛时提交列表格式无效。');
  for(const record of records){const run=nowcoderRun(record);
   if(run.userId===userId&&indices.has(run.index)&&run.submittedAt>=startedAt&&run.submittedAt<endsAt)submissions.push(run);
  }
  total=Number(data.basicInfo?.pageCount)||1;
  if(total>1000)throw Error('牛客赛时记录分页超过限制，未恢复部分数据。');
  if(page>=total)break;
  await new Promise(resolve=>setTimeout(resolve,350));
 }while(++page<=total&&page<=1000);
 if(page<total)throw Error('牛客赛时记录分页超过限制，未恢复部分数据。');
 return {startedAt,endsAt,participant:'nowcoder:'+userId+':'+dashboard.contest,submissions};
}
async function nowcoderAddFromTab(tabId,url,startedAt){
 const dashboard=nowcoderDashboard(url),single=dashboard?null:nowcoderTarget(url);
 const settings=await ojBrowser.storage.local.get(['bridgeSecret','directory','initialContent','openAfterAdd']);
 if(!settings.bridgeSecret)throw Error('尚未配对，请在扩展设置中保存配对码。');
 if(!settings.directory?.trim())throw Error('尚未设置保存目录。');
 const common={oj:'nowcoder',secret:settings.bridgeSecret,directory:settings.directory,url:dashboard?.url||single.url};
 let items;
 if(dashboard){
  items=[];let page=1,total=1;
  do{const data=await nowcoderApi(tabId,'/acm/contest/problem-list',{id:dashboard.contest,page,pageSize:100});
   if(!Array.isArray(data.data))throw Error('牛客题目列表格式无效。');
   for(const item of data.data){const target=nowcoderTarget(dashboard.contest+item.index);items.push({...target,index:target.problem,title:item.title});}
   total=Number(data.basicInfo?.pageCount)||1;
  }while(++page<=total&&page<=100);
  if(!items.length||page<=total)throw Error('牛客比赛题目列表未读取完整。');
 }else items=[{...single,index:single.problem}];
 const mapping=await importNative({...common,action:'prepare-import',earlyMapping:true,openAfterAdd:settings.openAfterAdd,...(dashboard?{problems:items,startedAt}:{})});
 notifyImportProgress(tabId,'提交映射和 status 已更新，正在读取题面…');
 if(dashboard&&mapping.importId){
  try{
   const info=await nowcoderApi(tabId,'/acm/contest/contest-info',{id:dashboard.contest});
   const account=await nowcoderScript(tabId,nowcoderEditorAction,['account'], 'MAIN');
   const session=await recoverNowcoderSession(tabId,dashboard,items,info,account);
   if(session){const {restored}=await importNative({...common,action:'recover-contest-submissions',importId:mapping.importId,session});mapping.sessionReport='已恢复 '+restored+' 条牛客赛时提交，并同步比赛起点。';}
  }catch(error){mapping.sessionReport='牛客赛时记录恢复失败：'+error.message;}
 }
 let reader;const read=[],missing=[],problems=[];
 try{
  for(const item of items){
   try{
    let pageId=tabId;
    if(dashboard){if(reader)await ojBrowser.tabs.update(reader.id,{url:item.url});else reader=await ojBrowser.tabs.create({active:false,url:item.url});pageId=reader.id;}
    const page=await nowcoderReadTab(pageId,value=>readNowcoderProblem(document,value),[item.url]);
    const problem={...page.problem,index:item.index};
    if(problem.pdfUrl){
     const result=await nowcoderScript(pageId,async value=>{
      const url=new URL(value);if(url.protocol!=='https:'||!/(?:^|\.)nowcoder\.com$/.test(url.hostname))throw Error('牛客 PDF 来源不支持。');
      const response=await fetch(url.href,{credentials:'include',signal:AbortSignal.timeout(15000)});
      if(!response.ok||!/^application\/pdf/i.test(response.headers.get('content-type')||''))throw Error('牛客 PDF 响应无效。');
      if(Number(response.headers.get('content-length'))>16*1024*1024)throw Error('PDF 超过 16 MiB。');
      const bytes=new Uint8Array(await response.arrayBuffer());if(bytes.length>16*1024*1024)throw Error('PDF 超过 16 MiB。');
      let binary='';for(let i=0;i<bytes.length;i+=32768)binary+=String.fromCharCode(...bytes.subarray(i,i+32768));
      return {url:url.href,base64:btoa(binary)};
     },[problem.pdfUrl]);
     const converted=await importNative({...common,action:'pdf-statement',...result});
     if(!converted.complete)throw Error('PDF 没有可提取的文字，请查看原件。');
     problem.statement='# '+item.index+'. '+problem.title+'\n\n'+converted.statement;problem.samples=converted.samples;
    }
    problems.push(problem);read.push(item.index);
   }catch(error){missing.push(item.index+'（'+error.message+'）');if(!mapping.mappingOnly)break;}
  }
 }finally{if(reader?.id)await ojBrowser.tabs.remove(reader.id).catch(()=>{});}
 if(mapping.mappingOnly||missing.length){
  const statement=problems.length?items.map(item=>problems.find(problem=>problem.index===item.index)?.statement||'## '+item.index+'\n\n[题面未读取]('+item.url+')').join('\n\n---\n\n'):null;
  return {...await completeMappedImport(mapping,common,read,missing,statement),sessionReport:mapping.sessionReport};
 }
 const result=await importNative({...common,action:dashboard?'nowcoder-create-dashboard':'nowcoder-create',...(dashboard?{problems}:{problem:problems[0]}),initialContent:settings.initialContent,openAfterAdd:settings.openAfterAdd||{},finishId:mapping.importId});
 return {...result,sessionReport:mapping.sessionReport,statementRead:read};
}
async function openNowcoderStandingsTab(task){
 const tab=await ojBrowser.tabs.create({active:true,url:'https://ac.nowcoder.com/acm/contest/'+task.contest+'#rank'});
 return (await nowcoderReadTab(tab.id,readNowcoderStandings,[{contest:task.contest}])).snapshot;
}
function nowcoderAdditionSummary(data){
 return '更新完成'+importSummary(data)+(data.warnings?.length?'\n'+data.warnings.join('\n'):'')+autoOpenSummary(data);
}
