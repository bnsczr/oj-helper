const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const {once}=require('node:events');
const {createBridge}=require('./bridge');
const {handle}=require('./native-host');
const {readPreferences}=require('./preferences');
const code=name=>fs.readFileSync(path.join(__dirname,'extension',name+'.js'),'utf8');
const plain=value=>JSON.parse(JSON.stringify(value));
const contest='https://ac.nowcoder.com/acm/contest/142560';
function base(){return {storage:{local:{get:async()=>({bridgeSecret:'paired',directory:'/tmp/code'})}},alarms:{create:()=>{},onAlarm:{addListener:()=>{}}},runtime:{onStartup:{addListener:()=>{}},onInstalled:{addListener:()=>{}},onMessage:{addListener:()=>{}}},tabs:{}};}

test('牛客任务要求新版平台能力，真实桥接经后台打开正确题目的提交页',async()=>{
 const server=createBridge({secret:'paired',token:'a'.repeat(48),job:{oj:'nowcoder',contest:'142560',problem:'A'},onEvent:()=>{}});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 try{
  const port=server.address().port;
  const old=await fetch('http://127.0.0.1:'+port+'/pending',{headers:{Authorization:'Bearer paired','X-Oj-Helper-Platforms':'cf,qoj'}}).then(response=>response.json());assert.deepEqual(old,{});
  const chrome=base(),created=[];chrome.tabs.create=async options=>{created.push(options);return {id:1};};
  const context=vm.createContext({chrome,URL,Date,AbortSignal,setTimeout:()=>1,clearTimeout:()=>{},fetch:(url,options)=>fetch(url.replace('127.0.0.1:27123','127.0.0.1:'+port),options)});
  context.importScripts=(...files)=>files.forEach(file=>vm.runInContext(code(file.replace(/\.js$/,'')),context));
  vm.runInContext(code('worker'),context);
  for(let i=0;i<40&&!created.length;i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(created.length,1);assert.equal(created[0].active,false);assert.equal(created[0].url,contest+'/A#ojhelper=27121:'+'a'.repeat(48));
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});

test('牛客 Dashboard 的真实本机映射在读取题面前完成，复用单个后台页，正常模式最终写入完整题面',async()=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'nowcoder-worker-')),stateFile=path.join(directory,'state.json'),secretFile=path.join(directory,'secret');fs.writeFileSync(secretFile,'paired');
 const chrome=base(),native=[],created=[],updated=[],removed=[];let current;
 chrome.storage.local.get=async()=>({bridgeSecret:'paired',directory,initialContent:'// template',openAfterAdd:{dashboardCpp:false,dashboardStatement:false}});
 chrome.tabs={create:async options=>{created.push(options);current=options.url;return{id:10};},update:async(id,options)=>{updated.push(options);current=options.url;},remove:async id=>removed.push(id)};
 chrome.runtime.sendNativeMessage=async(name,message)=>{native.push(message.action);return handle(plain(message),{stateFile,secretFile,openEditor:async()=>{}});};
 chrome.scripting={executeScript:async options=>{
  if(options.files)return [];
  if(options.func.name==='nowcoderReadApi'){
   if(options.args[0].endsWith('problem-list'))return [{result:{data:[{index:'A',title:'A'},{index:'B',title:'B'}],basicInfo:{pageCount:1}}}];
   return [{result:{isSignUp:false}}];
  }
  if(options.func.name==='nowcoderEditorAction')return [{result:{userId:'7'}}];
  const state=readPreferences(stateFile);assert.equal(state.activeOj,'nowcoder');assert.equal(state.nowcoder.contestBoard.problems.length,2);
  assert.equal(fs.existsSync(path.join(directory,'A.cpp')),false,'题面读取前仅建立映射');
  return [{result:{problem:{url:current,title:'test',statement:'# '+current,samples:[{input:'1',output:'2'}]}}}];
 }};
 const context=vm.createContext({chrome,URL,Date,AbortSignal,setTimeout,clearTimeout});
 for(const name of ['nowcoder','nowcoder-page','nowcoder-worker','dashboard'])vm.runInContext(code(name),context);
 try{
  const startedAt=Date.now()-1000;context.args=[1,contest,startedAt];
  const result=await vm.runInContext('nowcoderAddFromTab(...args)',context);
  assert.equal(result.error,undefined);assert.equal(result.files.length,2);assert.equal(created.length,1);assert.equal(updated.length,1);assert.deepEqual(removed,[10]);
  assert.deepEqual(native,['prepare-import','nowcoder-create-dashboard']);
  assert.match(fs.readFileSync(path.join(directory,'A.cpp'),'utf8'),/template[\s\S]*1[\s\S]*2/);
  assert.equal(readPreferences(stateFile).nowcoder.contestBoard.startedAt,startedAt);
 }finally{fs.rmSync(directory,{recursive:true,force:true});}
});

test('牛客赛时恢复遍历本人分页，排除赛前、赛后、其他账号及其他题目',async()=>{
 const startedAt=Date.now()-5*60000,endsAt=startedAt+5*3600000,requests=[];
 const context=vm.createContext({Date,URL,setTimeout:callback=>setImmediate(callback)});
 for(const name of ['nowcoder','nowcoder-worker'])vm.runInContext(code(name),context);
 const row=(id,offset,extra={})=>({submissionId:id,index:'A',userId:7,submitTime:startedAt+offset,statusMessage:'答案正确',...extra});
 context.nowcoderApi=async(id,route,params)=>{
  assert.equal(params.pageSize,20,'提交列表仅允许使用网站正常分页大小');
  requests.push(params);
  return {data:params.page===1?[row(101,-1000),row(102,60000),row(103,120000,{userId:8}),row(104,180000,{index:'B'})]:[row(105,240000),row(106,5*3600000)],basicInfo:{pageCount:2}};
 };
 context.args=[1,{contest:'142560'},[{index:'A'}],{isSignUp:true,startTime:startedAt,endTime:endsAt},{userId:'7'}];
 const result=await vm.runInContext('recoverNowcoderSession(...args)',context);
 assert.deepEqual(plain(result.submissions.map(run=>run.id)),['102','105']);assert.equal(requests.length,2);
 assert.ok(requests.every(request=>request.onlyMyStatusFilter==='true'&&request.contestTypeList==='contest'));
 assert.equal(result.startedAt,startedAt);assert.equal(result.endsAt,endsAt);
});

test('牛客无法加载的网页会主动刷新，30 秒后向调用方报告异常',async()=>{
 let now=0,reloads=0;
 const chrome={scripting:{executeScript:async options=>options.files?[]:[{result:{waiting:true}}]},tabs:{reload:async()=>{reloads++;}}};
 const context=vm.createContext({chrome,Date:{now:()=>now},setTimeout:(callback,ms)=>setImmediate(()=>{now+=ms;callback();}),clearTimeout:clearImmediate});
 vm.runInContext(code('nowcoder-worker'),context);
 await assert.rejects(vm.runInContext('nowcoderReadTab(1,()=>({waiting:true}))',context),/30 秒.*刷新/);
 assert.equal(reloads,2);
});

test('牛客发布包同时包含 Chromium 和 Firefox 的全部读取器，版本统一 2.0.1',()=>{
 const manifest=require('./extension/manifest.json'),pkg=require('./package.json'),lock=require('./package-lock.json');
 assert.equal(manifest.version,'2.0.1');assert.equal(pkg.version,'2.0.1');assert.equal(lock.packages[''].version,'2.0.1');
 assert.ok(manifest.host_permissions.includes('https://ac.nowcoder.com/*'));
 for(const item of manifest.content_scripts)assert.ok(item.matches.includes('https://ac.nowcoder.com/*'));
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'nowcoder-firefox-'));
 try{const built=JSON.parse(fs.readFileSync(require('./build-firefox').buildFirefoxExtension(directory),'utf8'));
  for(const file of ['nowcoder.js','nowcoder-page.js','nowcoder-worker.js'])assert.ok(built.background.scripts.includes(file));
  assert.ok(built.content_scripts[1].js.includes('nowcoder-content.js'));
 }finally{fs.rmSync(directory,{recursive:true,force:true});}
});
