const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const {parseSubmissionArgs,confirmSubmission}=require('./cli');
const {fileKey}=require('./preferences');

test('提交选项允许文件名前后使用，识别带连字符的目标及原有语言选项',()=>{
 assert.deepEqual(parseSubmissionArgs(['A.cpp','-c','-1A','-y','--lang','GNU G++23']),{file:'A.cpp',problem:'1A',answer:'y',language:'GNU G++23'});
 assert.deepEqual(parseSubmissionArgs(['-n','-c','1A','A.cpp']),{answer:'n',problem:'1A',file:'A.cpp'});
 assert.equal(parseSubmissionArgs(['A.cpp','-c','https://qoj.ac/contest/42/problem/123']).problem,'https://qoj.ac/contest/42/problem/123');
 assert.equal(parseSubmissionArgs(['--browser','edge','A.cpp']).browser,'edge');
 for(const args of [['A.cpp','-y','-n'],['A.cpp','-n','-y'],['A.cpp','-c'],['A.cpp','-c','-y'],['A.cpp','--lang'],['A.cpp','-c','1A','-c','2B'],['-y'],['A.cpp','B.cpp'],['A.cpp','-unknown']])assert.throws(()=>parseSubmissionArgs(args),undefined,args.join(' '));
});

test('选项确认不询问输入，修改题号后保存，缺少题号不能用 -y 提交',async()=>{
 const prompt={question:()=>assert.fail('快捷选项不应请求终端输入')},saved=[];
 const spec={oj:'cf',section:'gym',contest:'106725',problem:'A',language:'GNU G++23'};
 assert.equal(await confirmSubmission(prompt,spec,{answer:'y',problem:'1A',saveProblem:value=>saved.push(value),log:()=>{}}),true);
 assert.equal(spec.section,undefined);assert.equal(spec.contest,'1');assert.equal(spec.problem,'A');assert.deepEqual(saved,['1A']);
 assert.equal(await confirmSubmission(prompt,spec,{answer:'n',problem:'2B',saveProblem:value=>saved.push(value),log:()=>{}}),false);
 assert.deepEqual(saved,['1A','2B']);
 await assert.rejects(confirmSubmission(prompt,{oj:'cf'},{answer:'y',log:()=>{}}),/没有默认题号/);
 const qoj={oj:'qoj'};
 assert.equal(await confirmSubmission(prompt,qoj,{answer:'y',problem:'123',saveProblem:value=>saved.push(value),log:()=>{}}),true);
 assert.equal(qoj.problem,'123');assert.equal(saved.at(-1),'123');
});

function fixture(run){
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'oj-cli-options-'));
 const tool=path.join(directory,'tool'),source=path.join(directory,'A.cpp'),stateFile=path.join(tool,'.submit-preferences.json');
 fs.mkdirSync(path.join(tool,'extension'),{recursive:true});fs.writeFileSync(source,'int main(){}');
 for(const name of ['cli.js','preferences.js','bridge.js','wakeup.js','terminal-ui.js','extension/verdict.js','extension/qoj.js','extension/nowcoder.js'])fs.copyFileSync(path.join(__dirname,name),path.join(tool,name));
 // Exercise the real CLI and preference persistence while keeping all test
 // submissions local; the browser runner is replaced only in this temp copy.
 fs.writeFileSync(path.join(tool,'submission-runner.js'),'exports.runSubmission=async ({job})=>{console.log("TEST_JOB "+JSON.stringify(job));return 0;};');
 const set=state=>fs.writeFileSync(stateFile,JSON.stringify(state));
 const state=()=>JSON.parse(fs.readFileSync(stateFile,'utf8'));
 const invoke=(args,input)=>{
  const result=spawnSync(process.execPath,[path.join(tool,'cli.js'),...args],{cwd:directory,input,encoding:'utf8',timeout:10000});
  assert.ifError(result.error);return result;
 };
 try{return run({directory,tool,source,stateFile,set,state,invoke});}finally{fs.rmSync(directory,{recursive:true,force:true});}
}
const readJob=result=>JSON.parse(/^TEST_JOB (.+)$/m.exec(result.stdout)?.[1]);

test('真实 CLI 的 -y 无需 stdin，-c 更新逐文件默认题号后用于本次和下次提交',()=>fixture(({source,set,state,invoke})=>{
 set({defaultProblem:'2285E',verdictMode:'contest'});
 let result=invoke(['A.cpp','-c','-1A','-y','--lang','GNU G++20']);
 assert.equal(result.status,0,result.stderr);assert.doesNotMatch(result.stdout,/确认提交\s+\[y\]|── 提交|文件  |模式  |题号  |语言  |默认题号已保存/);
 const job=readJob(result);assert.equal(job.contest,'1');assert.equal(job.problem,'A');assert.equal(job.language,'GNU G++20');assert.equal(job.verdictMode,'contest');
 assert.equal(state().defaultProblem,'1A');assert.equal(state().fileProblems[fileKey(source)],'1A');
 result=invoke(['-y','A.cpp']);assert.equal(result.status,0,result.stderr);assert.equal(readJob(result).contest,'1');assert.equal(readJob(result).problem,'A');
}));

test('-c 单独使用仍需确认，-n 不提交，配合 -c 时保留新默认题号',()=>fixture(({source,tool,set,state,invoke})=>{
 set({defaultProblem:'1A'});
 let result=invoke(['A.cpp','-c','-2B'],'n\n');assert.equal(result.status,0,result.stderr);
 assert.match(result.stdout,/确认提交/);assert.match(result.stdout,/已取消/);assert.equal(state().fileProblems[fileKey(source)],'2B');assert.doesNotMatch(result.stdout,/TEST_JOB/);
 assert.match(result.stdout,/语言  C\+\+23\n/);
 result=invoke(['A.cpp','-c','-3C','-n']);assert.equal(result.status,0,result.stderr);
 assert.doesNotMatch(result.stdout,/确认提交/);assert.equal(state().defaultProblem,'3C');assert.doesNotMatch(result.stdout,/TEST_JOB/);
 fs.unlinkSync(source);
 result=invoke(['A.cpp','-n']);assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/已取消/);
 assert.equal(fs.existsSync(path.join(tool,'.bridge-secret')),false);
}));

test('缺少默认题号、选项冲突或源码无效时 -y 不会发起提交',()=>fixture(({source,tool,set,stateFile,invoke})=>{
 set({});const before=fs.readFileSync(stateFile,'utf8');
 for(const args of [['A.cpp','-y'],['A.cpp','-c','-1A','-y','-n'],['A.cpp','-c','-bad','-y']]){
  const result=invoke(args);assert.equal(result.status,1);assert.doesNotMatch(result.stdout,/TEST_JOB/);
  assert.equal(fs.readFileSync(stateFile,'utf8'),before);assert.equal(fs.existsSync(path.join(tool,'.bridge-secret')),false);
 }
 fs.writeFileSync(source,' ');
 const empty=invoke(['A.cpp','-c','-1A','-y']);assert.equal(empty.status,1);assert.match(empty.stderr,/源码为空/);assert.doesNotMatch(empty.stdout,/TEST_JOB/);
 const unsupported=invoke(['answer.txt','--lang','GNU G++23','-y']);assert.equal(unsupported.status,1);assert.match(unsupported.stderr,/不支持的文件类型/);assert.doesNotMatch(unsupported.stdout,/TEST_JOB/);
 assert.equal(fs.readFileSync(stateFile,'utf8'),before);assert.equal(fs.existsSync(path.join(tool,'.bridge-secret')),false);
}));

test('QOJ 的 -c 支持数字题号及比赛链接，与 CF 的默认题号相互隔离',()=>fixture(({source,set,state,invoke})=>{
 set({activeOj:'qoj',defaultProblem:'1A',qoj:{defaultProblem:'100'}});
 let result=invoke(['A.cpp','-c','-123','-y']);assert.equal(result.status,0,result.stderr);
 assert.equal(readJob(result).oj,'qoj');assert.equal(readJob(result).problem,'123');assert.equal(state().defaultProblem,'1A');assert.equal(state().qoj.defaultProblem,'123');
 const url='https://qoj.ac/contest/42/problem/124';result=invoke(['A.cpp','-y','-c',url]);assert.equal(result.status,0,result.stderr);
 assert.equal(readJob(result).contest,'42');assert.equal(readJob(result).problem,'124');assert.equal(state().qoj.fileProblems[fileKey(source)],url);
}));

test('牛客真实 CLI 支持 -c、-y 和独立语言设置，提交目标不混入 CF/QOJ',()=>fixture(({set,state,invoke})=>{
 set({activeOj:'nowcoder',defaultProblem:'1A',qoj:{defaultProblem:'123'},nowcoder:{defaultProblem:'142560A'}});
 const result=invoke(['A.cpp','-c','-142560B','-y']);assert.equal(result.status,0,result.stderr);
 const job=readJob(result);assert.equal(job.oj,'nowcoder');assert.equal(job.problem,'B');assert.equal(job.contest,'142560');assert.equal(job.url,'https://ac.nowcoder.com/acm/contest/142560/B');
 assert.equal(job.language,'C++(g++ 13)');assert.equal(state().nowcoder.defaultProblem,job.url);assert.equal(state().defaultProblem,'1A');assert.equal(state().qoj.defaultProblem,'123');
}));
