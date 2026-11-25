const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),http=require('node:http'),vm=require('node:vm'),crypto=require('node:crypto');
const {startSubmission}=require('./submission-runner');
const {DEFAULT_BRIDGE_PORT}=require('./bridge');

test('CPH 旧端口的连接保持打开时，真实提交任务仍从独立端口领取',async()=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'oj-bridge-port-'));
 let foreignReads=0,legacyReads=0,ready,received,finished,monitor;
 const receipt=new Promise(resolve=>{received=resolve;}),done=new Promise(resolve=>{finished=resolve;});
 const foreign=http.createServer((req,res)=>{foreignReads++;res.setHeader('Content-Type','application/json');res.end(JSON.stringify({empty:true}));});
 await new Promise(resolve=>foreign.listen(0,'127.0.0.1',resolve));
 const foreignBase='http://127.0.0.1:'+foreign.address().port;
 const secret=crypto.randomBytes(32).toString('hex'),token='c'.repeat(48),tabs=[];
 let timeout;
 try{
  // Model the keep-alive connection established before submit is launched.
  assert.deepEqual(await fetch(foreignBase+'/health').then(r=>r.json()),{empty:true});
  monitor=await startSubmission({job:{oj:'cf',contest:'42',problem:'A',verdictMode:'contest',source:'int main(){}'},context:{oj:'cf',version:0,target:'42A'},secret,token,stateFile:path.join(directory,'state.json'),timeout:5000},event=>{
   if(event.type==='ready')ready=event;
   if(event.type==='status'&&event.message==='浏览器已领取，正在打开提交页')received();
   if(event.type==='done')finished();
  });
  assert.equal(DEFAULT_BRIDGE_PORT,27123);assert.equal(ready.port,27123);
  const chrome={storage:{local:{get:async()=>({bridgeSecret:secret})}},alarms:{create:()=>{},onAlarm:{addListener:()=>{}}},
   runtime:{onStartup:{addListener:()=>{}},onInstalled:{addListener:()=>{}},onMessage:{addListener:()=>{}}},tabs:{create:async tab=>{tabs.push(tab);return {id:1};}}};
  const browser=vm.createContext({chrome,URL,AbortSignal,setTimeout:()=>0,clearTimeout:()=>{},fetch:(url,options)=>{
   const address=new URL(url);
   if(address.port==='27121'){legacyReads++;return fetch(foreignBase+address.pathname+address.search,options);}
   return fetch(url,options);
  }});
  const started=performance.now();
  vm.runInContext(await fs.readFile(path.join(__dirname,'extension','worker.js'),'utf8'),browser);
  await Promise.race([receipt,new Promise((resolve,reject)=>{timeout=setTimeout(()=>reject(Error('独立端口未能及时领取任务')),3000);})]);
  assert.ok(performance.now()-started<3000);
  for(let i=0;i<20&&!tabs.length;i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(tabs.length,1);assert.match(tabs[0].url,/\/contest\/42\/my#cfhelper=/);
  assert.equal(legacyReads,0);assert.equal(foreignReads,1);
  const health=await fetch('http://127.0.0.1:27123/health',{headers:{Authorization:'Bearer '+secret}}).then(r=>r.json());
  assert.equal(health.service,'oj-helper');
 }finally{
  clearTimeout(timeout);
  if(monitor){
   await fetch('http://127.0.0.1:'+ready.port+'/result?token='+token,{method:'POST',body:JSON.stringify({message:'已完成本机连接测试，未向 OJ 提交。',final:true,ok:false})}).catch(()=>{});
   await done;
  }
  foreign.closeAllConnections();await new Promise(resolve=>foreign.close(resolve));
  await fs.rm(directory,{recursive:true,force:true});
 }
});
