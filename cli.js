#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const readline=require('node:readline/promises');
const {PassThrough}=require('node:stream');
const {runSubmission}=require('./submission-runner');
const {createSubmissionView,problemLabel,languageLabel,terminalMessage,changeConsoleMode,showSubmissionStatus}=require('./terminal-ui');
const {parseProblem,cfProblemKey,readPreferences,languageFor,languageType,defaultFor,resetCliState,saveDefault,ojModeFor,requireAvailableOj,profileFor,updateOjPreferences,verdictModeFor,submissionStatusContext,refreshSubmissionStatus,submissionErrorEntry,recordSubmission}=require('./preferences');
const secretFile=path.join(__dirname,'.bridge-secret');
function openConfirmation(){
 const input=process.stdin,output=process.stdout;
 if(process.platform!=='win32'||!input.isTTY||!output.isTTY)return {rl:readline.createInterface({input,output})};
 const wasRaw=input.isRaw;
 changeConsoleMode(input,()=>input.setRawMode(true));
 if(!input.isRaw)return {rl:readline.createInterface({input,output,terminal:false})};
 // Keep the console in the same mode when passing input from the prompt to the monitor.
 const proxy=new PassThrough();
 const forward=chunk=>proxy.write(chunk);
 input.on('data',forward);
 const rl=readline.createInterface({input:proxy,output,terminal:true});
 rl.once('close',()=>input.off('data',forward));
 return {rl,restore:()=>{
  input.pause();
  changeConsoleMode(input,()=>input.setRawMode(wasRaw));
 }};
}
function getSecret(){try{return fs.readFileSync(secretFile,'utf8').trim();}catch(e){if(e.code!=='ENOENT')throw e;const secret=crypto.randomBytes(32).toString('hex');fs.writeFileSync(secretFile,secret,{flag:'wx',mode:0o600});return secret;}}
function parse(file){const m=/^([1-9]\d*)([A-Za-z]\d*)$/.exec(path.parse(file).name);if(!m)throw Error('文件名应为 1A.cpp、123B1.py 等');const ext=path.extname(file).toLowerCase();const langs={'.cpp':'C++','.cc':'C++','.c':'C','.py':'Python','.java':'Java','.rs':'Rust'};if(!langs[ext])throw Error('不支持的文件类型');return {contest:m[1],problem:m[2].toUpperCase(),language:langs[ext]};}
function resolveSourceFile(input,state,{cwd=process.cwd()}={}){
 const local=path.resolve(cwd,input),directory=state.lastAddition?.directory;
 // Explicit paths and existing local files always keep their original meaning.
 if(fs.existsSync(local)||path.basename(input)!==input||path.isAbsolute(input))return local;
 if(typeof directory==='string'&&path.isAbsolute(directory))return path.join(directory,input);
 return local;
}
function parseSubmissionArgs(args){
 const options={};
 for(let i=0;i<args.length;i++){
  const arg=args[i];
  if(arg==='-y'||arg==='-n'){
   const answer=arg.slice(1);
   if(options.answer&&options.answer!==answer)throw Error('-y 与 -n 不能同时使用');
   options.answer=answer;
  }else if(arg==='-c'){
   if(options.problem!==undefined)throw Error('-c 不能重复指定');
   const value=args[++i];
   if(!value||value.startsWith('--')||['-y','-n','-c'].includes(value))throw Error('-c 后需要题号或题目链接，例如 -c -1A');
   options.problem=value.startsWith('-')?value.slice(1):value;
  }else if(arg==='--lang'||arg==='--browser'){
   const value=args[++i];if(!value||value.startsWith('-'))throw Error('参数缺少值：'+arg);
   options[arg==='--lang'?'language':'browser']=value;
  }else if(arg.startsWith('-'))throw Error('未知参数：'+arg);
  else if(options.file)throw Error('只能指定一个源码文件');
  else options.file=arg;
 }
 if(!options.file)throw Error('用法：submit A.cpp [-y | -n] [-c 题号] [--lang 编译器]');
 return options;
}
async function confirmSubmission(rl,spec,{saveProblem=value=>updateOjPreferences({defaultProblem:value},spec.oj||'cf'),log=console.log,answer,problem:changeProblem}={}){
 const change=async value=>{
  const problem=parseProblem(value,spec.oj||'cf');
  const saved=spec.oj==='nowcoder'?problem.url:spec.oj==='qoj'?(problem.contest?problem.url:problem.problem):cfProblemKey(problem);
  await saveProblem(saved);
  Object.assign(spec,{section:undefined},problem);
  log('默认题号已保存：'+saved);
 };
 if(changeProblem!==undefined)await change(changeProblem);
 if(answer!==undefined){
  log(terminalMessage('题号',problemLabel(spec)));
  log(terminalMessage('语言',languageLabel(spec.language)));
  if(answer==='n')return false;
  if(answer!=='y')throw Error('无效的确认选项');
  if(!(spec.oj==='qoj'?spec.problem:spec.contest))throw Error('没有默认题号，请使用 -c 指定题号后再提交');
  return true;
 }
 while(true){
  log(terminalMessage('题号',problemLabel(spec)));
  log(terminalMessage('语言',languageLabel(spec.language)));
  const answer=(await rl.question('确认提交  [y] 提交  [n] 取消  [c] 修改默认题号 > ')).trim().toLowerCase();
  if(answer==='c'){
   const value=await rl.question(spec.oj==='nowcoder'?'牛客比赛题号（例如 142560A）或题目网址 > ':spec.oj==='qoj'?'QOJ 数字题号或题目网址 > ':'CF 题号（例如 2278F）或 Gym 题目网址 > ');
   try{await change(value);}catch(e){log(e.message);}
   continue;
  }
  if(answer==='y'){
   if(spec.oj==='qoj'?spec.problem:spec.contest)return true;
   log('没有默认题号，请点击 c 修改默认题号');continue;
  }
  return false;
 }
}
async function main(){
 const args=process.argv.slice(2);
 if(args[0]==='status'){
  if(args.length!==1)throw Error('用法：submit status');
  const state=await refreshSubmissionStatus(),site=requireAvailableOj(state);
  const profile=profileFor(state,site.id);
  showSubmissionStatus({site,contest:verdictModeFor(state)==='contest',board:profile.contestBoard,addition:profile.lastAddition,history:state.submissionHistory||[]});
  return;
 }
 if(args[0]==='clear()'||args[0]==='clear'){
  if(args.length!==1)throw Error('用法：submit clear');
  await resetCliState();
  console.log('命令行已重置为 Codeforces · 正常模式。提交记录、比赛统计、题号映射、题面缓存和语言偏好已清空。');
  return;
 }
 if(args[0]==='--pair'){console.log('配对码（请勿分享）：\n'+getSecret()+'\n在扩展详情 → 扩展程序选项中粘贴并保存。');return;}
 if(args[0]==='--install-native'){const {installNative}=require('./native-install');const ids=installNative(args.length>1?args.slice(1):undefined);console.log('oj-helper 本机助手已安装。请重新加载浏览器扩展。已注册扩展：'+ids.join('、'));return;}
 if(args[0]==='--serve-files'){requireAvailableOj(readPreferences());try{await require('./files-server').serveFiles(getSecret());}catch(e){if(e.code==='EADDRINUSE')throw Error('文件助手端口 27122 已被占用；若助手已在运行，无需再次启动。');throw e;}return;}
 if(!args.length||args.includes('--help')){const mode=ojModeFor(readPreferences());console.log('当前 OJ：'+mode.name+(mode.available?'':'（功能暂未实现，请运行 oj CF）')+'\noj CF / oj qoj / oj nowcoder：切换 OJ 模式\nsubmit A.cpp [-y | -n] [-c 题号] [--lang 编译器名称片段]\n-y 直接确认提交；-n 取消；-c -1A 修改默认题号为 1A（也接受 -c 1A 或题目链接）\nsubmit A.cpp -c -1A -y：保存默认题号并直接提交，无需输入确认\n选项写在同一条 submit 命令中，不使用 && 连接\nsubmit status：查看最近 10 次提交和比赛统计\nsubmit clear：重置所有命令行状态（clear() 请加引号）\nsubmit --pair：显示浏览器扩展配对码\nsubmit --install-native [扩展ID]：一次性连接浏览器自动文件助手（无需常驻终端）\nsubmit --serve-files：旧版文件助手兼容入口\n浏览器需已运行；正常提交在后台完成，结果显示在终端。');return;}
 const options=parseSubmissionArgs(args);
 const state=readPreferences(),mode=requireAvailableOj(state);
 const file=resolveSourceFile(options.file,profileFor(state,mode.id)),target=options.problem===undefined?defaultFor(file,state,mode.id):undefined;
 const language=languageFor(file,state,mode.id);
 const spec={oj:mode.id,...(target?parseProblem(target,mode.id):{}),language:options.language||language,fileName:path.basename(file)};
 const source=options.answer==='n'?undefined:fs.readFileSync(file,'utf8');if(source!==undefined&&!source.trim())throw Error('源码为空');
 if(options.browser)console.log('后台模式使用已配对的浏览器，忽略 --browser。');
 let rl,confirmed,restoreInput;
 const confirmation=new AbortController();
 // Save a -c target before opening stdin, so piped confirmation is not consumed
 // while the preference write is waiting for its lock.
 const prompt={question:label=>{
  if(!rl){
   ({rl,restore:restoreInput}=openConfirmation());
   rl.on('SIGINT',()=>confirmation.abort());
  }
  return rl.question(process.stdout.isTTY?label:label.trimEnd()+'\n',{signal:confirmation.signal});
 }};
 try{
  if(options.answer!=='y'){
   console.log('── 提交 · '+mode.name+' ──');
   console.log(terminalMessage('文件',file));
   console.log(terminalMessage('模式',verdictModeFor(state)==='contest'?'比赛':'正常'));
  }
  confirmed=await confirmSubmission(prompt,spec,{saveProblem:value=>saveDefault(file,value,undefined,mode.id),answer:options.answer,problem:options.problem,log:options.answer==='y'?()=>{}:console.log});
 }catch(error){
  if(!confirmation.signal.aborted)throw error;
  if(process.stdout.isTTY)process.stdout.write('\n');
  if(spec.problem){
   const context=submissionStatusContext(readPreferences(),spec);
   const entry=submissionErrorEntry({submittedAt:Date.now(),problem:problemLabel(spec),file:spec.fileName,language:spec.language});
   await recordSubmission(context,entry.id,entry);
  }
  process.exitCode=130;
 }finally{
  if(rl)changeConsoleMode(rl,()=>rl.close());
  if(!confirmed)restoreInput?.();
 }
 if(confirmation.signal.aborted){
  // A pending Windows console read can keep Node alive after stdin is paused.
  if(restoreInput)process.exit(130);
  return;
 }
 if(!confirmed){
  console.log(terminalMessage('提交','已取消'));
  if(restoreInput)process.exit(0);
  return;
 }
 try{
  const confirmedState=await refreshSubmissionStatus(),current=profileFor(confirmedState,mode.id);
  spec.verdictMode=verdictModeFor(confirmedState);
  const statusContext=submissionStatusContext(confirmedState,spec);
  const view=createSubmissionView(spec,{board:current.contestBoard,context:statusContext});
  const monitor=runSubmission({secret:getSecret(),job:{...spec,source},context:statusContext},view);
  const saveLanguage=updateOjPreferences({languages:{...current.languages,[languageType(file)]:spec.language}},mode.id,undefined,statusContext.version)
   .catch(error=>view.notice('编译器偏好保存失败：'+error.message));
  process.exitCode=await monitor;
  await saveLanguage;
 }finally{restoreInput?.();}
 if(restoreInput)process.exit(process.exitCode);
}
if(require.main===module)main().catch(e=>{console.error(terminalMessage('错误',e.message));process.exitCode=1;});module.exports={parse,parseSubmissionArgs,confirmSubmission,resolveSourceFile};
