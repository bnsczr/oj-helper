var ojBrowser=globalThis.browser??globalThis.chrome;
(async()=>{
 if(location.origin!=='https://ac.nowcoder.com')return;
 const stored=sessionStorage.getItem('ojhelper-nowcoder-task');
 const hash=/^#ojhelper=(27121:[a-f0-9]{48})$/.exec(location.hash);
 if(!hash&&!stored)return;
 let task;try{task=stored?JSON.parse(stored):null;}catch{return;}
 const key=hash?.[1]||task?.key;if(!/^27121:[a-f0-9]{48}$/.test(key||''))return;
 const send=async data=>{const reply=await ojBrowser.runtime.sendMessage({oj:'nowcoder',key,...data});if(reply?.error)throw Error(reply.error);if(!reply)throw Error('牛客浏览器后台未响应。');return reply.data;};
 const say=(message,extra={})=>send({result:{message,...extra}});
 const save=()=>sessionStorage.setItem('ojhelper-nowcoder-task',JSON.stringify(task));
 const finish=async(message,ok,rawVerdict,measurements)=>{
  sessionStorage.removeItem('ojhelper-nowcoder-task');
  await say(message,{final:true,ok,submissionId:task?.id,submittedAt:task?.submittedAt,rawVerdict,measurements});
 };
 const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const editor=action=>send({editor:action,job:{...task.job,key}});
 try{
  if(!task||task.key!==key){const job=await send({});if(job.cancelled)return;task={key,job,phase:'prepare',deadline:Date.now()+600000};save();}
  nowcoderTarget(location.href);
  const account=await editor('account');
  if(!account?.userId)throw Error('牛客尚未登录，请在浏览器登录后重新提交。');
  if(account.info?.isTeamSignUp)throw Error('牛客团队参赛记录的账号归属不同，暂不支持自动提交，请使用网页提交。');
  task.userId=account.userId;
  const records=async()=>{
   const runs=[];let page=1,total=1;
   do{
    // The status endpoint rejects pageSize=100; the website uses 20.
    const data=await nowcoderReadApi('/acm-heavy/acm/contest/status-list',{id:task.job.contest,page,pageSize:20,onlyMyStatusFilter:'true',problemIdFilter:task.problemId});
    if(!Array.isArray(data.data))throw Error('牛客提交列表格式无效。');
    runs.push(...data.data.map(nowcoderRun).filter(run=>run.userId===task.userId&&run.index===task.job.problem));
    // The first page supplies the baseline and newest candidate. Once a run
    // is confirmed, follow pagination if newer submissions push it off page 1.
    if(!task.id||runs.some(run=>run.id===String(task.id)))break;
    total=Number(data.basicInfo?.pageCount)||1;
    if(total>1000)throw Error('牛客提交记录分页超过限制，请核对网站记录。');
   }while(++page<=total);
   return runs;
  };
  if(task.phase==='prepare'){
   const listed=await nowcoderReadApi('/acm/contest/problem-list',{id:task.job.contest,page:1,pageSize:100});
   const problem=listed.data?.find(item=>item.index===task.job.problem);if(!problem)throw Error('牛客题目未开放或不属于当前比赛。');
   task.problemId=problem.problemId;
   task.baseline=Math.max(0,...(await records()).map(run=>Number(run.id)));
   const deadline=Date.now()+30000;let ready;
   while(Date.now()<deadline){ready=await editor('prepare');if(!ready?.waiting)break;await sleep(500);}
   if(!ready||ready.waiting)throw Error('牛客编辑器在 30 秒内未就绪；该编辑器版本暂无法自动提交。');
   task.language=ready.language;
   await send({cfPage:'ready'});
   const reply=await say('使用编译器：'+task.language+'。正在提交。',{phase:'submitting'});
   if(reply.cancelled){sessionStorage.removeItem('ojhelper-nowcoder-task');return;}
   task.phase='posting';task.postedAt=Date.now();save();
   await editor('submit');
  }
  let previous,errors=0;
  while(Date.now()<task.deadline){
   let runs;
   try{runs=await records();errors=0;}catch(error){
    if(++errors>=3)throw error;
    await sleep(2000);continue;
   }
   if(task.job.verdictCheckEvents)await say('已查询评测状态',{phase:'verdict-check'}).catch(()=>{});
   const candidates=runs.filter(run=>Number(run.id)>task.baseline&&run.submittedAt>=task.postedAt-5000&&(!task.id||run.id===task.id));
   if(!task.id&&candidates.length>1)throw Error('牛客同题出现多条新提交，无法唯一确认本次编号；请核对网站记录。');
   const run=candidates[0];
   if(run){
    if(!task.id){
     const requested=task.language.toLowerCase().replace(/\s/g,'');
     if(!run.language?.toLowerCase().replace(/\s/g,'').includes(requested)&&!requested.includes(run.language?.toLowerCase().replace(/\s/g,'')))throw Error('牛客新提交的编译器不匹配，未关联该记录。');
     task.id=run.id;task.submittedAt=run.submittedAt;save();
     await say('提交编号：'+run.id+'（已核对账号、题号、编译器及新编号）。',{submittedAt:run.submittedAt});
    }
    if(run.state==='final'){
     const report=task.job.verdictMode==='contest'?contestReport(run.verdict).label:run.verdict;
     const details=[run.time,run.memory,run.score===undefined?null:'分数：'+run.score].filter(Boolean);
     const summary='提交 '+run.id+'：'+report+(task.job.verdictMode==='contest'||!details.length?'':' | '+details.join(' | '));
     // Nowcoder does not expose the checker transcript in its contest status API.
     if(task.job.verdictMode!=='contest'&&shouldReadChecker(run.verdict)){
      await finish(summary+' | 最后测试点 checker：牛客未公开 checker 内容，无法得知。',true,run.verdict,run);
     }else await finish(summary,true,run.verdict,run);
     return;
    }
    const progress=task.job.verdictMode==='contest'?'pending':'评测：'+(run.verdict||'Judging');
    if(progress!==previous){previous=progress;await say(progress);}
   }else if(Date.now()-task.postedAt>30000)throw Error('牛客在 30 秒内未确认新提交编号；提交可能已发出，请先核对网站记录，避免重复提交。');
   await sleep(Date.now()-task.postedAt<30000?1500:3000);
  }
  throw Error('牛客评测等待超时，请使用 submit status 并核对网页记录。');
 }catch(error){await finish(error.message,false).catch(()=>{});}
})();
