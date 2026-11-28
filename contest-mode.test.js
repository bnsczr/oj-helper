const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),fsp=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const {main:mode}=require('./mode'),{selectOj,resetCliState,readPreferences,ojModeFor}=require('./preferences');
const {page,submission,card}=require('./test-support/qoj-fixtures');
const {contestVerdict,isPenaltyVerdict,shouldReadChecker}=require('./extension/verdict');
const source=file=>fs.readFileSync(require.resolve('./extension/'+file),'utf8');

test('比赛模式独立于 OJ 切换，重置后恢复正常模式和 Codeforces',async()=>{
 const directory=await fsp.mkdtemp(path.join(os.tmpdir(),'oj-contest-mode-')),stateFile=path.join(directory,'preferences.json'),options={stateFile,log:()=>{}};
 try{
  assert.equal(await mode(['status'],options),'normal');assert.equal(fs.existsSync(stateFile),false);
  await mode(['contest'],options);await selectOj('qoj',stateFile);
  assert.equal(await mode(['status'],options),'contest');assert.equal(readPreferences(stateFile).activeOj,'qoj');
  await assert.rejects(mode(['invalid'],options),/用法/);assert.equal(await mode(['status'],options),'contest');
  await resetCliState(stateFile);assert.equal(await mode(['status'],options),'normal');
  assert.equal(ojModeFor(readPreferences(stateFile)).id,'cf');
 }finally{await fsp.unlink(stateFile).catch(error=>{if(error.code!=='ENOENT')throw error;});await fsp.rmdir(directory);}
});

function monitorPage(html,url,site,pendingKey,job,advance){
 const events=[],store=new Map([[site+'-key','27121:'+'a'.repeat(48)],[pendingKey,JSON.stringify(job)]]);
 const p=page(html,url,{URLSearchParams,sessionStorage:{getItem:key=>store.get(key)||null,setItem:(key,value)=>store.set(key,value),removeItem:key=>store.delete(key)},chrome:{runtime:{sendMessage:async message=>{if(message.result)events.push(message.result);return {data:{}};}}},setTimeout:callback=>setImmediate(()=>{advance(p.document);callback();})});
 p.run(source('verdict'));return {...p,events};
}

test('只有 AC 和 WA 读取 checker，其他结果及复合判定跳过',()=>{
 for(const value of ['Accepted','Wrong answer on test 9','AC ✓','WA','CORRECT','WRONG-ANSWER'])assert.equal(shouldReadChecker(value),true,value);
 for(const value of ['Compilation error','CE','TLE','TL','Runtime error','MLE','ILE','OLE','PE','Judgement failed','Pretests passed','pending','100','AC, TL','AC，WA'])assert.equal(shouldReadChecker(value),false,value);
});

test('CF 普通模式的非 AC/WA 结论立即结束，不打开或读取 checker',async()=>{
 for(const verdict of ['Time limit exceeded on test 4','Runtime error on test 2','Memory limit exceeded','Idleness limit exceeded','Compilation error','Output limit exceeded','Presentation error','Denial of judgement']){
  const html='<table><tr data-submission-id="101"><td class="status-verdict-cell">'+verdict+'</td><td class="time-consumed-cell">62 ms</td><td class="memory-consumed-cell">100 KB</td><td><a class="view-source">details</a></td></tr></table>';
  const p=monitorPage(html,'https://codeforces.com/problemset/status?my=on','cfhelper','cfhelper-pending',{id:101,verdictMode:'normal',deadline:Date.now()+5000},()=>{});
  let clicks=0,reads=0;p.document.querySelector('.view-source').click=()=>clicks++;p.context.readChecker=()=>{reads++;return 'unexpected';};
  await p.run(source('content'));
  assert.equal(clicks,0,verdict);assert.equal(reads,0,verdict);assert.equal(p.events.at(-1).ok,true,verdict);
  assert.ok(p.events.at(-1).message.includes(verdict));assert.equal(p.events.at(-1).rawVerdict,verdict);
  assert.doesNotMatch(p.events.map(event=>event.message).join('\n'),/checker/i);
  assert.ok(!p.events.some(event=>event.phase==='judged'));
 }
});

test('CF 恢复旧版 checker 等待时，非 AC/WA 的缓存结果直接结束',async()=>{
 const p=monitorPage('','https://codeforces.com/problemset/status?my=on','cfhelper','cfhelper-pending',{
  id:101,verdictMode:'normal',resultSummary:'提交 101：Compilation error | 0 ms | 0 KB',deadline:Date.now()+5000
 },()=>{});
 p.context.readChecker=()=>assert.fail('编译错误不应读取 checker');
 await p.run(source('content'));
 assert.equal(p.events.at(-1).ok,true);assert.equal(p.events.at(-1).message,'提交 101：Compilation error | 0 ms | 0 KB');
 assert.ok(!p.events.some(event=>event.phase==='judged'));
});

test('CF 比赛模式不会输出运行中的测试编号，也不打开 checker 弹窗',async()=>{
 const html='<table><tbody><tr data-submission-id="101"><td class="status-verdict-cell">Running on test 4</td><td class="time-consumed-cell">62 ms</td><td class="memory-consumed-cell">100 KB</td><td><a class="view-source">checker</a></td></tr></tbody></table>';
 const p=monitorPage(html,'https://codeforces.com/problemset/status?my=on','cfhelper','cfhelper-pending',{id:101,verdictMode:'contest',deadline:Date.now()+5000},document=>{document.querySelector('.status-verdict-cell').textContent='Wrong answer on test 9';});
 p.document.querySelector('.view-source').click=()=>assert.fail('比赛模式不应打开 checker 弹窗');p.context.readChecker=()=>assert.fail('比赛模式不应读取 checker');
 await p.run(source('content'));assert.ok(p.events.some(event=>event.message==='pending'));assert.equal(p.events.at(-1).message,'提交 101：WRONG-ANSWER');assert.equal(p.events.at(-1).final,true);
 assert.equal(p.events.at(-1).rawVerdict,'Wrong answer on test 9');
 assert.equal(p.events.at(-1).measurements.time,'62 ms');assert.equal(p.events.at(-1).measurements.memory,'100 KB');
 assert.doesNotMatch(p.events.map(event=>event.message).join('\n'),/test \d|checker|62 ms|100 KB/i);
});

test('QOJ 比赛模式保留账号、题目和语言核对，跳过普通 Test 和 Extra Test 详情',async()=>{
 const p=monitorPage(submission(101,'Running on test 4')+'<div id="details_details_accordion">'+card(9,'private-checker')+card(1,'private-extra',true)+'</div>','https://qoj.ac/contest/42/submissions','ojhelper-qoj','ojhelper-qoj-pending',{id:101,baseline:100,handle:'TestUser',contest:'42',problem:'123',selectedLanguage:'C++23',verdictMode:'contest',deadline:Date.now()+5000},document=>{document.querySelector('.uoj-score').textContent='AC，TL';});
 const query=p.document.querySelectorAll.bind(p.document);p.document.querySelectorAll=selector=>{assert.doesNotMatch(selector,/details_details_accordion/);return query(selector);};
 p.context.readQojJudgement=()=>assert.fail('比赛模式不得读取提交详情');
 await p.run(source('qoj-content'));assert.ok(p.events.some(event=>event.message==='pending'));assert.equal(p.events.at(-1).message,'提交 QOJ #101：CORRECT, TIME-LIMIT');assert.equal(p.events.at(-1).final,true);
 assert.equal(p.events.at(-1).rawVerdict,'AC，TL');
 assert.equal(p.events.at(-1).measurements.time,'12ms');assert.equal(p.events.at(-1).measurements.memory,'4096kb');
 assert.equal(p.events.at(-1).measurements.score,'100 / 100');
 assert.doesNotMatch(p.events.map(event=>event.message).join('\n'),/test \d|checker|private|12ms|4096kb/i);
});

for(const qoj of [false,true])test(`${qoj?'QOJ':'CF'} 网页进度没有自动更新时主动重开，及时回报新进度和最终结果`,async()=>{
 const site=qoj?'ojhelper-qoj':'cfhelper';
 const url=qoj?'https://qoj.ac/contest/42/submissions':'https://codeforces.com/problemset/status?my=on';
 const html=qoj?submission(101,'Running on test 1'):'<table><tr data-submission-id="101"><td class="status-verdict-cell">Running on test 1</td></tr></table>';
 const p=monitorPage(html,url,site,site+'-pending',{id:101,baseline:100,handle:'TestUser',contest:'42',problem:'123',selectedLanguage:'C++23',verdictMode:'normal',verdictCheckEvents:true,postedAt:1000,deadline:20000},()=>{});
 const selector=qoj?'.uoj-score':'.status-verdict-cell';
 const script=source(qoj?'qoj-content':'content');
 const requests=[];let now=1000;
 const details=[];p.context.location.assign=value=>details.push(value);
 p.context.Date={now:()=>now};
 p.context.setTimeout=(callback,ms)=>setImmediate(()=>{now+=ms;callback();});
 p.context.location.replace=value=>requests.push(new URL(value,url));
 await p.run(script);
 const firstRefreshAt=qoj?2500:4000;
 assert.equal(now,firstRefreshAt);assert.equal(requests.length,1);
 assert.equal(requests[0].pathname,new URL(url).pathname);
 assert.equal(requests[0].searchParams.get('ojhelper_refresh'),String(firstRefreshAt));
 if(!qoj)assert.equal(requests[0].searchParams.get('my'),'on');
 await p.run(script);
 assert.equal(requests.length,2);
 assert.equal(p.events.filter(event=>event.phase==='verdict-check').length,2);
 // The next document can report fresh progress, even if the site's live updater never fires.
 p.document.querySelector(selector).textContent='Running on test 2';
 await p.run(script);
 assert.equal(requests.length,3);
 p.document.querySelector(selector).textContent=qoj?'AC':'Accepted';
 await p.run(script);
 if(qoj){
  assert.equal(p.events.at(-1).phase,'judged');
  assert.deepEqual(details,['https://qoj.ac/submission/101']);
  p.context.location.href=details[0];await p.run(script);
 }
 assert.deepEqual(p.events.filter(event=>/评测：/.test(event.message)).map(event=>event.message),[
  (qoj?'QOJ ':'')+'评测：Running on test 1',(qoj?'QOJ ':'')+'评测：Running on test 2'
 ]);
 assert.equal(p.events.at(-1).ok,true);assert.equal(p.events.at(-1).final,true);assert.equal(requests.length,3);
});

test('CF 和 QOJ 的缩写及完整评测名称映射到相同的比赛标签',()=>{
 for(const [expected,...variants] of [
  ['correct','AC ✓','Accepted on test 1'],['wrong-answer','WA on test 9','Wrong answer on test 9'],
  ['timelimit','TLE','Time limit exceeded on pretest 4'],['run-error','RE','Runtime error on pretest 2'],
  ['compiler-error','CE','Compilation error'],['memory-limit','MLE','Memory limit exceeded on test 2'],
  ['output-limit','OLE','Output limit exceeded'],['internal-error','JF','Judgment failed'],['75 / 100','75 / 100']
 ])for(const value of variants)assert.equal(contestVerdict(value),expected,value);
 assert.equal(contestVerdict('Unrecognized verdict with details',75),'score: 75');
 assert.equal(contestVerdict('Unrecognized verdict with details'),'unknown-result');
});

test('编译失败单独判定为零罚时，保持 WA/TLE 等结果的罚时',()=>{
 for(const verdict of ['CE','Compilation error','Compile Error','COMPILATION_ERROR','compiler-error','编译错误','编译失败','CE, TIME-LIMIT','AC, CE'])assert.equal(isPenaltyVerdict(verdict),false,verdict);
 for(const verdict of ['Wrong answer','WRONG-ANSWER','WA','TL','TLE','TIME-LIMIT','RE','MLE','ILE','AC, TL'])assert.equal(isPenaltyVerdict(verdict),true,verdict);
});
