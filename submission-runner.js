'use strict';
const {fork}=require('node:child_process');
const {randomBytes}=require('node:crypto');
const {createServer}=require('node:http');
const {emitKeypressEvents}=require('node:readline');
const {createBridgeHandler,DEFAULT_BRIDGE_PORT}=require('./bridge');
const {notifyUntilReceived}=require('./wakeup');
const {recordSubmission,submissionErrorEntry,preferencesFile}=require('./preferences');
const {problemLabel,changeConsoleMode,readResult,readSubmissionId}=require('./terminal-ui');
const {contestReport}=require('./extension/verdict');

function listen(server,port){
 return new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
}
function retire(server){
 return new Promise(resolve=>{
  const force=setTimeout(()=>server.closeAllConnections(),5000);force.unref();
  server.close(()=>{clearTimeout(force);resolve();});
  server.closeIdleConnections();
 });
}

async function startSubmission({job,context,secret,token,stateFile=preferencesFile,port=DEFAULT_BRIDGE_PORT,timeout=600000},emit){
 const receipt=new AbortController();
 const deadline=Date.now()+timeout;
 let received=false,posting=false,interrupted=false,closed=false,finalizing=false,id,timer,reminder,postedAt,submittedAt,judgedSummary,language=job.language;
 let records=Promise.resolve(),independentTracking=false,released;
 const releaseSlot=()=>released??=retire(server);
 const save=result=>{
  records=records.then(()=>recordSubmission(context,result.id,result,stateFile))
   .catch(error=>emit({type:'notice',message:'提交记录保存失败：'+error.message}));
 };
 const submission=()=>({id,submittedAt,problem:problemLabel(job),file:job.fileName,language});
 const emitEvent=event=>emit({type:'event',event:{...event,submittedAt}});
 const entry=state=>({...submission(),state,verdict:state==='pending'?'pending':'UNKNOW',monitorPid:process.pid,deadline});
 const saveVerdict=(result,{rawVerdict,measurements})=>{
  id=result.id;
  submittedAt??=postedAt??Date.now();
  const {verdict,time=measurements?.time,memory=measurements?.memory,score=measurements?.score}=result;
  save({...submission(),state:'final',verdict,rawVerdict,time,memory,score,solved:contestReport(verdict,{qoj:job.oj==='qoj'}).label==='CORRECT'});
 };
 const stop=async code=>{
  if(closed)return;
  closed=true;receipt.abort();clearTimeout(timer);clearTimeout(reminder);
  await records;
  await Promise.all([releaseSlot(),retire(tracker)]);
  emit({type:'done',code});
 };
 const finish=async event=>{
  if(finalizing)return;
  finalizing=true;receipt.abort();clearTimeout(timer);clearTimeout(reminder);
  const result=event.ok&&readResult(event.message);
  if(result)saveVerdict(result,event);
  else if(judgedSummary){
   const label=job.oj==='qoj'?'最后普通测试点 checker':'最后测试点 checker';
   event={...event,ok:true,message:judgedSummary+' | '+label+'：无法得知结果'};
  }else if(id)save(entry('unknown'));
  await records;
  emitEvent(event);
  await stop(event.ok?0:1);
 };
 const handler=createBridgeHandler({secret,token,job:{...job,verdictCheckEvents:true},
  trackingPort:()=>tracker.address().port,
  onAnnounce:route=>{independentTracking=Boolean(route);},
  isCancelled:()=>!posting&&(interrupted||finalizing),
  beforeSubmit:()=>{if(finalizing||(interrupted&&!posting))return false;posting=true;postedAt??=Date.now();return true;},
  onReceive:()=>{received=true;receipt.abort();clearTimeout(reminder);emit({type:'status',message:'浏览器已领取，正在打开提交页'});},
  onEvent:event=>{
   if(finalizing||closed)return;
   if(event.phase==='verdict-check'&&!event.final){emitEvent(event);return;}
   clearTimeout(reminder);
   const compiler=/^使用(?: QOJ )?编译器[：:]\s*(.+?)。正在提交。$/.exec(event.message);
   if(compiler)language=compiler[1];
   const number=readSubmissionId(event.message)||(/^[1-9]\d*$/.test(String(event.submissionId))?String(event.submissionId):undefined);
   if(Number.isSafeInteger(event.submittedAt)&&event.submittedAt>0&&event.submittedAt<=Date.now())submittedAt=event.submittedAt;
   if(number&&number!==id){
    id=number;submittedAt??=postedAt??Date.now();save(entry('pending'));
    // Keep submissions serialized until the new run ID is known, so tabs
    // submitting to the same problem cannot claim each other's result.
    if(independentTracking)void releaseSlot();
   }
   if(event.final){void finish(event);return;}
   if(event.phase==='judged'&&job.verdictMode!=='contest'){
    const result=readResult(event.message);
    if(result&&event.message!==judgedSummary){
     judgedSummary=event.message;
     saveVerdict(result,event);
    }
   }
   emitEvent(event);
   if(event.phase==='judged')return records;
  }
 });
 const server=createServer(handler);
 const tracker=createServer((req,res)=>{
  if(/^\/(?:job|claim|result)\?/.test(req.url))return handler(req,res);
  res.writeHead(404);res.end();
 });
 await listen(tracker,0);
 try{
  await listen(server,port);
 }catch(error){
  await retire(tracker);
  if(error.code==='EADDRINUSE')throw Error('oj-helper 任务端口 '+port+' 被占用。浏览器可能还在确认另一份提交，请等网站确认提交编号后重试。');
  throw error;
 }
 emit({type:'ready',port:server.address().port});
 emit({type:'status',message:'等待浏览器领取'});
 reminder=setTimeout(()=>emit({type:'notice',message:'请确认浏览器扩展已重新加载到当前项目版本，并已配对。配对命令为 submit --pair。'}),45000);
 timer=setTimeout(()=>{
  let message='等待浏览器扩展领取任务超时。请确认浏览器已打开，并检查 oj-helper 扩展的本机连接。';
  if(posting||id)message='等待超时，结果未知。请先核对网站提交记录，避免重复提交。';
  else if(received)message='浏览器已领取任务，等待提交页面就绪超时。请检查网页加载和登录状态。';
  void finish({message,final:true,ok:false});
 },timeout);
 void notifyUntilReceived(secret,receipt.signal).catch(error=>emit({type:'notice',message:'通知浏览器失败：'+error.message}));
 return {
  async cancel(){
   if(closed||finalizing)return;
   // Use the worker's confirmed ID so an interrupt cannot race the UI update.
   if(id){
    await records;
    if(!closed&&!finalizing)emit({type:'detached',message:judgedSummary
     ?'提交成功，评测结果已记录。可用 submit status 查看。'
     :'提交成功，正在后台跟踪评测结果。可用 submit status 查看。'});
    return;
   }
   finalizing=true;
   submittedAt??=postedAt??Date.now();
   save(submissionErrorEntry(submission()));
   await stop(130);
  },
  interrupt(){
   if(closed||finalizing)return;
   interrupted=true;
   if(posting||id)return;
   receipt.abort();clearTimeout(reminder);
   if(!received){void finish({message:'提交已取消。',final:true,ok:false});return;}
   // Let an already-open form receive the cancellation before retiring its bridge.
   if(independentTracking)void releaseSlot();
   clearTimeout(timer);
   timer=setTimeout(()=>void finish({message:'提交已取消。',final:true,ok:false}),30000);
  }
 };
}

function captureWindowsInterrupt(interrupt){
 const input=process.stdin;
 if(process.platform!=='win32'||!input.isTTY)return ()=>{};
 const wasRaw=input.isRaw,wasFlowing=input.readableFlowing;
 const onKey=(_text,key)=>{if(key?.ctrl&&key.name==='c')interrupt();};
 // Read Ctrl+C in Node before cmd.exe can ask to terminate the batch file.
 changeConsoleMode(input,()=>input.setRawMode(true));
 if(!input.isRaw)return ()=>{};
 emitKeypressEvents(input);
 input.on('keypress',onKey);
 input.resume();
 return ()=>{
  input.off('keypress',onKey);
  if(!wasFlowing)input.pause();
  changeConsoleMode(input,()=>input.setRawMode(wasRaw));
 };
}

function runSubmission(options,view){
 return new Promise((resolve,reject)=>{
  const monitor=fork(__filename,[],{detached:true,windowsHide:true,stdio:['ignore','ignore','ignore','ipc']});
  let ended=false,cancelling=false;
  const release=()=>{restoreInput();view.close?.();process.removeListener('SIGINT',interrupt);if(monitor.connected)monitor.disconnect();monitor.unref();};
  const interrupt=()=>{
   if(ended||cancelling)return;
   cancelling=true;
   view.close?.();
   monitor.send({type:'cancel'},error=>{
    if(error&&!ended){ended=true;release();reject(error);}
   });
  };
  const restoreInput=captureWindowsInterrupt(interrupt);
  process.on('SIGINT',interrupt);
  monitor.on('error',error=>{if(ended)return;ended=true;release();reject(error);});
  monitor.on('exit',code=>{
   if(ended)return;
   ended=true;release();reject(Error('后台评测进程意外退出（'+code+'），请使用 submit status 查看记录。'));
  });
  monitor.on('message',message=>{
   if(ended)return;
   if(message.type==='event'&&!cancelling)view.event(message.event);
   if(['notice','failure'].includes(message.type)||message.type==='status'&&!cancelling)view[message.type](message.message);
   if(message.type==='detached')view.notice(message.message);
   if(message.type==='done'||message.type==='detached'){ended=true;release();resolve(cancelling?130:message.code);}
  });
  view.status('Connecting');
  monitor.send({type:'start',...options,token:randomBytes(24).toString('hex')},error=>{
   if(error&&!ended){ended=true;release();reject(error);}
  });
 });
}

if(require.main===module){
 let runner,disconnected=false;
 const emit=message=>{
  if(process.connected)process.send(message,()=>{});
  if(message.type==='done'&&process.connected)process.disconnect();
 };
 process.on('disconnect',()=>{disconnected=true;runner?.interrupt();});
 process.once('message',async options=>{
  let cancelled=false;
  process.on('message',message=>{if(message.type==='cancel'){cancelled=true;void runner?.cancel();}});
  try{
   runner=await startSubmission(options,emit);
   if(cancelled)void runner.cancel();
   else if(disconnected)runner.interrupt();
  }
  catch(error){emit({type:'failure',message:error.message});emit({type:'done',code:1});}
 });
}
module.exports={startSubmission,runSubmission};
