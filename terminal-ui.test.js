const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createSubmissionView,showSubmissionStatus}=require('./terminal-ui');

function capture(spec,{isTTY=false,columns=120,env={}}={}){
 const lines=[],errors=[];
 const view=createSubmissionView(spec,{
  output:{isTTY,columns,write:value=>lines.push(value)},
  error:{write:value=>errors.push(value)},
  env
 });
 return {view,lines,errors};
}

test('正常模式兼容旧版 CF 和 QOJ 事件，保留运行信息及多行 checker',()=>{
 const cf=capture({contest:'2278',problem:'F',language:'GNU G++23'});
 cf.view.event({message:'使用编译器：GNU G++23 14.2。正在提交。'});
 cf.view.event({message:'提交 101：Wrong answer on test 9 | 62 ms | 100 KB | 最后测试点 checker：expected A | B\nfound C',final:true,ok:true});
 assert.match(cf.lines.join(''),/Run ID #101.*题号 2278F.*结果 Wrong answer on test 9.*内存 100 KB.*时间 62 ms.*语言 GNU G\+\+23 14\.2/);
 assert.equal(cf.lines.at(-1),'最后测试点 checker  expected A | B\n  found C\n');
 assert.doesNotMatch(cf.lines.join(''),/\x1b|\r/);

 const qoj=capture({oj:'qoj',problem:'123',language:'C++23'});
 qoj.view.event({message:'使用 QOJ 编译器：C++ 23。正在提交。'});
 qoj.view.event({message:'提交 QOJ #102：WA | 分数：75 / 100 | 12ms | 4096kb | 最后普通测试点 Test #25 checker：无法得知结果',final:true,ok:true});
 assert.match(qoj.lines.join(''),/Run ID #102.*题号 QOJ #123.*结果 WA.*内存 4096kb.*时间 12ms.*语言 C\+\+ 23.*分数 75 \/ 100/);
 assert.equal(qoj.lines.at(-1),'最后普通测试点 Test #25 checker  无法得知结果\n');
});

test('比赛模式在终端覆盖评测进度且不显示测试详情',()=>{
 const {view,lines,errors}=capture({contest:'2278',problem:'F',language:'GNU G++23',verdictMode:'contest'},{isTTY:true,env:{NO_COLOR:''}});
 view.status('等待浏览器领取');
 view.event({message:'提交编号：101（已核对账号、题号、编译器及新编号）。'});
 view.event({message:'评测：Running on test 9'});
 view.event({message:'提交 101：Wrong answer on test 9 | 62 ms | 100 KB | 最后测试点 checker：expected A',final:true,ok:true});
 assert.equal(lines.filter(line=>line.includes('Pending')).length,1);
 assert.ok(lines.includes('\r\x1b[2K'));
 assert.match(lines.at(-1),/Run ID #101.*结果 WRONG-ANSWER/);
 assert.doesNotMatch(lines.join(''),/test 9|62 ms|100 KB|checker|\x1b\[\d+m/);
 view.event({message:'等待评测超时，结果未知。',final:true,ok:false});
 assert.match(errors.join(''),/错误  等待评测超时/);
});
test('比赛结果按规则着色，QOJ 的复合结果整条为黄色',()=>{
 for(const [oj,verdict,label,color] of [
  ['cf','Accepted','CORRECT',32],['cf','TLE','TIME-LIMIT',31],['cf','RE','RUN-ERROR',31],
  ['cf','Wrong answer on test 9','WRONG-ANSWER',31],['qoj','WA','WRONG-ANSWER',31],
  ['cf','MLE','MEMORY-LIMIT',31],['cf','ILE','IDLENESS-LIMIT',31],['cf','CE','COMPILATION-ERROR',33],
  ['cf','Compilation error','COMPILATION-ERROR',33],['qoj','CE','COMPILATION-ERROR',33],['qoj','Compile Error','COMPILATION-ERROR',33],
  ['cf','Pretests passed','UNKNOW-ERROR',33],['qoj','TL','TIME-LIMIT',31],['qoj','AC，TL','CORRECT, TIME-LIMIT',33],
  ['qoj','CORRECT, TIME-LIMIT','CORRECT, TIME-LIMIT',33],['qoj','AC, WA','CORRECT, WRONG-ANSWER',33]
 ]){
  const {view,lines}=capture({oj,contest:'42',problem:'1',language:'C++',verdictMode:'contest'},{isTTY:true});
  view.event({message:'提交 '+(oj==='qoj'?'QOJ #':'')+'101：'+verdict,final:true,ok:true});
  assert.ok(lines.at(-1).includes('\x1b['+color+'m'+label+'\x1b[0m'),verdict);
 }
});

test('Pending 前的旋转符会改变，收到结果后停止动画，重定向时输出纯文本',async()=>{
 const wait=()=>new Promise(resolve=>setTimeout(resolve,260));
 const spec={contest:'2278',problem:'F',language:'GNU G++23',verdictMode:'contest'};
 const tty=capture(spec,{isTTY:true});
 tty.view.event({message:'提交编号：101'});
 await wait();
 assert.equal(tty.lines.filter(line=>line.includes('Pending')).length,1);
 assert.equal(tty.lines.filter(line=>line.includes('\x1b[2K')).length,0);
 assert.ok(tty.lines.some(line=>/^\x1b\[9D.*\x1b\[8C$/.test(line)));
 tty.view.event({message:'提交 101：CORRECT',final:true,ok:true});
 const length=tty.lines.length;
 const redirected=capture(spec);
 redirected.view.event({message:'提交编号：101'});
 await wait();
 assert.equal(tty.lines.length,length);
 assert.deepEqual(redirected.lines,['Pending\n']);
});

test('填写表单和点击按钮后等待确认，核对提交编号后才开始 pending',()=>{
 for(const oj of ['cf','qoj']){
  const {view,lines}=capture({oj,contest:'42',problem:'A',language:'C++23',verdictMode:'contest'});
  view.status('等待浏览器领取');
  view.event({message:oj==='qoj'?'使用 QOJ 编译器：C++23。正在提交。':'使用编译器：GNU G++23。正在提交。'});
  view.event({message:'已点击提交，正在读取网页上的提交记录和实时评测结果。'});
  view.event({message:'pending'});
  view.event({message:'评测：Running on test 1'});
  assert.deepEqual(lines,['Connecting\n','Submitting\n']);
  view.event({message:oj==='qoj'?'QOJ 提交编号：102':'提交编号：102'});
  assert.equal(lines.at(-1),'Pending\n');
 }
});

test('两种模式的 Connecting、Submitting 和评测阶段均仅旋转前置符号',async()=>{
 for(const verdictMode of ['normal','contest']){
  const {view,lines}=capture({contest:'42',problem:'A',verdictMode},{isTTY:true,env:{NO_COLOR:''}});
  try{
   for(const [label,enter] of [
    ['Connecting',()=>view.status('Connecting')],
    ['Submitting',()=>view.status('浏览器已领取，正在打开提交页')],
    ['Pending',()=>view.event({message:'提交编号：102'})],
    [verdictMode==='contest'?'Pending':'Running on test 3',()=>view.event({message:'评测：Running on test 3',submissionId:102})]
   ]){
    enter();
    const offset=lines.length;
    await new Promise(resolve=>setTimeout(resolve,150));
    const tail=(' '+label).length;
    const ticks=lines.slice(offset);
    assert.ok(ticks.length>0,label+' 应继续旋转');
    assert.ok(ticks.every(line=>new RegExp('^\\x1b\\['+(tail+1)+'D.\\x1b\\['+tail+'C$').test(line)),label+' 只旋转首个字符');
   }
   assert.equal(lines.filter(line=>line.includes('Connecting')).length,1);
   assert.equal(lines.filter(line=>line.includes('Submitting')).length,1);
   assert.equal(lines.filter(line=>line.includes('Pending')).length,1);
   if(verdictMode==='contest')assert.doesNotMatch(lines.join(''),/test 3/);
   else assert.match(lines.join(''),/Running on test 3/);
  }finally{view.close();}
  const count=lines.length;
  await new Promise(resolve=>setTimeout(resolve,150));
  assert.equal(lines.length,count,'关闭视图后动画应停止');
 }
});

test('合并常规准备消息，进度不会因迟到消息回退，正常模式保留测试点',()=>{
 for(const oj of ['cf','qoj']){
  const {view,lines}=capture({oj,contest:'42',problem:'A'});
  view.status('Connecting');
  view.status('等待浏览器领取');
  view.status('浏览器已领取，正在打开提交页');
  view.event({message:'通过正常网页记录提交前的编号，不使用后台抓取请求。'});
  view.event({message:'正在读取 QOJ 当前登录账号及提交前编号。'});
  view.event({message:'已通过 QOJ 正常提交记录页记录提交前编号。'});
  view.event({message:'使用编译器：GNU G++23。正在提交。',phase:'submitting'});
  view.event({message:'已点击提交，正在读取网页上的提交记录和实时评测结果。'});
  view.event({message:'评测：Running on test 1'});
  assert.deepEqual(lines,['Connecting\n','Submitting\n']);
  view.event({message:'评测：Running on test 2',submissionId:'102'});
  view.status('等待浏览器领取');
  view.event({message:'提交编号：102'});
  view.event({message:'使用编译器：GNU G++23。正在提交。',phase:'submitting'});
  assert.deepEqual(lines,['Connecting\n','Submitting\n','Pending\n','Running on test 2\n']);
 }
});

test('页面验证提示和错误保留原文，报错后停止旋转',async()=>{
 const {view,lines,errors}=capture({contest:'42',problem:'A'},{isTTY:true,env:{NO_COLOR:''}});
 view.status('Connecting');
 view.notice('页面需要登录或网页验证，请在浏览器完成。');
 assert.equal(lines.at(-1),'提示  页面需要登录或网页验证，请在浏览器完成。\n');
 view.status('Submitting');
 view.event({message:'网页等待超时，请核对网站记录后重试。',final:true,ok:false});
 assert.deepEqual(errors,['错误  网页等待超时，请核对网站记录后重试。\n']);
 const count=lines.length;
 await new Promise(resolve=>setTimeout(resolve,150));
 assert.equal(lines.length,count);
});

test('checker 无详情的最终事件也会停止动画',async()=>{
 const {view,lines}=capture({contest:'42',problem:'A'},{isTTY:true});
 const message='提交 102：Accepted | 31 ms | 0 KB';
 view.event({message,phase:'judged'});
 view.event({message,final:true,ok:true});
 const count=lines.length;
 await new Promise(resolve=>setTimeout(resolve,150));
 assert.equal(lines.length,count);
 assert.equal(lines.filter(line=>line.includes('Run ID')).length,1);
});
test('比赛状态栏中通过为绿、尝试未通过为红、零次尝试无色',()=>{
 const lines=[];
 showSubmissionStatus({
  site:{id:'cf',name:'Codeforces'},contest:true,history:[],
  board:{section:'gym',contest:'106725',problems:[
   {index:'A',tries:2,solved:true},{index:'B',tries:1,solved:false},{index:'C',tries:0,solved:false}
  ]}
 },{output:{isTTY:true,columns:100,write:line=>lines.push(line)},env:{}});
 assert.match(lines[0],/\x1b\[97;41m +A +\x1b\[0m│\x1b\[30;102m +B +\x1b\[0m│\x1b\[97;44m +C +\x1b\[0m/);
 assert.match(lines[0],/│\x1b\[30;102m +2 tries +\x1b\[0m│\x1b\[97;41m +1 try +\x1b\[0m│ +│/);
});

test('等待结果的题目蓝色 pending，提交记录灰色 pending 或 UNKNOW，已通过的题目保持绿色',()=>{
 const lines=[];
 showSubmissionStatus({
  site:{id:'qoj',name:'QOJ'},contest:true,
  board:{contest:'42',problems:[
   {index:'A',tries:1,solved:false,pending:true,headerColor:'30;48;2;240;190;190'},
   {index:'B',tries:2,solved:true,pending:true,headerColor:'30;48;2;190;240;190'}
  ]},
  history:[{id:'103',state:'pending',verdict:'pending'},{id:'102',state:'unknown',verdict:'UNKNOW'},{id:'101',verdict:'CORRECT'}]
 },{output:{isTTY:true,columns:100,write:line=>lines.push(line)},env:{}});
 const output=lines.join('');
 assert.match(output,/\x1b\[30;48;2;240;190;190m +A +\x1b\[0m/);
 assert.match(output,/\x1b\[97;44m +pending 1 try +\x1b\[0m/);
 assert.match(output,/\x1b\[30;102m +2 tries +\x1b\[0m/);
 assert.match(output,/\x1b\[90mpending\x1b\[0m/);
 assert.match(output,/\x1b\[90mUNKNOW\x1b\[0m/);
 assert.match(output,/\x1b\[32mCORRECT\x1b\[0m/);
});

test('普通模式四列保留评测原文及颜色，语言列按显示宽度对齐',()=>{
 let output='';
 showSubmissionStatus({site:{id:'cf',name:'Codeforces'},contest:false,history:[
  {id:'102',problem:'42A',language:'GNU\u00a0G++23',verdict:'Accepted',time:'140\u00a0ms',memory:'47000 KB',submittedAt:Date.parse('2026-11-11T09:23:00+08:00')},
  {id:'101',problem:'42B',language:'Python 3',verdict:'Wrong answer on test 2',time:'781 ms',memory:'31300 KB',submittedAt:Date.parse('2026-11-11T09:21:00+08:00')}
 ]},{output:{isTTY:true,columns:120,write:value=>{output+=value;}},env:{}});
 assert.match(output,/42A.*GNU G\+\+23.*\x1b\[32mAccepted\x1b\[0m/);
 assert.match(output,/42B.*Python 3.*\x1b\[31mWrong answer on test 2\x1b\[0m/);
 assert.doesNotMatch(output,/提交编号|文件|耗时|内存|140 ms|781 ms|47000 KB/);
 const rows=output.replace(/\x1b\[\d+m/g,'').split('\n').filter(line=>line.startsWith('2026-'));
 const separators=row=>Array.from(row.matchAll(/\|/g),match=>match.index);
 assert.deepEqual(separators(rows[0]),separators(rows[1]));
});

test('CF 与 QOJ 的已有编译错误记录切换到比赛模式显示黄色 COMPILATION-ERROR',()=>{
 for(const site of [{id:'cf',name:'Codeforces'},{id:'qoj',name:'QOJ'}]){
  const history=[{id:'101',state:'final',verdict:'UNKNOW-ERROR',rawVerdict:site.id==='cf'?'Compilation error':'CE',time:'0 ms',memory:'0 KB'}];
  for(const contest of [false,true,false]){
   let output='';
   showSubmissionStatus({site,contest,history},{output:{isTTY:true,columns:120,write:value=>output+=value},env:{}});
   assert.ok(output.includes('\x1b[33m'+(contest?'COMPILATION-ERROR':history[0].rawVerdict)+'\x1b[0m'));
   assert.doesNotMatch(output,/UNKNOW-ERROR/);assert.match(output,/时间 +\| +题号 +\| +语言 +\| +结果/);
  }
 }
});

test('先输出评测结论，checker 返回后只补充详情',()=>{
 const {view,lines}=capture({contest:'42',problem:'A',language:'GNU G++23'});
 const message='提交 102：Accepted | 31 ms | 0 KB';
 view.event({message,phase:'judged'});
 assert.match(lines.join(''),/Run ID #102.*Accepted[\s\S]*正在读取 checker/);
 view.event({message:message+' | 最后测试点 checker：ok',final:true,ok:true});
 assert.equal(lines.filter(line=>line.includes('Run ID #102')).length,1);
 assert.equal(lines.at(-1),'最后测试点 checker  ok\n');
});

test('快捷键计时的逐题栏显示过题时间与总罚时，历史按所属场次显示相对或绝对时间',()=>{
 const startedAt=Date.parse('2026-11-11T09:00:00+08:00');
 const data={site:{id:'cf',name:'Codeforces'},contest:false,board:{id:'timed',contest:'42',startedAt,problems:[
  {index:'A',tries:2,solved:true,solvedMinutes:23,penaltyMinutes:43},
  {index:'B',tries:1,solved:true,solvedMinutes:38,penaltyMinutes:38},
  {index:'C',tries:2,solved:false}
 ]},history:[
  {id:'102',boardId:'timed',submittedAt:startedAt+23*60000+7000,problem:'42A',verdict:'Accepted'},
  {id:'101',boardId:'prior',submittedAt:startedAt-60000,problem:'41A',verdict:'Accepted'},
  {id:'100',problem:'41A',verdict:'Accepted'}
 ]};
 let output='';const terminal={output:{write:value=>{output+=value;}}};
 showSubmissionStatus(data,terminal);
 assert.match(output,/│ +罚时 +│ +A +│/);
 assert.match(output,/│ +81 +│ +23 +│ +38 +│ +│/);
 assert.match(output,/时间 +\| +题号 +\| +语言 +\| +结果/);
 assert.match(output,/\+00:23:07 +\| +A +\|/);
 assert.match(output,/2026-11-11 08:59.*41A/);
 assert.match(output,/时间未知.*41A/);
 assert.doesNotMatch(output,/Codeforces|42A|#102|#101|#100/);
 output='';showSubmissionStatus({...data,board:undefined},terminal);
 assert.match(output,/2026-11-11 09:23.*42A/);
});

test('三站 Dashboard 队列用本场相对时间和对应题号颜色，只有第四列随模式变化',()=>{
 const start=Date.parse('2026-11-26T09:00:00+08:00'),color='30;48;2;240;180;80';
 for(const site of [{id:'cf',name:'Codeforces'},{id:'qoj',name:'QOJ'},{id:'nowcoder',name:'Nowcoder'}]){
  const target=site.id==='cf'?'42A':site.id==='qoj'?'https://qoj.ac/contest/42/problem/123':'https://ac.nowcoder.com/acm/contest/42/A';
  const label=site.id==='cf'?'42A':site.id==='qoj'?'QOJ #123 / 比赛 42':'Nowcoder 42A';
  const data={site,addition:{kind:'contest'},board:{id:'board',contest:'42',startedAt:start,problems:[{index:'A',target,headerColor:color,tries:1,solved:false}]},history:[
   {id:'101',sourceKind:'contest',boardId:'board',target,problem:label,file:'A.cpp',submittedAt:start+125000,language:'C++23',verdict:'Wrong answer on test 2',time:'31 ms',memory:'0 KB',score:'75'}
  ]};
  const rows=[];
  for(const contest of [false,true,false]){
   let output='';showSubmissionStatus({...data,contest},{output:{isTTY:true,columns:120,write:value=>output+=value},env:{}});
   const row=output.split('\n').find(line=>line.startsWith('+00:02:05'));
   assert.ok(row);assert.ok(row.includes('\x1b['+color+'m A \x1b[0m'));
   assert.ok(output.split('\x1b['+color+'m').length>=3,'题号底色与上方题目栏相同');
   const cells=row.split(/  \|  /);assert.equal(cells.length,4);rows.push(cells);
   assert.equal(cells[2].trim(),'C++23');assert.match(cells[3],contest?/WRONG-ANSWER/:/Wrong answer on test 2/);
   assert.doesNotMatch(output,/Codeforces|QOJ|Nowcoder|42A|123|#101|A\.cpp|31 ms|0 KB|分数/);
   assert.match(output.split('\n').at(-2),/^当前用时 \d+:\d\d:\d\d$/);
  }
  assert.deepEqual(rows[0].slice(0,3),rows[1].slice(0,3));assert.deepEqual(rows[0],rows[2]);
 }
});

test('题目页导入后保持实际时间和完整题号，contest 只改变第四列',()=>{
 const start=Date.parse('2026-11-26T09:00:00+08:00');
 for(const [site,label,target] of [
  [{id:'cf',name:'Codeforces'},'Gym 106725A','https://codeforces.com/gym/106725/problem/A'],
  [{id:'qoj',name:'QOJ'},'QOJ #123 / 比赛 42','https://qoj.ac/contest/42/problem/123'],
  [{id:'nowcoder',name:'Nowcoder'},'Nowcoder 42A','https://ac.nowcoder.com/acm/contest/42/A']
 ]){
  const board={id:'old-board',contest:'42',startedAt:start,problems:[{index:'A',target,tries:0,solved:false,headerColor:'97;44'}]};
  const data={site,addition:{kind:'problem'},board,history:[{id:'101',boardId:board.id,sourceKind:'problem',target,problem:label,submittedAt:start+125000,language:'C++23',verdict:'Wrong answer on test 2'}]};
  const rows=[];
  for(const contest of [false,true]){
   let output='';showSubmissionStatus({...data,contest},{output:{isTTY:true,columns:120,write:value=>output+=value},env:{}});
   const row=output.split('\n').find(line=>line.startsWith('2026-11-26 09:02'));
   assert.ok(row);const cells=row.split(/  \|  /);assert.equal(cells.length,4);rows.push(cells);
   assert.equal(cells[1].trim(),label);assert.equal(cells[2].trim(),'C++23');assert.doesNotMatch(cells[1],/\x1b/);
   assert.match(cells[3],contest?/WRONG-ANSWER/:/Wrong answer on test 2/);
  }
  assert.deepEqual(rows[0].slice(0,3),rows[1].slice(0,3));
 }
});

test('本场之外和题目页的记录不误用同名字母或本场颜色，旧记录没有语言时显示横线',()=>{
 const start=Date.parse('2026-11-26T09:00:00+08:00'),data={site:{id:'cf',name:'Codeforces'},contest:false,addition:{kind:'contest'},
  board:{id:'new',contest:'42',startedAt:start,problems:[{index:'A',target:'42A',tries:0,solved:false,headerColor:'97;44'}]},history:[
   {id:'103',boardId:'prior',target:'41A',problem:'41A',language:'Python 3',submittedAt:start+1000,verdict:'Accepted'},
   {id:'102',boardId:'new',sourceKind:'problem',target:'42A',problem:'42A',submittedAt:start+2000,verdict:'Accepted'}
  ]};
 let output='';showSubmissionStatus(data,{output:{isTTY:true,columns:120,write:value=>output+=value},env:{}});
 const rows=output.split('\n').filter(line=>line.startsWith('2026-11-26'));
 assert.equal(rows.length,2);assert.equal(rows[0].split(/  \|  /)[1].trim(),'41A');assert.equal(rows[1].split(/  \|  /)[1].trim(),'42A');
 assert.equal(rows[1].split(/  \|  /)[2].trim(),'-');
 assert.ok(rows.every(row=>!row.split(/  \|  /)[1].includes('\x1b')));
});
