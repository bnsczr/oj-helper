const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const {parseHTML}=require('linkedom');
const {nowcoderTarget,nowcoderDashboard,nowcoderRun}=require('./extension/nowcoder');
const {createNowcoderFiles}=require('./nowcoder-files');
const {readPreferences,updatePreferences,selectOj,profileFor,submissionStatusContext,recordSubmission,recoverContestSubmissions}=require('./preferences');
const {handle}=require('./native-host');
const {validateStandings,renderStandings}=require('./standings-report');
const code=name=>fs.readFileSync(path.join(__dirname,'extension',name+'.js'),'utf8');
const plain=value=>JSON.parse(JSON.stringify(value));
const url='https://ac.nowcoder.com/acm/contest/142560';
function fixture(){const directory=fs.mkdtempSync(path.join(os.tmpdir(),'oj-nowcoder-'));return {directory,stateFile:path.join(directory,'state.json'),cleanup:()=>fs.rmSync(directory,{recursive:true,force:true})};}
function page(html,source=url+'/A',extra={}){
 const {document,window}=parseHTML(html);
 const context=vm.createContext({document,window,location:new URL(source),URL,Date,...extra});
 for(const name of ['nowcoder','nowcoder-page'])vm.runInContext(code(name),context);
 return {document,context,run:source=>vm.runInContext(source,context)};
}
const problem={url:url+'/A',index:'A',statement:'# A\n\n完整题面',samples:[{input:'1\n',output:'2\n'}]};

test('牛客 URL 和命令行模式严格校验，NC 别名与三站偏好隔离',async()=>{
 for(const value of ['142560A','142560/A',url+'/A#note'])assert.equal(nowcoderTarget(value).url,url+'/A');
 assert.equal(nowcoderDashboard(url+'#question').contest,'142560');
 for(const value of ['https://evil.test/acm/contest/142560/A','https://ac.nowcoder.com.evil.test/acm/contest/142560/A','https://u@ac.nowcoder.com/acm/contest/142560/A','https://ac.nowcoder.com/acm/problem/323979'])assert.throws(()=>nowcoderTarget(value));
 const f=fixture();try{
  updatePreferences({defaultProblem:'1A',qoj:{defaultProblem:'123'}},f.stateFile);
  assert.equal((await selectOj('NC',f.stateFile)).id,'nowcoder');
  await createNowcoderFiles({action:'nowcoder-create',directory:f.directory,problem},f.stateFile);
  const state=readPreferences(f.stateFile);assert.equal(state.defaultProblem,'1A');assert.equal(state.qoj.defaultProblem,'123');assert.equal(state.nowcoder.defaultProblem,url+'/A');
 }finally{f.cleanup();}
});

test('真实 142560A HTML 导出完整题面、公式与样例，描述中的 PRE 不误当代码块',()=>{
 const p=page(fs.readFileSync(path.join(__dirname,'test-support/nowcoder/problem-142560A.html'),'utf8'));
 const result=p.run('readNowcoderProblem()').problem;
 assert.match(result.statement,/Amber Flower/);assert.match(result.statement,/输入描述/);assert.match(result.statement,/输出描述/);
 assert.match(result.statement,/\$a,b,c\$/);assert.match(result.statement,/\$T\\left\(1\\leq T\\leq 10\^4\\right\)\$/);
 assert.doesNotMatch(result.statement,/\/equation\?|data-clipboard|复制|<textarea/);
 assert.deepEqual(plain(result.samples),[{input:'5\n0 0 0\n0 6 5\n1 1 2\n0 1 2\n6 4 2',output:'0\n1\n-1\n6\n2'}]);
 assert.equal(result.statement.split('```text').length-1,2);
 assert.equal(p.run('readNowcoderProblem(document,"'+url+'/B")').waiting,true,'导航期间不能把 A 题题面保存到 B');
});

test('牛客先建立映射和状态栏，比赛模式不建源码；正常模式晚到题面不会覆盖已修改源码',async()=>{
 const f=fixture();try{
  updatePreferences({verdictMode:'contest'},f.stateFile);
  const result=await createNowcoderFiles({action:'nowcoder-create-dashboard',directory:f.directory,url,problems:[{url:url+'/A',index:'A'},{url:url+'/B',index:'B'}]},f.stateFile,{importId:'contest',startedAt:Date.now()-60000});
  assert.equal(result.mappingOnly,true);assert.equal(fs.existsSync(path.join(f.directory,'A.cpp')),false);
  const state=readPreferences(f.stateFile);assert.equal(state.activeOj,'nowcoder');assert.equal(state.nowcoder.contestBoard.problems.length,2);
  const context=submissionStatusContext(state,nowcoderTarget('142560A'));
  await recordSubmission(context,'101',{id:'101',state:'final',verdict:'Compilation error',rawVerdict:'Compilation error',solved:false,submittedAt:Date.now()},f.stateFile);
  await recordSubmission(context,'102',{id:'102',state:'final',verdict:'Accepted',solved:true,submittedAt:Date.now()},f.stateFile);
  assert.equal(readPreferences(f.stateFile).nowcoder.contestBoard.problems[0].penaltyMinutes,1);
  updatePreferences({verdictMode:'normal'},f.stateFile);
  await createNowcoderFiles({action:'nowcoder-create',directory:f.directory,problem},f.stateFile,{importId:'early'});
  fs.writeFileSync(path.join(f.directory,'A.cpp'),'// user code');
  const finished=await createNowcoderFiles({action:'nowcoder-create',directory:f.directory,problem},f.stateFile,{finishId:'early'});
  assert.equal(fs.readFileSync(path.join(f.directory,'A.cpp'),'utf8'),'// user code');assert.match(finished.warnings.join(''),/保留现有源码/);
 }finally{f.cleanup();}
});

test('牛客本机导入沿用模板、open s 和自动打开设置，迟到的旧导入被拒绝',async()=>{
 const f=fixture();try{
  const secretFile=path.join(f.directory,'secret');fs.writeFileSync(secretFile,'paired');
  const options={secretFile,stateFile:f.stateFile,openEditor:async()=>{}},common={secret:'paired',oj:'nowcoder',directory:f.directory,url:url+'/A',openAfterAdd:{problemCpp:false,problemStatement:true}};
  const prepared=await handle({...common,action:'prepare-import',earlyMapping:true},options);assert.ok(prepared.importId);assert.equal(prepared.error,undefined);
  const created=await handle({...common,action:'nowcoder-create',finishId:prepared.importId,problem,initialContent:'// template'},options);
  assert.equal(created.error,undefined);assert.match(fs.readFileSync(created.path,'utf8'),/template[\s\S]*1[\s\S]*2/);
  assert.match(fs.readFileSync(path.join(f.directory,'statement.md'),'utf8'),/完整题面/);
  const newer=await handle({...common,action:'prepare-import',earlyMapping:true},options);
  const stale=await handle({...common,action:'nowcoder-create',finishId:prepared.importId,problem},options);
  assert.match(stale.error,/导入记录已更新/);assert.notEqual(newer.importId,prepared.importId);
 }finally{f.cleanup();}
});

test('牛客官方提交字段转换为统一结论和时间内存',()=>{
 const json=JSON.parse(fs.readFileSync(path.join(__dirname,'test-support/nowcoder/status.json'),'utf8'));
 const run=nowcoderRun(json.data.data[0]);assert.equal(run.verdict,'Accepted');assert.equal(run.state,'final');assert.equal(run.time,'2 ms');assert.equal(run.memory,'308 KB');
 for(const [text,verdict,state] of [['正在判题','正在判题','pending'],['答案错误','Wrong answer','final'],['编译错误','Compilation error','final'],['运行超时','Time limit exceeded','final'],['内存超限','Memory limit exceeded','final'],['段错误','Runtime error','final']]){
  const result=nowcoderRun({statusMessage:text});assert.equal(result.verdict,verdict);assert.equal(result.state,state);
 }
});

test('牛客赛时恢复按本场时间边界过滤，写回牛客配置且不污染 CF',async()=>{
 const f=fixture();try{
  const startedAt=Date.now()-5*60000;
  updatePreferences({defaultProblem:'1A'},f.stateFile);
  await createNowcoderFiles({action:'nowcoder-create-dashboard',directory:f.directory,url,problems:[problem]},f.stateFile,{importId:'recover',startedAt});
  await recoverContestSubmissions({oj:'nowcoder',importId:'recover',session:{startedAt,endsAt:startedAt+5*3600000,participant:'nowcoder:7:142560',submissions:[
   {id:'101',index:'A',submittedAt:startedAt+60000,state:'final',verdict:'Wrong answer',language:'C++(g++ 13)'},
   {id:'102',index:'A',submittedAt:startedAt+120000,state:'final',verdict:'Accepted',language:'C++(g++ 13)'},
   {id:'103',index:'A',submittedAt:startedAt+180000,state:'final',verdict:'Wrong answer'}
  ]}},f.stateFile);
  const state=readPreferences(f.stateFile);assert.equal(state.defaultProblem,'1A');assert.equal(state.contestBoard,undefined);
  assert.equal(state.nowcoder.contestBoard.problems[0].tries,2);assert.equal(state.nowcoder.contestBoard.problems[0].penaltyMinutes,22);
  assert.equal(state.submissionHistory.length,3);assert.equal(state.submissionHistory[0].problem,'Nowcoder 142560A');
  assert.equal(state.submissionHistory[1].language,'C++(g++ 13)');assert.equal(state.submissionHistory[1].sourceKind,'contest');
 }finally{f.cleanup();}
});

test('牛客编辑器复用网站提交，校验语言源码，禁止重复提交及不支持的题型',async()=>{
 const p=page('<div class="answer-module" id="editor"></div>',url+'/A');
 let source='',runs=0,selected;
 const editor={langMap:{38:{text:'C++(g++ 13)',value:'38'}},$children:[],$nextTick:async()=>{},valLangue:value=>{selected=value;},goSelfTest:()=>{},valCode:value=>value===undefined?source:(source=value),runCode:()=>{runs++;},codeSubmit:{submissionId:101}};
 p.document.querySelector('#editor').__vue__=editor;
 Object.assign(p.context.window,{pageInfo:{codeJudgeType:'0'},globalInfo:{ownerId:7},isLogin:true});
 p.context.job={...nowcoderTarget('142560A'),key:'task',language:'C++(g++ 13)',source:'int main(){}'};
 const prepared=await p.run('nowcoderEditorAction("prepare",job)');assert.equal(prepared.language,'C++(g++ 13)');assert.equal(selected,'38');
 await p.run('nowcoderEditorAction("submit",job)');assert.equal(runs,1);
 await assert.rejects(p.run('nowcoderEditorAction("submit",job)'),/已经触发提交/);
 p.context.job.key='other';source='modified';await assert.rejects(p.run('nowcoderEditorAction("submit",job)'),/发生变化/);assert.equal(runs,1);
 p.context.window.pageInfo.codeJudgeType='8';await assert.rejects(p.run('nowcoderEditorAction("prepare",job)'),/专用提交方式/);
});

test('牛客榜单读取网页当前页，校验比赛和来源，保留空字段及分页说明',()=>{
 const p=page('<title>排名</title><table><thead><tr><th>排名</th><th>总用时</th><th>A</th></tr></thead><tbody><tr><td>1</td><td>20</td><td></td></tr></tbody></table>',url+'#rank');
 const snapshot=plain(p.run('readNowcoderStandings({contest:"142560"})').snapshot);
 assert.doesNotThrow(()=>validateStandings(snapshot,{oj:'nowcoder',contest:'142560'}));
 const markdown=renderStandings(snapshot);assert.match(markdown,/Nowcoder Standings/);assert.match(markdown,/当前页/);assert.doesNotMatch(markdown,/Friends standings|Show unofficial/);
 assert.throws(()=>validateStandings({...snapshot,url:'https://evil.test/#rank'},{oj:'nowcoder',contest:'142560'}));
});

function monitor({verdictMode='normal',final='答案正确',cancelled=false,preloaded,failReads=false,secondPage=false}={}){
 let now=10000,reads=0,submits=0;const events=[],store=new Map(),requests=[];
 const key='27121:'+'a'.repeat(48),job={...nowcoderTarget('142560A'),source:'int main(){}',language:'C++(g++ 13)',verdictMode,verdictCheckEvents:true};
 if(preloaded)store.set('ojhelper-nowcoder-task',JSON.stringify({key,job,userId:'7',phase:'posting',baseline:100,postedAt:now,deadline:600000,language:job.language,problemId:323979,...preloaded}));
 const p=page('<html></html>',url+'/A#ojhelper='+key,{
  Date:{now:()=>now},AbortSignal,
  sessionStorage:{getItem:key=>store.get(key)||null,setItem:(key,value)=>store.set(key,value),removeItem:key=>store.delete(key)},
  setTimeout:(callback,ms)=>setImmediate(()=>{now+=ms;callback();}),
  chrome:{runtime:{sendMessage:async message=>{
   if(message.editor==='account')return {data:{userId:'7'}};
   if(message.editor==='prepare')return {data:{language:job.language}};
   if(message.editor==='submit'){submits++;return {data:{clicked:true}};}
   if(message.result){events.push(message.result);return {data:{cancelled:cancelled&&message.result.phase==='submitting'}};}
   return {data:job};
  }}}
 });
 p.context.nowcoderReadApi=async(route,params)=>{
  requests.push({route,...params});
  if(route.endsWith('problem-list'))return {data:[{index:'A',problemId:323979}]};
  // Reproduce the production endpoint's restriction instead of accepting
  // oversized requests in the test double.
  if(params.pageSize>20)throw Error('pageSize is too big :'+params.pageSize);
  if(secondPage&&params.page===1)return {data:Array.from({length:20},(_,index)=>({submissionId:121-index,userId:7,index:'A',problemId:323979,submitTime:11000,languageName:job.language,statusMessage:'答案正确'})),basicInfo:{pageCount:2}};
  const count=reads++;
  if(failReads&&count>0)throw Error('网页验证');
  const baseline=!preloaded&&count===0;
  return {data:[{submissionId:baseline?100:101,problemId:323979,userId:7,index:'A',submitTime:baseline?5000:10000,languageName:job.language,statusMessage:baseline?'答案正确':reads<3?'正在判题':final,time:2,memory:308}]};
 };
 return {events,store,requests,get submits(){return submits;},run:async()=>{p.run(code('verdict'));await p.run(code('nowcoder-content'));}};
}

test('牛客提交确认前不发送 Pending，确认后持续主动读取，普通模式报告 checker 不公开',async()=>{
 const p=monitor();await p.run();assert.equal(p.submits,1);
 const confirmed=p.events.findIndex(event=>event.message.startsWith('提交编号：101'));
 const pending=p.events.findIndex(event=>event.message.startsWith('评测：'));
 assert.ok(confirmed>=0&&pending>confirmed);
 assert.equal(p.events.at(-1).ok,true);assert.equal(p.events.at(-1).rawVerdict,'Accepted');
 assert.match(p.events.at(-1).message,/Accepted.*2 ms.*308 KB.*checker：牛客未公开/);
 assert.equal(p.events.filter(event=>event.phase==='verdict-check').length,2);
 assert.equal(p.store.size,0);
 assert.ok(p.requests.filter(request=>request.route.endsWith('status-list')).every(request=>request.pageSize===20));
});

test('牛客已确认的提交移到第二页后仍能取得结果，不误关联更晚提交或再次提交',async()=>{
 const p=monitor({preloaded:{id:'101',submittedAt:10000},secondPage:true});await p.run();
 assert.equal(p.submits,0);assert.equal(p.events.at(-1).ok,true);assert.match(p.events.at(-1).message,/^提交 101：Accepted/);
 const pages=p.requests.filter(request=>request.route.endsWith('status-list')).map(request=>request.page);
 assert.deepEqual(pages,[1,2,1,2,1,2]);assert.equal(p.store.size,0);
});

test('牛客比赛模式隐藏评测详情，恢复已发出任务不重复提交，CE 不读取 checker',async()=>{
 for(const options of [{verdictMode:'contest',final:'答案错误'},{preloaded:{},final:'编译错误'}]){
  const p=monitor(options);await p.run();assert.equal(p.events.at(-1).ok,true);
  if(options.verdictMode==='contest'){
   assert.equal(p.events.at(-1).message,'提交 101：WRONG-ANSWER');assert.doesNotMatch(p.events.map(event=>event.message).join('\n'),/checker|2 ms|308 KB/);
  }else{assert.equal(p.submits,0);assert.match(p.events.at(-1).message,/Compilation error/);assert.doesNotMatch(p.events.at(-1).message,/checker/);}
 }
});

test('牛客取消在调用网页提交前生效；已确认提交后读取失败保留编号并报告异常',async()=>{
 const cancelled=monitor({cancelled:true});await cancelled.run();assert.equal(cancelled.submits,0);assert.equal(cancelled.store.size,0);
 const failed=monitor({preloaded:{id:'101',submittedAt:10000},failReads:true});await failed.run();assert.equal(failed.submits,0);
 assert.equal(failed.events.at(-1).ok,false);assert.equal(failed.events.at(-1).submissionId,'101');assert.match(failed.events.at(-1).message,/网页验证/);
});
