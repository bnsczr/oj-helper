'use strict';
const fs=require('node:fs/promises'),path=require('node:path');
const {nowcoderTarget,nowcoderDashboard}=require('./extension/nowcoder');
const {preferencesFile,readPreferences,profileFor,profilePatch,updatePreferences,withStateLock,fileKey,sequenceName,newContestBoard,verdictModeFor}=require('./preferences');
const {pendingImport,snapshotSources,sourceVersion,writeImportedSource,preservedSourceWarning}=require('./files-server');
const {DEFAULT_INITIAL_CONTENT}=require('./extension/template');
const {appendSamples}=require('./samples');
async function createNowcoderFiles(message,stateFile=preferencesFile,{importId,finishId,startedAt}={}){
 const {directory}=message;
 if(typeof directory!=='string'||!path.isAbsolute(directory))throw Error('保存目录必须是绝对路径。');
 if(!(await fs.stat(directory)).isDirectory())throw Error('保存目录不存在。');
 const initial=message.initialContent??DEFAULT_INITIAL_CONTENT;
 if(typeof initial!=='string')throw Error('初始内容必须是文本。');
 const dashboard=message.action==='nowcoder-create-dashboard'?nowcoderDashboard(message.url):null;
 if(message.action==='nowcoder-create-dashboard'&&!dashboard)throw Error('牛客比赛链接无效。');
 const input=dashboard?message.problems:[message.problem];
 if(!Array.isArray(input)||!input.length)throw Error('牛客题目列表为空。');
 const seen=new Set();
 const prepared=input.map(item=>{
  const target=nowcoderTarget(item?.url),index=item.index||target.problem;
  if(index!==target.problem||dashboard&&target.contest!==dashboard.contest||seen.has(index))throw Error('牛客比赛题号重复或不属于当前比赛。');
  seen.add(index);
  if(!importId&&(typeof item.statement!=='string'||!item.statement.trim()||!Array.isArray(item.samples)))throw Error('牛客题面或样例尚未读取完整。');
  return {...item,target,index,defaultProblem:target.url};
 });
 return withStateLock(stateFile,async()=>{
  const state=readPreferences(stateFile),profile=profileFor(state,'nowcoder');
  const url=dashboard?.url||prepared[0].target.url,kind=dashboard?'contest':'problem';
  const plan=pendingImport(state,'nowcoder',finishId,url,directory,kind);
  const mappingOnly=!plan&&verdictModeFor(state)==='contest',writeFiles=!mappingOnly&&!importId;
  const old=profile.assignments?.[fileKey(directory)]||{next:0,problems:{}},assigned=dashboard?{}:{...old.problems};let next=dashboard?0:old.next;
  const fileProblems={...profile.fileProblems},warnings=[];
  for(const item of prepared){
   const known=assigned[item.target.url];
   while(!dashboard&&!mappingOnly&&!known&&Object.values(assigned).includes(sequenceName(next)))next++;
   item.name=dashboard||mappingOnly?item.index+'.cpp':known||sequenceName(next++);
   item.path=path.join(directory,item.name);
   for(const key of Object.keys(assigned))if(assigned[key]===item.name)delete assigned[key];
   assigned[item.target.url]=item.name;fileProblems[fileKey(item.path)]=item.defaultProblem;
  }
  const sourceVersions=importId&&!mappingOnly?await snapshotSources(prepared):undefined;
  const files=[];
  for(const item of prepared){
   const existed=writeFiles?await sourceVersion(item.path)!==null:false;
   const written=writeFiles&&await writeImportedSource(item,appendSamples(initial,item.samples),plan);
   if(writeFiles&&!written)warnings.push(preservedSourceWarning(item));
   files.push({name:item.name,path:item.path,defaultProblem:item.defaultProblem,existed,sampleCount:written?item.samples.length:0});
  }
  const addition={oj:'nowcoder',kind,section:'contest',contest:prepared[0].target.contest,problem:dashboard?undefined:prepared[0].target.problem,
   url,directory,statement:importId?null:prepared.map(item=>item.statement).join('\n\n---\n\n'),
   importId:plan?.importId??importId,startedAt:plan?.startedAt??startedAt,sourceVersions};
  const patch=plan?{lastAddition:addition}:{lastAddition:addition,defaultProblem:files.at(-1).defaultProblem,fileProblems,
   assignments:{...profile.assignments,[fileKey(directory)]:{next,problems:assigned}},
   contestBoard:dashboard?newContestBoard(addition,prepared.map(item=>({index:item.index,target:item.defaultProblem})),importId):profile.contestBoard};
  updatePreferences({...(!plan?{activeOj:'nowcoder'}:{}),...profilePatch(state,patch,'nowcoder')},stateFile);
  return {oj:'nowcoder',...(dashboard?{contest:dashboard.contest,files}:files[0]),addition,mappingOnly,importId,warnings};
 });
}
module.exports={createNowcoderFiles};
