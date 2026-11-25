'use strict';
function nowcoderTarget(value){
 const text=String(value).trim();let match=/^([1-9]\d*)\/?([A-Z]+\d*)$/i.exec(text);
 if(!match){
  let url;try{url=new URL(text);}catch{throw Error('请输入牛客比赛题号（例如 142560A）或比赛题目链接。');}
  if(url.origin!=='https://ac.nowcoder.com'||url.username||url.password)throw Error('牛客题目链接必须来自 https://ac.nowcoder.com。');
  match=/^\/acm\/contest\/([1-9]\d*)\/([A-Z]+\d*)\/?$/i.exec(url.pathname);
  if(!match)throw Error('当前支持牛客竞赛题目；请使用 /acm/contest/比赛编号/题号 链接，暂不支持独立题库、提交答案和多文件题。');
 }
 const contest=match[1],problem=match[2].toUpperCase();
 return {oj:'nowcoder',section:'contest',contest,problem,url:'https://ac.nowcoder.com/acm/contest/'+contest+'/'+problem};
}
function nowcoderDashboard(value){
 try{const url=new URL(value),match=/^\/acm\/contest\/([1-9]\d*)\/?$/.exec(url.pathname);
  return url.origin==='https://ac.nowcoder.com'&&!url.username&&!url.password&&match?{oj:'nowcoder',section:'contest',contest:match[1],url:url.origin+'/acm/contest/'+match[1]}:null;
 }catch{return null;}
}
function nowcoderVerdict(value){
 const text=String(value??'').trim();
 const labels={'答案正确':'Accepted','答案错误':'Wrong answer','运行超时':'Time limit exceeded','内存超限':'Memory limit exceeded','运行错误':'Runtime error','段错误':'Runtime error','浮点错误':'Runtime error','返回非零':'Runtime error','编译错误':'Compilation error','格式错误':'Presentation error','输出超限':'Output limit exceeded','内部错误':'Judgement failed','代码太长':'Code too long'};
 return labels[text]||text;
}
function nowcoderRun(record){
 const verdict=nowcoderVerdict(record.statusMessage),pending=!verdict||/正在|等待|排队|编译中|评测中|judging|pending|running|compiling|queue/i.test(verdict);
 return {id:String(record.submissionId),index:record.index,userId:String(record.userId),problemId:String(record.problemId),
  submittedAt:Number(record.submitTime),state:pending?'pending':'final',verdict:verdict||'Judging',
  time:Number.isFinite(record.time)?record.time+' ms':undefined,memory:Number.isFinite(record.memory)?record.memory+' KB':undefined,
  score:record.score==null?undefined:String(record.score),language:record.languageName||record.displayLanguage||record.language};
}
if(typeof module!=='undefined')module.exports={nowcoderTarget,nowcoderDashboard,nowcoderVerdict,nowcoderRun};
