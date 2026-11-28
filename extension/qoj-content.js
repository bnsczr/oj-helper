var ojBrowser=globalThis.browser??globalThis.chrome;
(async()=>{
 if(location.origin!=='https://qoj.ac')return;
 const match=/^#qojhelper=(27121:[a-f0-9]{48})$/.exec(location.hash);
 if(match){sessionStorage.setItem('ojhelper-qoj-key',match[1]);history.replaceState(null,'',location.pathname+location.search);}
 const key=sessionStorage.getItem('ojhelper-qoj-key');if(!key)return;
 const send=message=>ojBrowser.runtime.sendMessage({key,oj:'qoj',...message});
 const reportCheck=()=>send({result:{message:'已查询评测状态',phase:'verdict-check'}}).catch(()=>{});
 const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const listRefreshIntervals=[1500,2500,5000];
 const progressPollIntervals=[1000,2000,3000];
 const banner=document.createElement('div');banner.style='position:fixed;top:0;left:0;z-index:2147483647;background:#fff3cd;color:#111;padding:12px;white-space:pre-wrap';document.documentElement.append(banner);
 let confirmedId,submittedAt;
 const save=(key,value)=>sessionStorage.setItem(key,JSON.stringify(value));
 const say=async(message,extra={})=>{banner.textContent=message;const reply=await send({result:{message,...extra}});if(reply?.error)throw Error(reply.error);if(reply?.data?.cancelled)throw Error('提交已取消');};
 async function finish(message,ok,rawVerdict,measurements){for(const name of ['ojhelper-qoj-key','ojhelper-qoj-draft','ojhelper-qoj-pending'])sessionStorage.removeItem(name);await say(message,{final:true,ok,submissionId:confirmedId,submittedAt,rawVerdict,measurements});}
 let attention=false;
 async function waitFor(read,deadline){
  while(Date.now()<deadline){
   if(qojBlocked(document)){if(!attention){attention=true;await send({attention:true,result:{message:'QOJ 页面需要登录或网页验证，请在浏览器完成。'}});}}
   else{const result=read();if(result)return result;}
   await sleep(500);
  }
  throw Error('QOJ 页面等待超时，请核对网站记录后重试。');
 }
 const compact=value=>String(value||'').replace(/\s+/g,'').toLowerCase();
 function sameTarget(record,job){return record.id>job.baseline&&record.problem===job.problem&&record.handle?.toLowerCase()===job.handle.toLowerCase()&&(!job.contest||record.contest===job.contest)&&(!job.id||record.id===job.id);}
 async function queryProgress(job,now,refreshAt){
  job.nextProgressAt=now+verdictRefreshInterval(job.postedAt,now,progressPollIntervals);save('ojhelper-qoj-pending',job);
  try{
   // This is QOJ's own per-account progress endpoint, also used by uoj.js.
   // Do not revisit the submission detail page or derive a test number from time.
   const url=new URL('/submission-status-details',location.origin);url.searchParams.append('get[]',String(job.id));
   const timeout=Math.min(1800,refreshAt-now);
   const response=await fetch(url.href,{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(timeout)});
   if([401,403,429].includes(response.status)||/text\/html/i.test(response.headers.get('content-type')||'')){
    job.progressDisabled=true;delete job.progressText;save('ojhelper-qoj-pending',job);
    return {unavailable:true};
   }
   if(!response.ok)return null;
   const data=await response.json();
   if(!Array.isArray(data)||data.length!==1||typeof data[0]?.html!=='string')return null;
   return {text:qojProgressText(data[0].html),judged:data[0].judged===true};
  }catch{return null;}
 }
 async function finishChecker(job){
  const verdict=job.resultVerdict??job.resultSummary.replace(/^提交 QOJ #\d+[：:]\s*/,'').split(' | ')[0];
  if(!shouldReadChecker(verdict)){await finish(job.resultSummary,true,verdict,job.resultMeasurements);return;}
  let detail,reason='当前权限或页面未提供普通 Test 的 checker';
  // The verdict was already reported from the list. Visit the detail page once
  // for checker only; never refresh it or wait for judgement there.
  const deadline=Math.min(job.deadline,job.checkerDeadline);
  while(Date.now()<deadline){
   if(qojBlocked(document)){reason='提交详情需要登录或网页验证';break;}
   if(location.pathname.replace(/\/$/,'')!=='/submission/'+job.id){reason='未能打开对应提交详情';break;}
   const {record}=readQojJudgement(document,{includeChecker:false});
   if(record){
    if(!sameTarget(record,job)||record.language&&compact(record.language)!==compact(job.selectedLanguage)){reason='提交详情与本次任务不匹配';break;}
    if(qojFinalVerdict(record)){if(shouldReadChecker(record.verdict))detail=readQojJudgement(document);break;}
   }
   await sleep(500);
  }
  await finish(job.resultSummary+' | 最后普通测试点'+(detail?.test?' '+detail.test:'')+' checker：'+(detail?.checker||'无法得知结果（'+reason+'）'),true,job.resultVerdict,job.resultMeasurements);
 }
 async function monitor(job){
  confirmedId=job.id;
  submittedAt=job.postedAt;
  const contestMode=job.verdictMode==='contest';
  const submissions='https://qoj.ac/'+(job.contest?'contest/'+job.contest+'/':'')+'submissions';
  if(job.resultSummary&&!contestMode){await finishChecker(job);return;}
  const listOpenedAt=Date.now();
  const refreshAt=listOpenedAt+verdictRefreshInterval(job.postedAt,listOpenedAt,listRefreshIntervals);
  let checkedList=false;
  while(Date.now()<job.deadline){
   await waitFor(()=>true,job.deadline);
   const form=document.querySelector('#form-answer');
   if(form){
    const errors=Array.from(form.querySelectorAll('.text-danger,.has-error .help-block,.error')).map(node=>node.textContent.trim()).filter(Boolean).join('；');
    if(errors){await finish('QOJ 未接受提交：'+errors,false);return;}
    if(Date.now()-job.postedAt<15000){await sleep(500);continue;}
   }
   if(location.pathname.replace(/\/$/,'')!==new URL(submissions).pathname){
    save('ojhelper-qoj-pending',job);location.replace(submissions);return;
   }
   const candidates=qojSubmissionRows(document).filter(record=>sameTarget(record,job));
   if(!checkedList&&job.verdictCheckEvents){checkedList=true;await reportCheck();}
   if(candidates.length>1&&!job.id)throw Error('QOJ 出现多条同题新提交，无法唯一关联本次结果');
   const record=candidates[0];
   if(record){
     // Contest submission lists may omit Language. The selected form option is
     // already fixed; also verify the list's language whenever it is available.
     if(record.language&&compact(record.language)!==compact(job.selectedLanguage))throw Error('QOJ 提交编译器与所选语言不匹配');
     if(!job.id){job.id=record.id;confirmedId=job.id;save('ojhelper-qoj-pending',job);await say('QOJ 提交编号：'+job.id+'（已核对账号、题号'+(record.language?'、编译器':'')+'及新编号）。',{submittedAt});}
     const judged=qojFinalVerdict(record);
     let progress=record.verdict;
     let progressApiStopped=false;
     if(!judged&&!contestMode){
      const now=Date.now();
      if(!job.progressDisabled&&now>=(job.nextProgressAt||0)&&now<refreshAt){
       const status=await queryProgress(job,now,refreshAt);
       progressApiStopped=status?.unavailable===true;
       if(status&&!progressApiStopped&&job.verdictCheckEvents)await reportCheck();
       if(progressApiStopped)await say('QOJ 进度接口已停止轮询，后续从提交列表读取评测状态。');
       if(status?.judged){save('ojhelper-qoj-pending',job);location.replace(verdictRefreshUrl(submissions,Date.now()));return;}
       if(status?.text)job.progressText=status.text;
      }
      progress=job.progressText||record.progress||record.verdict;
     }
     // The fallback notice clears the live terminal status.
     if(progress!==job.lastVerdict||progressApiStopped){
      const first=!job.lastVerdict;
      job.lastVerdict=progress;
      if(!judged){if(!contestMode)await say('QOJ 评测：'+progress);else if(first)await say('pending');}
     }
     if(judged){
      const {verdict,time,memory}=record;
      const score=record.score==null?'':String(Number(record.score))+(record.fullScore?' / '+Number(record.fullScore):'');
      if(contestMode){await finish('提交 QOJ #'+record.id+'：'+contestReport(verdict,{qoj:true}).label,true,verdict,{time,memory,score});return;}
      const summary='提交 QOJ #'+record.id+'：'+verdict+(score!==''?' | 分数：'+score:'')+(time?' | '+time:'')+(memory?' | '+memory:'');
      if(!shouldReadChecker(verdict)){await finish(summary,true,verdict,{time,memory,score});return;}
      job.resultSummary=summary;job.resultVerdict=verdict;job.resultMeasurements={time,memory,score};
      job.checkerDeadline=Math.min(job.deadline,Date.now()+20000);save('ojhelper-qoj-pending',job);
      await say(summary,{phase:'judged',submittedAt});
      location.assign(record.url);return;
     }
   }
   const now=Date.now();
   if(now>=refreshAt){
    save('ojhelper-qoj-pending',job);
    location.replace(verdictRefreshUrl(submissions,now));return;
   }
   await sleep(Math.min(500,refreshAt-now));
  }
  await finish('QOJ 评测等待超时，结果未知。请先核对网站记录，避免重复提交。',false);
 }
 try{
  const pending=sessionStorage.getItem('ojhelper-qoj-pending');if(pending){await monitor(JSON.parse(pending));return;}
  let draft=JSON.parse(sessionStorage.getItem('ojhelper-qoj-draft')||'null');
  if(!draft){
   const deadline=Date.now()+540000;
   await say('正在读取 QOJ 当前登录账号及提交前编号。');
   await waitFor(()=>qojAccount(document)&&Array.from(document.querySelectorAll('table thead th')).some(node=>/^ID$/i.test(node.textContent.trim())),deadline);
   const reply=await send({});if(reply?.error)throw Error(reply.error);if(reply.data?.cancelled)throw Error('提交已取消');if(reply.data?.oj!=='qoj')throw Error('任务 OJ 不匹配');
   draft={...reply.data,handle:qojAccount(document),deadline,baseline:Math.max(0,...qojSubmissionRows(document).map(record=>record.id)),phase:'submit'};
   save('ojhelper-qoj-draft',draft);await say('已通过 QOJ 正常提交记录页记录提交前编号。');location.assign(draft.url);return;
  }
  await waitFor(()=>qojAccount(document)&&document.querySelector('#form-answer'),draft.deadline);
  if(qojAccount(document)?.toLowerCase()!==draft.handle.toLowerCase())throw Error('QOJ 登录账号已变化');
  const target=qojTarget(location.href);if(target.problem!==draft.problem||target.contest!==(draft.contest||null))throw Error('QOJ 提交页面题目或比赛不匹配');
  const source=qojSourceForm(document);if(source.unsupported)throw Error(source.unsupported+'；本次仅支持单文件源码题');
  const option=Array.from(source.language.options).filter(option=>!option.disabled&&option.value).find(option=>compact(option.value)===compact(draft.language)||compact(option.textContent)===compact(draft.language));
  if(!option)throw Error('QOJ 没有可用的 '+draft.language+'，请用 --lang 指定该题页面中的语言');
  source.language.value=option.value;source.language.dispatchEvent(new Event('change',{bubbles:true}));
  const tab=document.querySelector('a[href="#tab-submit-answer"]');tab?.click();
  if(source.file){
   const radio=source.form.querySelector('input[name="'+source.base+'_upload_type"][value="file"]');if(!radio)throw Error('QOJ 文件上传方式不可选');radio.click();
   const files=new DataTransfer();files.items.add(new File([draft.source],draft.fileName||'answer.cpp',{type:'text/plain'}));source.file.files=files.files;source.file.dispatchEvent(new Event('change',{bubbles:true}));
  }else if(source.editor){
   const advanced=document.querySelector('#div-'+source.base+'_editor input[type="checkbox"]');if(advanced?.checked)advanced.click();
   source.editor.value=draft.source;source.editor.dispatchEvent(new Event('input',{bubbles:true}));
  }else throw Error('未找到 QOJ 单文件源码输入控件');
  if(!source.button)throw Error('未找到 QOJ Submit 按钮');
  const job={...draft,selectedLanguage:option.value};delete job.source;
  await say('使用 QOJ 编译器：'+option.textContent.trim()+'。正在提交。',{phase:'submitting'});
  job.postedAt=Date.now();save('ojhelper-qoj-pending',job);sessionStorage.removeItem('ojhelper-qoj-draft');source.button.click();
  await sleep(1000);if(document.contains(source.form))await monitor(job);
 }catch(error){await finish('QOJ 提交过程停止：'+error.message+'。请先核对网站记录后再重试。',false).catch(()=>{});}
})();
