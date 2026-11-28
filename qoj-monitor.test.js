const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {page,submission}=require('./test-support/qoj-fixtures');
const code=name=>fs.readFileSync(require.resolve('./extension/'+name),'utf8');
const listRow=(id,verdict)=>submission(id,verdict).replace('<th>Language</th>','<th>File size</th><th>Submit time</th>').replace('<td>C++23</td>','<td>660b</td><td>00:01:50</td>');

function tracker(options={},network){
 let now=1000;
 const events=[],navigations=[],requests=[],timeouts=[],store=new Map([
  ['ojhelper-qoj-key','27121:'+'a'.repeat(48)],
  ['ojhelper-qoj-pending',JSON.stringify({baseline:100,handle:'TestUser',contest:'42',problem:'123',selectedLanguage:'C++23',verdictMode:'contest',postedAt:now,deadline:600000,...options})]
 ]);
 return {events,navigations,requests,timeouts,store,now:()=>now,async run(html,url='https://qoj.ac/contest/42/submissions'){
  const p=page(html,url,{
   Date:{now:()=>now},
   AbortSignal:{timeout:ms=>{timeouts.push(ms);return AbortSignal.timeout(ms);}},
   fetch:async(url,options)=>{requests.push({url,options,at:now});if(network)return network(url,options);throw Error('离线测试未提供进度');},
   sessionStorage:{getItem:key=>store.get(key)||null,setItem:(key,value)=>store.set(key,value),removeItem:key=>store.delete(key)},
   chrome:{runtime:{sendMessage:async message=>{if(message.result)events.push(message.result);return {data:{}};}}},
   setTimeout:(callback,ms)=>setImmediate(()=>{now+=ms;callback();})
  });
  for(const method of ['assign','replace'])p.context.location[method]=url=>navigations.push({method,url});
  if(!/^\/submission\//.test(new URL(url).pathname))p.context.readQojJudgement=()=>assert.fail('评测进度只能从提交列表读取');
  p.run(code('verdict'));await p.run(code('qoj-content'));
 }};
}

test('QOJ 无 Language 列时可确认提交，多次刷新列表且比赛模式不进入详情',async()=>{
 const p=tracker();
 for(let i=0;i<4;i++)await p.run(listRow(101,'Judging'));
 assert.equal(p.navigations.length,4);
 assert.ok(p.navigations.every(({method,url})=>method==='replace'&&new URL(url).pathname==='/contest/42/submissions'));
 assert.equal(p.events.filter(event=>event.message.startsWith('QOJ 提交编号：101')).length,1);
 assert.equal(p.events.filter(event=>event.message==='pending').length,1);
 assert.deepEqual(p.navigations.map(({url})=>new URL(url).searchParams.get('ojhelper_refresh')),['2500','4000','5500','7000']);
 await p.run(listRow(101,'AC，TL'));
 assert.equal(p.events.at(-1).message,'提交 QOJ #101：CORRECT, TIME-LIMIT');
 assert.equal(p.events.at(-1).final,true);assert.equal(p.navigations.length,4);
 assert.equal(p.requests.length,0);
 assert.equal(p.store.has('ojhelper-qoj-pending'),false);
});

test('QOJ 全站列表排除旧记录与其他账号，先报告结果，详情验证不影响已知结果',async()=>{
 const p=tracker({contest:null,verdictMode:'normal'});
 const rows=(listRow(100,'AC')+listRow(101,'WA').replaceAll('TestUser','OtherUser')+listRow(102,'AC')).replaceAll('/contest/42/problem/123','/problem/123');
 await p.run(rows,'https://qoj.ac/submissions');
 assert.equal(p.events.at(-1).phase,'judged');assert.match(p.events.at(-1).message,/提交 QOJ #102：AC/);
 assert.deepEqual(p.navigations,[{method:'assign',url:'https://qoj.ac/submission/102'}]);
 await p.run('<div id="challenge-stage">Security verification</div>','https://qoj.ac/submission/102');
 const result=p.events.at(-1);
 assert.equal(result.final,true);assert.equal(result.ok,true);assert.equal(result.submissionId,102);
 assert.match(result.message,/AC.*checker：无法得知结果.*网页验证/);assert.equal(result.rawVerdict,'AC');
 assert.equal(result.measurements.time,'12ms');assert.equal(p.navigations.length,1);
});

test('QOJ 列表有语言时仍核对语言，新提交歧义时不错误绑定',async()=>{
 for(const [html,error] of [[submission(101,'Judging','Python 3'),/编译器.*不匹配/],[listRow(101,'Judging')+listRow(102,'Judging'),/多条同题新提交/]]){
  const p=tracker();await p.run(html);
  assert.equal(p.events.at(-1).ok,false);assert.match(p.events.at(-1).message,error);
  assert.equal(p.navigations.length,0);assert.ok(!p.events.some(event=>event.submissionId||event.message==='pending'||event.message.startsWith('QOJ 提交编号：')));
 }
});

test('QOJ checker 页无内容时限时结束，不刷新详情也不丢失列表的结果',async()=>{
 const p=tracker({verdictMode:'normal'});await p.run(listRow(101,'WA'));
 assert.equal(p.events.at(-1).phase,'judged');
 await p.run('<div>Loading</div>','https://qoj.ac/submission/101');
 assert.equal(p.now(),21000);assert.equal(p.events.at(-1).ok,true);
 assert.match(p.events.at(-1).message,/提交 QOJ #101：WA.*checker：无法得知结果/);
 assert.equal(p.navigations.length,1);
});

test('QOJ 普通模式的非 AC/WA 结论直接结束，不进入 checker 详情页',async()=>{
 for(const verdict of ['CE','TL','TLE','RE','MLE','ILE','OLE','PE','JF','AC，TL']){
  const p=tracker({verdictMode:'normal'});await p.run(listRow(101,verdict));
  assert.equal(p.events.at(-1).ok,true,verdict);assert.equal(p.events.at(-1).final,true);
  assert.equal(p.events.at(-1).rawVerdict,verdict);assert.ok(p.events.at(-1).message.includes(verdict));
  assert.equal(p.navigations.length,0);assert.equal(p.requests.length,0);assert.equal(p.now(),1000);
  assert.ok(!p.events.some(event=>event.phase==='judged'));
  assert.doesNotMatch(p.events.map(event=>event.message).join('\n'),/checker/i);
 }
});

test('QOJ 恢复旧的非 AC/WA checker 等待时，保留判定并立即结束',async()=>{
 const p=tracker({id:101,verdictMode:'normal',resultSummary:'提交 QOJ #101：TL | 12ms | 4096kb'});
 await p.run('','https://qoj.ac/submission/101');
 assert.equal(p.events.at(-1).ok,true);assert.equal(p.events.at(-1).message,'提交 QOJ #101：TL | 12ms | 4096kb');
 assert.equal(p.navigations.length,0);assert.equal(p.now(),1000);
});

const progressResponse=(html,judged=false)=>({ok:true,status:200,headers:{get:()=> 'application/json'},json:async()=>[{html,judged}]});

test('QOJ 普通模式通过官方进度入口显示测试点，完成后从列表确认结果',async()=>{
 let polls=0;
 const p=tracker({verdictMode:'normal',verdictCheckEvents:true},async()=>++polls===1?progressResponse('<td colspan="233"><div class="uoj-status-details-img-div"><img src="/images/utility/qpx_n/b37.gif"></div><div class="uoj-status-details-text-div">Judging Test #1</div></td>'):polls===2?progressResponse('<strong>Judging Test #3</strong>'):progressResponse('Judged',true));
 await p.run(listRow(101,'Judging'));
 assert.equal(polls,2);assert.equal(p.now(),2500);
 await p.run(listRow(101,'Judging'));
 assert.equal(polls,3);assert.equal(p.now(),3000);
 assert.deepEqual(p.requests.map(request=>request.at),[1000,2000,3000]);
 assert.deepEqual(p.timeouts,[1500,500,1000]);
 assert.equal(p.events.filter(event=>event.phase==='verdict-check').length,5);
 for(const {url,options} of p.requests){
  assert.equal(new URL(url).pathname,'/submission-status-details');
  assert.deepEqual(new URL(url).searchParams.getAll('get[]'),['101']);
  assert.equal(options.credentials,'same-origin');assert.equal(options.cache,'no-store');
 }
 assert.deepEqual(p.events.filter(event=>event.message.startsWith('QOJ 评测：')).map(event=>event.message),['QOJ 评测：Running on test 1','QOJ 评测：Running on test 3']);
 assert.ok(p.navigations.every(({url})=>new URL(url).pathname==='/contest/42/submissions'));
 assert.deepEqual(p.navigations.map(({url})=>new URL(url).searchParams.get('ojhelper_refresh')),['2500','3000']);
 assert.ok(!p.events.some(event=>event.phase==='judged'));
 await p.run(listRow(101,'AC'));
 assert.equal(p.events.at(-1).phase,'judged');assert.match(p.events.at(-1).message,/提交 QOJ #101：AC/);
 assert.equal(p.requests.length,3);assert.equal(p.navigations.at(-1).url,'https://qoj.ac/submission/101');
});

test('QOJ 评测耗时变长后降低列表和进度接口的请求频率',async()=>{
 for(const [elapsed,listInterval,progressInterval] of [[30000,2500,2000],[120000,5000,3000]]){
  const p=tracker({verdictMode:'normal',postedAt:1000-elapsed},async()=>progressResponse('Judging'));
  const startedAt=p.now();
  await p.run(listRow(101,'Judging'));
  assert.equal(p.now()-startedAt,listInterval);
  assert.deepEqual(p.requests.map(({at})=>at-startedAt),[0,progressInterval]);
 }
});

test('QOJ 进度入口要求验证时只请求一次，后续仍从列表取得最终结果',async()=>{
 const p=tracker({verdictMode:'normal'},async()=>({ok:false,status:403,headers:{get:()=> 'text/html'}}));
 for(let i=0;i<3;i++)await p.run(listRow(101,'Judging'));
 assert.equal(p.requests.length,1);
 assert.equal(p.now(),5500);
 assert.equal(p.events.filter(event=>event.message.includes('进度接口已停止轮询')).length,1);
 assert.ok(p.events.some(event=>event.message==='QOJ 评测：Judging'));
 await p.run(listRow(101,'WA'));
 assert.equal(p.events.at(-1).phase,'judged');assert.match(p.events.at(-1).message,/提交 QOJ #101：WA/);
});

test('QOJ 停止独立轮询后仍显示提交列表中的当前和后续测试点',async()=>{
 const listProgress=number=>listRow(101,'Judging').replace('</tbody>','<tr id="status_details_101"><td>Judging Test #'+number+'</td></tr></tbody>');
 let polls=0;
 const p=tracker({verdictMode:'normal'},async()=>++polls===1
  ?progressResponse('Judging Test #112')
  :{ok:false,status:403,headers:{get:()=> 'text/html'}});
 await p.run(listProgress(112));
 await p.run(listProgress(113));
 assert.deepEqual(p.events.slice(1).map(event=>event.message),[
  'QOJ 评测：Running on test 112',
  'QOJ 进度接口已停止轮询，后续从提交列表读取评测状态。',
  'QOJ 评测：Running on test 112',
  'QOJ 评测：Running on test 113'
 ]);
 assert.equal(p.requests.length,2);
 await p.run(listRow(101,'WA'));
 assert.equal(p.events.at(-1).phase,'judged');
 assert.match(p.events.at(-1).message,/提交 QOJ #101：WA/);
});

test('QOJ 进度 HTML 仅转换实际测试点，不把百分比或无权限提示伪造为测试点',()=>{
 const p=page('');
 for(const [html,expected] of [
  ['<span>Judging Test #12</span>','Running on test 12'],
  ['<div>Running on test 9</div>','Running on test 9'],
  ['Judging Extra Test #2','Running on extra test 2'],
  ['Compiling...','Compiling...'],['Judging','Judging'],
  ['Judging 50%',null],['Hidden',null],['<script>Running on test 99</script>Judging','Judging']
 ]){
  p.context.html=html;assert.equal(p.run('qojProgressText(html)'),expected);
 }
});
