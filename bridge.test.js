const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createBridge}=require('./bridge');
const {isFinalVerdict}=require('./extension/verdict');
test('桥接认证、单次任务、进度事件与最终结果',async()=>{
 const events=[];const server=createBridge({secret:'paired',token:'task',job:{contest:'1',problem:'A',source:'int main(){}'},onEvent:e=>events.push(e)});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const base=`http://127.0.0.1:${server.address().port}`;
 try{
  assert.equal((await fetch(base+'/pending')).status,403);
  const request=()=>fetch(base+'/pending',{headers:{Authorization:'Bearer paired'}}).then(r=>r.json());
  assert.equal((await request()).contest,'1');assert.deepEqual(await request(),{});
  assert.equal((await fetch(base+'/job?token=bad')).status,403);
  assert.equal((await fetch(base+'/job?token=task').then(r=>r.json())).source,'int main(){}');
  assert.equal((await fetch(base+'/job?token=task')).status,404);
  for(const event of [{message:'Testing on test 3'},{message:'Accepted',final:true,ok:true}])assert.equal((await fetch(base+'/result?token=task',{method:'POST',body:JSON.stringify(event)})).status,200);
  assert.equal(events.length,2);assert.equal(events[1].final,true);
  assert.equal((await fetch(base+'/result?token=task',{method:'POST',body:'{}'})).status,404);
 }finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
});
test('只将终态判定为结果',()=>{
 for(const s of ['Accepted','Wrong answer on test 2','Compilation error','Time limit exceeded on test 8','Runtime error on test 1'])assert.equal(isFinalVerdict(s),true);
 for(const s of ['In queue','Running on test 6','Testing on test 1','Judging',''])assert.equal(isFinalVerdict(s),false);
});
test('QOJ 任务不会被旧 CF 扩展领走，健康检查不领取或泄露任务',async()=>{
 let announced=0;const server=createBridge({secret:'paired',token:'task',job:{oj:'qoj',problem:'123',source:'private-source'},onEvent:()=>{},onAnnounce:()=>announced++});server.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));const base='http://127.0.0.1:'+server.address().port;
 try{
  const headers={Authorization:'Bearer paired'};
  assert.equal((await fetch(base+'/health')).status,403);
  const health=await fetch(base+'/health',{headers}).then(response=>response.json());assert.equal(health.announced,false);assert.equal(JSON.stringify(health).includes('private-source'),false);
  assert.deepEqual(await fetch(base+'/pending',{headers}).then(response=>response.json()),{});assert.equal(announced,0);
  const task=await fetch(base+'/pending',{headers:{...headers,'X-Oj-Helper-Platforms':'cf,qoj'}}).then(response=>response.json());assert.equal(task.oj,'qoj');assert.equal(task.problem,'123');assert.equal(announced,1);
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
for(const section of [undefined,'gym'])test('扩展在后台打开 '+(section||'contest')+' 个人提交页',async()=>{
 const vm=require('node:vm'),fs=require('node:fs');const created=[];let alarm;
 const chrome={storage:{local:{get:async()=>({bridgeSecret:'paired'})}},alarms:{create:()=>{},onAlarm:{addListener:f=>{alarm=f;}}},runtime:{onStartup:{addListener:()=>{}},onInstalled:{addListener:()=>{}},onMessage:{addListener:()=>{}}},tabs:{create:async p=>created.push(p)}};
 vm.runInNewContext(fs.readFileSync(require.resolve('./extension/worker'),'utf8'),{chrome,AbortSignal,URL,setTimeout:()=>0,clearTimeout:()=>{},fetch:async(url,options)=>{
  if(url.includes('/claim?')){assert.equal(options.method,'POST');return {ok:true};}
  assert.equal(options.headers['X-Oj-Helper-Gym'],'1');
  return {ok:true,json:async()=>({key:'27121:'+ 'a'.repeat(48),contest:'1',problem:'A',section})};
 }});
 await new Promise(r=>setImmediate(r));assert.equal(created.length,1);assert.equal(created[0].active,false);assert.equal(created[0].url,'https://codeforces.com/'+(section||'contest')+'/1/my#cfhelper=27121:'+'a'.repeat(48));assert.equal(typeof alarm,'function');
});
test('未确认的任务可重领，浏览器确认和网页领取各自只生效一次',async()=>{
 const {setTimeout:delay}=require('node:timers/promises');
 let received=0;
 const server=createBridge({secret:'paired',token:'task',job:{contest:'1',problem:'A',source:'int main(){}'},onEvent:()=>{},onReceive:()=>received++});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const base='http://127.0.0.1:'+server.address().port;
 const pending=()=>fetch(base+'/pending',{headers:{Authorization:'Bearer paired','X-Oj-Helper-Receipt':'1'}}).then(response=>response.json());
 const claim=token=>fetch(base+'/claim?token='+token,{method:'POST'});
 try{
  assert.equal((await claim('task')).status,404);
  const first=await pending();
  assert.equal(first.key,'27121:task');
  assert.deepEqual(await pending(),{});
  await delay(730);
  assert.deepEqual(await pending(),first);
  assert.equal((await claim('bad')).status,403);
  assert.equal((await claim('task')).status,200);
  assert.equal((await claim('task')).status,200);
  assert.equal(received,1);
  assert.deepEqual(await pending(),{});
  assert.equal((await fetch(base+'/job?token=task').then(response=>response.json())).source,'int main(){}');
  assert.equal((await fetch(base+'/job?token=task')).status,404);
  assert.equal(received,1);
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
test('旧扩展不会领走比赛模式任务，新扩展收到比赛显示设置',async()=>{
 const server=createBridge({secret:'paired',token:'task',job:{oj:'cf',contest:'42',problem:'A',verdictMode:'contest'},onEvent:()=>{}});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const base='http://127.0.0.1:'+server.address().port,headers={Authorization:'Bearer paired','X-Oj-Helper-Platforms':'cf,qoj'};
 try{
  assert.deepEqual(await fetch(base+'/pending',{headers}).then(response=>response.json()),{});
  const task=await fetch(base+'/pending',{headers:{...headers,'X-Oj-Helper-Contest-Mode':'1'}}).then(response=>response.json());assert.equal(task.problem,'A');
  assert.equal((await fetch(base+'/job?token=task').then(response=>response.json())).verdictMode,'contest');
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});

test('CF 网页异常用独立端口报告，恢复后停止刷新，POST 后只重开记录页',async()=>{
 const vm=require('node:vm'),fs=require('node:fs');
 const key='27121:'+'b'.repeat(48),routeKey='submission-route:'+key,session={};
 const navigations=[],reports=[],timers=new Map();let now=0,seq=0,receive;
 const chrome={
  storage:{local:{get:async()=>({bridgeSecret:'paired'})},session:{
   get:async key=>key?{[key]:session[key]}:{...session},set:async entries=>Object.assign(session,entries),remove:async key=>{delete session[key];}
  }},
  alarms:{create:()=>{},onAlarm:{addListener:()=>{}}},
  runtime:{onStartup:{addListener:()=>{}},onInstalled:{addListener:()=>{}},onMessage:{addListener:fn=>{receive=fn;}}},
  tabs:{create:async()=>({id:7}),update:async(id,{url})=>{assert.equal(id,7);navigations.push(new URL(url));}}
 };
 const context={chrome,AbortSignal,URL,Date:{now:()=>now},setTimeout:(fn,ms)=>{timers.set(++seq,{fn,time:now+ms});return seq;},clearTimeout:id=>timers.delete(id),
  fetch:async(input,{headers,body}={})=>{
   const url=new URL(input);
   if(url.pathname==='/pending'){
    assert.equal(headers['X-Oj-Helper-Tracking-Port'],'1');
    return {ok:true,json:async()=>({key,contest:'42',problem:'A',trackingPort:40001})};
   }
   assert.equal(url.port,'40001');
   if(body)reports.push(JSON.parse(body));
   return {ok:true,json:async()=>({})};
  }
 };
 const flush=()=>new Promise(resolve=>setImmediate(resolve));
 async function advance(time){
  for(;;){
   const next=[...timers].sort((a,b)=>a[1].time-b[1].time)[0];
   if(!next||next[1].time>time)break;
   const [id,{fn,time:at}]=next;now=at;timers.delete(id);fn();await flush();
  }
  now=time;
 }
 const page=m=>new Promise(resolve=>receive({key,...m},{url:'https://codeforces.com/contest/42/my',tab:{id:7}},resolve));
 vm.runInNewContext(fs.readFileSync(require.resolve('./extension/worker'),'utf8'),context);await flush();
 assert.equal(session[routeKey].port,40001);
 await advance(10_000);assert.equal(navigations[0].pathname,'/contest/42/my');
 await page({cfPage:'ready'});
 await advance(30_000);assert.equal(navigations.length,1);assert.equal(reports.length,0);
 await page({cfPage:'loading',path:'/contest/42/submit?problemIndex=A'});
 await page({cfPage:'ready'});
 await page({statusPath:'/contest/42/my',result:{message:'正在提交',phase:'submitting'}});
 await advance(59_999);assert.equal(reports.length,1);
 assert.deepEqual(navigations.map(url=>url.pathname),['/contest/42/my','/contest/42/my','/contest/42/my']);
 await advance(60_000);assert.equal(reports[1].final,true);assert.equal(reports[1].ok,false);
 assert.match(reports[1].message,/30 秒.*避免重复提交/);
 assert.match((await page({result:{message:'迟到的提交请求',phase:'submitting'}})).error,/任务已停止/);
 assert.equal(reports.length,2);
});
