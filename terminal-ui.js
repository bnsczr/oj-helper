'use strict';
const {stripVTControlCharacters}=require('node:util');
const {contestReport}=require('./extension/verdict');

function clean(text){
 return stripVTControlCharacters(String(text)).replace(/\r\n?/g,'\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g,'');
}

function problemLabel(spec){
 if(!spec.problem)return '没有默认题号，请点击 c 修改默认题号';
 if(spec.oj==='qoj')return 'QOJ #'+spec.problem+(spec.contest?' / 比赛 '+spec.contest:'');
 if(spec.oj==='nowcoder')return 'Nowcoder '+spec.contest+spec.problem;
 if(spec.section==='gym')return 'Gym '+spec.contest+spec.problem;
 return spec.contest+spec.problem;
}

function languageLabel(value){
 const text=clean(value??'').trim().replace(/\s+/g,' ');
 if(/\b(?:c|g|clang)\+\+/i.test(text)){
  // Compiler versions such as C++(g++ 13) do not identify the language standard.
  const standard=/\bc\+\+\s*(98|03|11|14|17|20|23|26)\b/i.exec(text)
   ||/\bg\+\+\s*(98|03|11|14|17|20|23|26)\b/i.exec(text.split(/[(（]/,1)[0]);
  return 'C++'+(standard?.[1]??'');
 }
 const cStandard=/\bc\s*(89|90|95|99|11|17|18|23)\b/i.exec(text);
 if(cStandard)return 'C'+cStandard[1];
 if(/^(?:(?:GNU\s+)?GCC\b|(?:GNU\s+)?C(?=\s|$|[(（])|clang\b)/i.test(text))return 'C';
 const runtime=/\b(python|pypy|java|openjdk|rust)(?![a-z])\s*(\d+(?:\.\d+)*)?/i.exec(text);
 if(!runtime)return text||'-';
 const names={python:'Python',pypy:'Python',java:'Java',openjdk:'Java',rust:'Rust'};
 return names[runtime[1].toLowerCase()]+(runtime[2]??'');
}

// CF and QOJ extensions already send these messages, including in older versions.
function readResult(message){
 const match=/^提交 (?:QOJ #)?(\d+)[：:]\s*([\s\S]+)$/.exec(clean(message));
 if(!match)return null;
 const [,id,body]=match;
 const checker=/ \| (最后(?:普通)?测试点(?: Test #\d+)? checker)[：:]\s*/i.exec(body);
 const fields=(checker?body.slice(0,checker.index):body).split(' | ');
 const verdict=fields.shift();
 return {
  id,verdict,checkerLabel:checker?.[1],checker:checker?body.slice(checker.index+checker[0].length):null,
  time:fields.find(field=>/^\d+(?:\.\d+)?\s*(?:ms|s)$/i.test(field)),
  memory:fields.find(field=>/^\d+(?:\.\d+)?\s*(?:[kmg]i?b|b)$/i.test(field)),
  score:fields.find(field=>/^分数[：:]/.test(field))?.replace(/^分数[：:]\s*/,''),
  extra:fields.filter(field=>!/^分数[：:]|^\d+(?:\.\d+)?\s*(?:ms|s|[kmg]i?b|b)$/i.test(field))
 };
}
function readSubmissionId(message){
 return /^(?:QOJ )?提交编号[：:]\s*(\d+)/.exec(message)?.[1];
}

function terminalMessage(label,message){
 return clean(message).split('\n').map((line,index)=>index?'  '+line:label+'  '+line).join('\n');
}

function changeConsoleMode(emitter,change){
 if(process.platform!=='win32')return change();
 // Windows pseudoconsoles can reject an explicit mode change during cleanup.
 const onError=error=>{if(error.code!=='EPERM'||error.syscall!=='setRawMode')throw error;};
 emitter.once('error',onError);
 try{return change();}
 finally{emitter.removeListener('error',onError);}
}

// Conservative width for deciding when overwriting a terminal line is safe.
function lineWidth(value){
 return Array.from(value,char=>char.charCodeAt(0)<128?1:2).reduce((a,b)=>a+b,0);
}
function terminalTint(output,env){
 const colored=output.isTTY&&env.TERM!=='dumb'&&env.NO_COLOR===undefined;
 return (value,color)=>colored&&color?'\x1b['+color+'m'+value+'\x1b[0m':value;
}
const problemHeaderColors=['97;41','30;102','97;44','97;45','97;40','30;103','97;104','97;101','97;42','30;47','30;43','30;106','30;105','97;46'];
function contestBoardLines(board,tint,columns){
 const penalty=board.startedAt?String(board.problems.reduce((total,problem)=>total+(problem.penaltyMinutes??0),0)):null;
 const penaltyWidth=penalty===null?0:Math.max(6,penalty.length+2);
 const cells=board.problems.map(({index,tries,solved,pending,headerColor,solvedMinutes},position)=>{
  const waiting=pending&&!solved;
  const marker=waiting?'P':'';
  const text=tries?(waiting?'pending ':'')+tries+(tries===1?' try':' tries'):'';
  const solvedTime=solved&&Number.isSafeInteger(solvedMinutes)?String(solvedMinutes):'';
  const failed=tries&&!solved&&!waiting;
  const color=solved?'30;102':waiting?'97;44':tries?'97;41':0;
  return {
   index,header:headerColor||problemHeaderColors[position%problemHeaderColors.length],
   solvedTime,timeColor:solvedTime||failed?color:0,
   texts:tries?[text,waiting?'pending '+tries:tries+'try',marker+tries,String(tries)]:[''],
   color
  };
 });
 const perRow=Math.min(15,cells.length)||1;
 const preferredWidth=Math.max(10,...cells.map(cell=>Math.max(cell.index.length,cell.texts[0].length,cell.solvedTime.length)+2));
 // Leave one terminal column free so its automatic wrapping cannot split the row.
 const availableWidth=Math.floor((columns-2-(penaltyWidth?penaltyWidth+1:0))/perRow)-1;
 const width=Math.max(1,Math.min(preferredWidth,availableWidth));
 const center=(value,cellWidth=width)=>{
  const length=lineWidth(value),left=Math.max(0,Math.floor((cellWidth-length)/2));
  return ' '.repeat(left)+value+' '.repeat(Math.max(0,cellWidth-length-left));
 };
 const lines=[];
 for(let i=0;i<cells.length;i+=perRow){
  const row=cells.slice(i,i+perRow);
  const leading=value=>penaltyWidth?'│'+center(value,penaltyWidth):'';
  lines.push(leading(i===0?'罚时':'')+'│'+row.map(cell=>tint(center(cell.index),cell.header)).join('│')+'│');
  lines.push((penaltyWidth?'├'+'─'.repeat(penaltyWidth)+'┼':'├')+row.map(()=> '─'.repeat(width)).join('┼')+'┤');
  if(penaltyWidth||row.some(cell=>cell.timeColor)){
   const times=row.map(cell=>tint(center(cell.solvedTime),cell.timeColor));
   lines.push(leading(i===0?penalty:'')+'│'+times.join('│')+'│');
  }
  lines.push(leading('')+'│'+row.map(cell=>{
   const text=cell.texts.find(value=>value.length<=width)||cell.texts.at(-1);
   return tint(center(text),cell.color);
  }).join('│')+'│');
 }
 return lines;
}
const submissionDateFormat=new Intl.DateTimeFormat('sv-SE',{
 timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'
});
function formatElapsed(milliseconds){
 const seconds=Math.floor(Math.max(0,milliseconds)/1000);
 const hours=Math.floor(seconds/3600),minutes=Math.floor(seconds/60)%60;
 return [hours,minutes,seconds%60].map(value=>String(value).padStart(2,'0')).join(':');
}
function submissionTime(entry,board){
 if(!Number.isSafeInteger(entry.submittedAt)||entry.submittedAt<=0||entry.submittedAt>8640000000000000)return '时间未知';
 if(board?.startedAt&&entry.boardId===board.id&&entry.submittedAt>=board.startedAt){
  return '+'+formatElapsed(entry.submittedAt-board.startedAt);
 }
 return submissionDateFormat.format(entry.submittedAt);
}
function statusBoardProblem(entry,board,site){
 if(!board||entry.sourceKind==='problem'||entry.boardId&&entry.boardId!==board.id)return null;
 return board.problems.find(problem=>{
  if(entry.target)return problem.target===entry.target;
  if(site.id==='qoj'){
   const id=/\/problem\/([1-9]\d*)\/?$/.exec(problem.target||'')?.[1]||problem.target;
   return entry.problem===problemLabel({oj:'qoj',problem:id,contest:board.contest});
  }
  return entry.problem===problemLabel({oj:site.id,section:board.section,contest:board.contest,problem:problem.index});
 })||null;
}
const submissionHeaders=['时间','题号','语言','结果'];
function submissionRow(entry,board,site,contest,{progress}={}){
 const savedVerdict=entry.rawVerdict||entry.verdict;
 const pending=entry.state==='pending';
 const activity=entry.state==='starting'?{label:progress,color:90}:
  pending?{label:contest?'pending':progress||'pending',color:90}:
  entry.state==='unknown'?{label:'UNKNOW',color:90}:
  entry.state==='submit-error'?{label:contest?'SUBMIT-ERROR':'Submit Error',color:33}:null;
 const report=activity??contestReport(savedVerdict,{qoj:site.id==='qoj'});
 const verdict=activity||contest?report.label:savedVerdict;
 const problem=statusBoardProblem(entry,board,site);
 const problemColor=problem&&(problem.headerColor||problemHeaderColors[board.problems.indexOf(problem)%problemHeaderColors.length]);
 const fields=[submissionTime(entry,problem?board:undefined),problem?' '+problem.index+' ':entry.problem,languageLabel(entry.language),verdict];
 return {fields:fields.map(value=>clean(value==null||value===''?'-':value).replace(/\s/g,' ')),color:report.color,problemColor};
}
function submissionWidths(rows){
 return submissionHeaders.map((header,index)=>Math.max(lineWidth(header),...rows.map(row=>lineWidth(row.fields[index]))));
}
function truncateField(value,width){
 if(lineWidth(value)<=width)return value;
 let prefix='',remaining=width-lineWidth('…');
 for(const char of value){
  remaining-=lineWidth(char);
  if(remaining<0)break;
  prefix+=char;
 }
 return prefix.trimEnd()+'…';
}
function fitSubmissionRow(row,columns){
 const widths=submissionWidths([row]);
 const separatorWidth=15;
 const minimumWidth=submissionHeaders.reduce((total,header)=>total+lineWidth(header),separatorWidth);
 if(columns<minimumWidth)return {row,widths};
 let excess=widths.reduce((total,width)=>total+width,separatorWidth)-columns;
 // Keep the time and problem visible before shortening the less compact columns.
 for(const index of [2,3,1,0]){
  if(excess<=0)break;
  const shrink=Math.min(excess,widths[index]-lineWidth(submissionHeaders[index]));
  widths[index]-=shrink;
  excess-=shrink;
 }
 const fields=row.fields.map((value,index)=>truncateField(value,widths[index]));
 return {row:{...row,fields},widths};
}
function submissionRowText({fields,color,problemColor},widths,tint){
 return fields.map((value,index)=>{
  const text=index===3?tint(value,color):index===1?tint(value,problemColor):value;
  if(index===3)return text;
  return text+' '.repeat(Math.max(0,widths[index]-lineWidth(value)));
 }).join('  |  ');
}
function showSubmissionStatus({board,history,site,contest,addition},{output=process.stdout,env=process.env}={}){
 const tint=terminalTint(output,env),lines=[];
 const dashboard=addition?.kind==='contest'||!addition&&!!board;
 const activeBoard=dashboard?board:undefined;
 if(board){
  const solved=board.problems.filter(problem=>problem.solved).length;
  lines.push('── 过题 '+solved+'/'+board.problems.length+' ──');
  lines.push(...contestBoardLines(board,tint,output.isTTY?output.columns||Infinity:Infinity));
 }
 lines.push('── 最近 10 次提交 ──');
 if(!history.length)lines.push('暂无提交结果。');
 const rows=history.map(entry=>submissionRow(entry,activeBoard,site,contest));
 if(rows.length){
  const widths=submissionWidths(rows);
  lines.push(submissionRowText({fields:submissionHeaders},widths,tint));
  for(const row of rows)lines.push(submissionRowText(row,widths,tint));
 }
 if(Number.isSafeInteger(board?.startedAt)&&board.startedAt>0)lines.push('当前用时 '+formatElapsed(Date.now()-board.startedAt));
 output.write(lines.join('\n')+'\n');
}

function createSubmissionView(spec,{output=process.stdout,error=process.stderr,env=process.env,board,context}={}){
 const interactive=!!output.isTTY&&env.TERM!=='dumb';
 const tint=terminalTint(output,env);
 const contest=spec.verdictMode==='contest';
 const site={id:spec.oj};
 const activeBoard=context?.sourceKind==='contest'?board:undefined;
 const startedAt=Date.now();
 let id,submittedAt,language=spec.language,live=false,previous,liveRow,lastStatus,refreshTimer,reportedId,stage=-1,finished=false;

 function rowFor(fields,options){
  return submissionRow({...context,submittedAt:submittedAt??startedAt,problem:problemLabel(spec),language,...fields},activeBoard,site,contest,options);
 }

 function clear(){
  if(live&&!refreshTimer)output.write('\r\x1b[2K');
  live=false;
 }
 function stopRefresh(){
  clearTimeout(refreshTimer);
  refreshTimer=undefined;
 }
 function showRefresh(){
  if(!interactive||finished||stage>=3||!lastStatus)return;
  if(previous===undefined)status(lastStatus,stage);
  if(!live||refreshTimer)return;
  output.write('\r\x1b[2K');
  refreshTimer=setTimeout(()=>{
   refreshTimer=undefined;
   output.write(liveRow);
  },50);
  refreshTimer.unref();
 }
 function print(message,stream=output){
  stopRefresh();
  clear();
  previous=undefined;
  stream.write(message+'\n');
 }
 function status(message,nextStage){
  message=clean(message);
  if(nextStage===undefined){
   if(message==='Connecting'||message==='等待浏览器领取'){message='Connecting';nextStage=0;}
   else if(/^pending$/i.test(message)){message='pending';nextStage=2;}
   else {message='Submitting';nextStage=1;}
  }
  // Clicking Submit is not proof that the website accepted the submission.
  if(nextStage===2&&!id){message='Submitting';nextStage=1;}
  if(finished||nextStage<stage)return;
  stage=nextStage;
  lastStatus=message;
  const {row,widths}=fitSubmissionRow(rowFor({state:stage===2?'pending':'starting'},{progress:message}),interactive?(output.columns||80)-1:Infinity);
  const plain=submissionRowText(row,widths,value=>value);
  if(plain===previous)return;
  previous=plain;
  clear();
  live=interactive&&lineWidth(plain)<(output.columns||80);
  liveRow=submissionRowText(row,widths,tint);
  if(!live)stopRefresh();
  if(!refreshTimer)output.write(liveRow+(live?'':'\n'));
 }
 function close(){stopRefresh();clear();previous=lastStatus=undefined;}
 function failure(message){finished=true;print(terminalMessage('错误',message),error);}

 function showResult(result,rawVerdict){
  submittedAt??=Date.now();
  const {row,widths}=fitSubmissionRow(rowFor({verdict:result.verdict,rawVerdict}),interactive?(output.columns||80)-1:Infinity);
  print(submissionRowText(row,widths,tint));
  if(!contest){
   for(const extra of result.extra)print(terminalMessage('详情',extra));
   if(result.checkerLabel)print(terminalMessage(result.checkerLabel,result.checker));
  }
 }

 function event({message,final,ok,submissionId,phase,submittedAt:timestamp,rawVerdict}){
  if(phase==='verdict-check'&&!final){showRefresh();return;}
  const value=clean(message);
  if(Number.isSafeInteger(timestamp)&&timestamp>0&&timestamp<=Date.now())submittedAt=timestamp;
  if(phase==='judged'&&!final&&!contest){
   const result=readResult(value);
   if(result&&reportedId!==result.id){
    id=reportedId=result.id;
    stage=3;
    showResult(result,rawVerdict);
   }
   return;
  }
  if(final){
   finished=true;
   const result=ok&&readResult(value);
   if(result&&result.id===reportedId){
    if(result.checkerLabel)print(terminalMessage(result.checkerLabel,result.checker));
    else close();
   }
   else if(result)showResult(result,rawVerdict);
   else if(ok)print(terminalMessage('结果',contest?tint('UNKNOW-ERROR',33):value));
   else failure(value);
   return;
  }
  const announcedId=readSubmissionId(value);
  const number=announcedId||(/^[1-9]\d*$/.test(String(submissionId))?String(submissionId):undefined);
  const verdict=/^(?:QOJ )?评测[：:]\s*(.*)$/.exec(value);
  if(number){
   id=number;
   submittedAt??=Date.now();
   if(stage<2&&!verdict)status('pending');
   if(announcedId)return;
  }
  const compiler=/^使用(?: QOJ )?编译器[：:]\s*(.+?)。正在提交。$/.exec(value);
  if(compiler){language=compiler[1];status('Submitting');return;}
  if(verdict||/^pending$/i.test(value)){status(verdict?.[1]||'pending',2);return;}
  if(phase==='submitting'||value.startsWith('已点击提交')){status('Submitting');return;}
  if(value.startsWith('评测已结束，正在通过'))return;
  if(/^(?:通过正常网页记录提交前的编号|正在读取 QOJ 当前登录账号|已通过 QOJ 正常提交记录页)/.test(value)){status('Submitting');return;}
  print(terminalMessage('提示',value));
 }
 return {event,status,failure,close,notice:message=>print(terminalMessage('提示',message))};
}

module.exports={createSubmissionView,problemLabel,languageLabel,terminalMessage,changeConsoleMode,showSubmissionStatus,readResult,readSubmissionId};
