const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),sync=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),net=require('node:net'),vm=require('node:vm');
const {spawn}=require('node:child_process'),{once}=require('node:events');
const {wakeAddress,createWakeListener,notifyBrowser,notifyUntilReceived}=require('./wakeup');
const {createBridge,DEFAULT_BRIDGE_PORT}=require('./bridge');
const {startSubmission}=require('./submission-runner');
const {encode}=require('./native-host');

test('本机即时通知验证配对信息，连接缺失或无响应时限时回退',async()=>{
 const secret=crypto.randomBytes(32).toString('hex');let count=0;
 const address=wakeAddress(secret),server=createWakeListener(secret,()=>count++);
 await once(server,'listening');
 try{
  assert.equal(await notifyBrowser('wrong',{address}),false);assert.equal(count,0);
  assert.equal(await notifyBrowser(secret),true);assert.equal(count,1);
  assert.equal(await notifyBrowser(secret),true);assert.equal(count,2);
 }finally{await new Promise(resolve=>server.close(resolve));}
 assert.equal(await notifyBrowser(secret),false);
 const sockets=new Set(),unresponsive=net.createServer(socket=>{sockets.add(socket);socket.on('error',()=>{});socket.on('close',()=>sockets.delete(socket));});
 unresponsive.listen(address);await once(unresponsive,'listening');
 try{assert.equal(await notifyBrowser(secret,{timeout:30}),false);}finally{for(const socket of sockets)socket.destroy();await new Promise(resolve=>unresponsive.close(resolve));}
});

async function exerciseNativeWatch(command,args,secret){
 const child=spawn(command,args,{windowsHide:true,stdio:['pipe','pipe','pipe']});
 const exited=once(child,'exit');let input=Buffer.alloc(0),messages=[],errors='';
 let changed=()=>{};child.stdout.on('data',chunk=>{
  input=Buffer.concat([input,chunk]);
  while(input.length>=4&&input.length>=input.readUInt32LE()+4){const length=input.readUInt32LE();messages.push(JSON.parse(input.subarray(4,length+4).toString('utf8')));input=input.subarray(length+4);}
  changed();
 });
 child.stderr.on('data',chunk=>errors+=chunk);child.stdin.on('error',()=>{});
 const waitFor=predicate=>new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(Error('等待本机通知超时：'+JSON.stringify(messages)+' '+errors)),4000);
  changed=()=>{if(predicate()){clearTimeout(timer);resolve();}};changed();
 });
 try{
  const frame=encode({action:'watch',secret});child.stdin.write(frame.subarray(0,2));child.stdin.write(frame.subarray(2));
  await waitFor(()=>messages.some(message=>message.event==='ready'));
  for(let index=1;index<=2;index++){
   assert.equal(await notifyBrowser(secret),true);
   await waitFor(()=>messages.filter(message=>message.event==='bridge-ready').length===index);
  }
  child.stdin.end();
  const timer=setTimeout(()=>child.kill(),4000);
  const [code]=await exited;clearTimeout(timer);assert.equal(code,0,errors);
  assert.equal(await notifyBrowser(secret),false,'浏览器端口关闭后应释放通知连接');
 }finally{child.kill();child.stdin.destroy();}
}

test('持续本机连接支持多次即时通知，浏览器断开后退出且释放管道',async()=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'cf-watch-')),secretFile=path.join(directory,'secret'),script=path.join(directory,'native-host.js'),secret=crypto.randomBytes(32).toString('hex');
 try{
  await fs.writeFile(secretFile,secret);
  await fs.writeFile(script,'require('+JSON.stringify(require.resolve('./native-host'))+').run('+JSON.stringify({secretFile})+');');
  await exerciseNativeWatch(process.execPath,[script],secret);
 }finally{await fs.rm(directory,{recursive:true,force:true});}
});

test('真实无窗口启动器持续转发通知，关闭浏览器输入即可清理助手',async t=>{
 const installed=path.join(__dirname,'.native-host','launcher-v5.exe');
 if(process.platform!=='win32'||!sync.existsSync(installed))return t.skip('未编译 Windows v5 启动器');
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'cf-watch-launcher-')),secretFile=path.join(directory,'secret'),secret=crypto.randomBytes(32).toString('hex');
 try{
  const native=path.join(directory,'.native-host');await fs.mkdir(native);
  const launcher=path.join(native,'launcher.exe');await fs.copyFile(installed,launcher);await fs.writeFile(path.join(native,'node-path.txt'),process.execPath);
  await fs.writeFile(secretFile,secret);await fs.writeFile(path.join(directory,'native-host.js'),'require('+JSON.stringify(require.resolve('./native-host'))+').run('+JSON.stringify({secretFile})+');');
  await exerciseNativeWatch(launcher,[],secret);
 }finally{await fs.rm(directory,{recursive:true,force:true});}
});

test('扩展由本机通知立即领取任务，不等待 alarm；断连自动重连',async()=>{
 const ports=[],created=[],handlers={},retry=[];let secret='paired',pending=false;
 const chrome={storage:{local:{get:async()=>({bridgeSecret:secret})},onChanged:{addListener:fn=>handlers.storage=fn}},alarms:{create:()=>{},onAlarm:{addListener:fn=>handlers.alarm=fn}},runtime:{onStartup:{addListener:fn=>handlers.start=fn},onInstalled:{addListener:()=>{}},onMessage:{addListener:()=>{}},connectNative:name=>{
  assert.equal(name,'com.codeforces_helper.local');const callbacks={},sent=[];
  const port={sent,onMessage:{addListener:fn=>callbacks.message=fn},onDisconnect:{addListener:fn=>callbacks.disconnect=fn},postMessage:message=>sent.push(message),disconnect:()=>callbacks.disconnect(),receive:message=>callbacks.message(message)};ports.push(port);return port;
 }},tabs:{create:async options=>created.push(options)}};
 const flush=()=>new Promise(resolve=>setImmediate(resolve));
 vm.runInNewContext(sync.readFileSync(require.resolve('./extension/worker'),'utf8'),{chrome,AbortSignal,URL,
  setTimeout:(fn,ms)=>{retry.push({fn,ms});return retry.length;},clearTimeout:()=>{},
  fetch:async()=>({ok:true,json:async()=>pending?(pending=false,{key:'27121:'+'a'.repeat(48),contest:'1',problem:'A'}):{}})});
 await flush();assert.equal(ports.length,1);assert.equal(ports[0].sent[0].action,'watch');assert.equal(ports[0].sent[0].secret,'paired');assert.equal(created.length,0);
 pending=true;ports[0].receive({event:'bridge-ready'});await flush();assert.equal(created.length,1);assert.equal(created[0].active,false);
 ports[0].receive({event:'bridge-ready'});await flush();assert.equal(created.length,1,'同一任务不能被通知重复提交');
 ports[0].disconnect();const reconnect=retry.find(timer=>timer.ms===200);assert.ok(reconnect);reconnect.fn();await flush();assert.equal(ports.length,2);
 secret='new-secret';handlers.storage({bridgeSecret:{newValue:secret}},'local');await flush();assert.equal(ports.length,3);assert.equal(ports[2].sent[0].secret,secret);
});

test('本机连接短暂未就绪时，重试到扩展确认仍在 3 秒内',async()=>{
 const secret=crypto.randomBytes(32).toString('hex'),token='a'.repeat(48),receipt=new AbortController();
 const tabs=[],browserRequests=[];let ready=false;
 const bridge=createBridge({secret,token,job:{oj:'cf',contest:'42',problem:'A'},onEvent:()=>{},onReceive:()=>receipt.abort()});
 await new Promise(resolve=>bridge.listen(0,'127.0.0.1',resolve));
 const chrome={storage:{local:{get:async()=>({bridgeSecret:secret})}},alarms:{create:()=>{},onAlarm:{addListener:()=>{}}},
  runtime:{onStartup:{addListener:()=>{}},onInstalled:{addListener:()=>{}},onMessage:{addListener:()=>{}}},tabs:{create:async options=>tabs.push(options)}};
 const browser=vm.createContext({chrome,AbortSignal,URL,setTimeout:()=>0,clearTimeout:()=>{},fetch:(url,options)=>{
  if(!ready)return Promise.resolve({ok:false});
  browserRequests.push(url);
  return fetch(url.replace(':27123',':'+bridge.address().port),options);
 }});
 vm.runInContext(sync.readFileSync(require.resolve('./extension/worker'),'utf8'),browser);
 // The initial poll represents an already running extension with no job yet.
 await new Promise(resolve=>setImmediate(resolve));
 ready=true;
 let native;
 const connect=setTimeout(()=>{native=createWakeListener(secret,()=>{void browser.poll();});},400);
 const started=performance.now();
 try{
  await notifyUntilReceived(secret,receipt.signal);
  assert.equal(receipt.signal.aborted,true);
  assert.ok(native,'确认必须来自本机连接恢复后的通知');
  assert.ok(performance.now()-started<3000);
  for(let attempt=0;attempt<20&&!tabs.length;attempt++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(tabs.length,1);
  assert.equal(browserRequests.filter(url=>url.includes('/claim?')).length,1);
 }finally{
  clearTimeout(connect);
  if(native)await new Promise(resolve=>native.close(resolve));
  bridge.closeAllConnections();await new Promise(resolve=>bridge.close(resolve));
 }
});

test('本机助手应答后继续通知，直到首轮之后浏览器领取任务',async()=>{
 const receipt=new AbortController(),started=performance.now();
 const attempts=[];
 const watchdog=setTimeout(()=>receipt.abort(),9000);
 try{
  await notifyUntilReceived('paired',receipt.signal,{notify:async()=>{
   const elapsed=performance.now()-started;
   attempts.push(elapsed);
   if(elapsed>=3000)receipt.abort();
   return true;
  }});
  assert.ok(attempts.some(elapsed=>elapsed>=3000),'首轮没有收到浏览器确认时应继续通知');
 }finally{clearTimeout(watchdog);}
});

function workerClock({native=true,firstRead}={}){
 let now=0,nextTimer=0,pending,readCount=0;
 const timers=new Map(),ports=[],claims=[],tabs=[],connects=[],handlers={};
 const flush=()=>new Promise(resolve=>setImmediate(resolve));
 const chrome={storage:{local:{get:async()=>({bridgeSecret:'paired'})}},alarms:{create:()=>{},onAlarm:{addListener:fn=>handlers.alarm=fn}},
  runtime:{onStartup:{addListener:fn=>handlers.start=fn},onInstalled:{addListener:()=>{}},onMessage:{addListener:()=>{}}},
  tabs:{create:async options=>{tabs.push({at:now,...options});return {id:tabs.length};}}};
 chrome.runtime.connectNative=()=>{
  connects.push(now);if(!native)throw Error('本机连接未就绪');
  const callbacks={};const port={onMessage:{addListener:fn=>callbacks.message=fn},onDisconnect:{addListener:fn=>callbacks.disconnect=fn},
   postMessage:()=>{},disconnect:()=>{port.disconnected=true;callbacks.disconnect();},receive:message=>callbacks.message(message)};
  ports.push(port);return port;
 };
 const context=vm.createContext({chrome,Date:{now:()=>now},URL,AbortSignal,
  setTimeout:(fn,ms)=>{const id=++nextTimer;timers.set(id,{at:now+ms,fn});return id;},clearTimeout:id=>timers.delete(id),
  fetch:async url=>{
   if(new URL(url).pathname==='/pending'){
    if(++readCount===1&&firstRead)return firstRead;
    const task=pending;pending=undefined;return {ok:true,json:async()=>task||{}};
   }
   claims.push({at:now,url});return {ok:true};
  }
 });
 vm.runInContext(sync.readFileSync(require.resolve('./extension/worker'),'utf8'),context);
 return {ports,claims,tabs,connects,handlers,context,flush,
  task:(token='a')=>{pending={key:'27121:'+token.repeat(48),oj:'qoj',contest:'42',problem:'123'};},
  async advance(ms){
   const end=now+ms;
   while(true){
    const next=[...timers].filter(([,timer])=>timer.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];
    if(!next)break;
    const [id,timer]=next;now=timer.at;timers.delete(id);timer.fn();await flush();
   }
   now=end;await flush();
  }
 };
}

test('扩展更新后本机连接一直不 ready，也能一秒补领并重新建立握手',async()=>{
 const p=workerClock();await p.flush();p.task();
 await p.advance(1000);assert.equal(p.claims.length,1);assert.equal(p.claims[0].at,1000);assert.equal(p.tabs.length,1);
 await p.advance(700);assert.equal(p.ports[0].disconnected,true);assert.equal(p.ports.length,2);
});

test('本机连接持续失败时重连等待不超过两秒，补领不依赖 alarm',async()=>{
 const p=workerClock({native:false});await p.flush();await p.advance(20000);
 assert.ok(p.connects.length>5);
 for(let i=1;i<p.connects.length;i++)assert.ok(p.connects[i]-p.connects[i-1]<=2000);
 p.task();await p.advance(1000);assert.equal(p.claims.length,1);assert.equal(p.tabs.length,1);
});

test('已 ready 但通知丢失时两秒内补领，启动事件不重复创建检查循环',async()=>{
 const p=workerClock();await p.flush();p.ports[0].receive({event:'ready'});await p.flush();
 p.handlers.start();p.handlers.start();await p.flush();assert.equal(p.ports.length,1);
 await p.advance(1000);p.task();await p.advance(1999);assert.equal(p.claims.length,0);
 await p.advance(1);assert.equal(p.claims.length,1);assert.equal(p.claims[0].at,3000);assert.equal(p.tabs.length,1);
 await p.advance(6000);assert.equal(p.tabs.length,1);
});

test('通知到达时旧的空检查尚未结束，完成后立即重新读取并领取',async()=>{
 let release;const firstRead=new Promise(resolve=>{release=resolve;});
 const p=workerClock({firstRead});await p.flush();p.task();
 p.ports[0].receive({event:'bridge-ready'});await p.flush();assert.equal(p.claims.length,0);
 release({ok:true,json:async()=>({})});await p.flush();
 assert.equal(p.claims.length,1);assert.equal(p.claims[0].at,0);assert.equal(p.tabs.length,1);
});

test('真实本机 HTTP 桥接在缺少即时通知时仍能三秒内领取',async()=>{
 let ready=false,claimed;
 const receipt=new Promise(resolve=>{claimed=resolve;});
 const secret=crypto.randomBytes(32).toString('hex'),server=createBridge({secret,token:'a'.repeat(48),job:{oj:'qoj',contest:'42',problem:'123'},onEvent:()=>{},onReceive:()=>claimed()});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const timers=new Set(),tabs=[],chrome={storage:{local:{get:async()=>({bridgeSecret:secret})}},alarms:{create:()=>{},onAlarm:{addListener:()=>{}}},
  runtime:{onStartup:{addListener:()=>{}},onInstalled:{addListener:()=>{}},onMessage:{addListener:()=>{}}},tabs:{create:async options=>tabs.push(options)}};
 const context=vm.createContext({chrome,URL,AbortSignal,
  setTimeout:(fn,ms)=>{const timer=setTimeout(()=>{timers.delete(timer);fn();},ms);timers.add(timer);return timer;},clearTimeout:timer=>{clearTimeout(timer);timers.delete(timer);},
  fetch:(url,options)=>ready?fetch(url.replace(':27123',':'+server.address().port),options):Promise.resolve({ok:false})
 });
 let timeout;
 try{
  vm.runInContext(sync.readFileSync(require.resolve('./extension/worker'),'utf8'),context);await new Promise(resolve=>setImmediate(resolve));
  ready=true;const started=performance.now();
  await Promise.race([receipt,new Promise((resolve,reject)=>{timeout=setTimeout(()=>reject(Error('补领超过三秒')),3000);})]);
  assert.ok(performance.now()-started<3000);
  for(let i=0;i<20&&!tabs.length;i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(tabs.length,1);
 }finally{
  clearTimeout(timeout);for(const timer of timers)clearTimeout(timer);
  server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
 }
});
