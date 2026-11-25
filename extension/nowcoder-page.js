// These functions run in a normally opened, logged-in Nowcoder page.
async function nowcoderReadApi(path,params){
 if(location.origin!=='https://ac.nowcoder.com'||!['/acm/contest/problem-list','/acm/contest/contest-info','/acm-heavy/acm/contest/status-list'].includes(path))throw Error('牛客只读请求来源无效。');
 const url=new URL(path,location.origin);
 for(const [key,value] of Object.entries(params||{}))if(value!==undefined)url.searchParams.set(key,String(value));
 const response=await fetch(url.href,{credentials:'include',cache:'no-store',signal:AbortSignal.timeout(10000)});
 if(!response.ok)throw Error('牛客页面请求失败（HTTP '+response.status+'）。');
 let body;try{body=await response.json();}catch{throw Error('牛客返回登录或网页验证页面，请在浏览器完成。');}
 if(body.code!==0)throw Error(body.msg||'牛客请求失败，请检查登录和比赛权限。');
 return body.data;
}
function readNowcoderProblem(root=document,source=location.href){
 const target=nowcoderTarget(source);
 if(typeof location!=='undefined')try{if(nowcoderTarget(location.href).url!==target.url)return {waiting:true};}catch{return {waiting:true};}
 const topic=root.querySelector('.terminal-topic'),title=root.querySelector('.question-title');
 if(!topic||!title)return {waiting:true};
 const samples=[];
 for(const example of topic.querySelectorAll('.question-oi')){
  const input=example.querySelector('textarea[data-clipboard-text-id^="input"]'),output=example.querySelector('textarea[data-clipboard-text-id^="output"]');
  if(input&&output)samples.push({input:input.value??input.textContent,output:output.value??output.textContent});
  else if(example.querySelector('pre'))samples.push({transcript:Array.from(example.querySelectorAll('pre'),node=>node.textContent).join('\n\n')});
 }
 const pdf=topic.querySelector('iframe[src],embed[src],object[data]');
 if(pdf)return {problem:{...target,title:title.textContent.trim(),samples,pdfUrl:new URL(pdf.getAttribute('src')||pdf.getAttribute('data'),source).href}};
 function render(node){
  if(node.nodeType===3)return (node.nodeValue||'').replace(/\u00a0/g,' ');
  const tag=node.nodeName;
  if(['SCRIPT','STYLE','TEXTAREA','BUTTON'].includes(tag)||node.classList?.contains('code-copy-btn')||node.classList?.contains('MathJax')||node.classList?.contains('MathJax_Preview'))return '';
  if(tag==='BR')return '\n';
  if(tag==='IMG'){
   const url=new URL(node.getAttribute('src'),source);
   if(/(?:^|\.)nowcoder\.com$/.test(url.hostname)&&url.pathname==='/equation')return ' $'+(url.searchParams.get('tex')||node.getAttribute('alt')||'')+'$ ';
   return '!['+(node.getAttribute('alt')||'图片')+']('+url.href+')';
  }
  const text=Array.from(node.childNodes||[]).map(render).join('');
  if(tag==='PRE'&&node.closest('.question-oi')){
   const value=node.textContent.trimEnd(),fence='`'.repeat(Math.max(3,...(value.match(/`+/g)||[]).map(run=>run.length+1)));
   return '\n\n'+fence+'text\n'+value+'\n'+fence+'\n\n';
  }
  if(tag==='TABLE'){
   const rows=Array.from(node.querySelectorAll('tr')).filter(row=>row.closest('table')===node);
   const cells=rows.map(row=>Array.from(row.children).filter(cell=>/^(TD|TH)$/.test(cell.nodeName)).map(cell=>render(cell).trim().replace(/\|/g,'\\|').replace(/\s*\n\s*/g,'<br>')));
   const width=Math.max(0,...cells.map(row=>row.length));if(!width)return '';
   const line=row=>'| '+Array.from({length:width},(_,i)=>row[i]||'').join(' | ')+' |';
   const header=rows[0].querySelector('th')?cells.shift():[];
   return '\n\n'+[line(header),line(Array(width).fill('---')),...cells.map(line)].join('\n')+'\n\n';
  }
  if(tag==='A'){const href=node.getAttribute('href');return href&&!href.startsWith('javascript:')?'['+text+']('+new URL(href,source).href+')':text;}
  if(/^H[1-6]$/.test(tag))return '\n\n## '+text.trim()+'\n\n';
  if(tag==='B'||tag==='STRONG')return '**'+text+'**';
  if(tag==='LI')return '\n- '+text.trim()+'\n';
  return /^(DIV|P|PRE|UL|OL|CENTER)$/.test(tag)?'\n\n'+text.trim()+'\n\n':text;
 }
 const name=title.textContent.trim(),statement='# '+target.problem+'. '+name+'\n\n[牛客题目]('+target.url+')\n\n'+render(topic).trim();
 return {problem:{...target,title:name,samples,statement}};
}
// MAIN world only: reuse the website's own editor and submission flow, including
// its captcha and short-lived token handling; never replay a submit request.
async function nowcoderEditorAction(action,job){
 if(location.origin!=='https://ac.nowcoder.com'||job&&location.pathname.replace(/\/$/,'')!=='/acm/contest/'+job.contest+'/'+job.problem)throw Error('牛客提交题目与当前页面不匹配。');
 const info=window.pageInfo||{},userId=window.globalInfo?.ownerId;
 if(action==='account')return {userId:userId?String(userId):null,info:{contestId:info.contestId,codeJudgeType:info.codeJudgeType,isNewJudgeEditor:info.isNewJudgeEditor,isTeamSignUp:info.isTeamSignUp}};
 if(!window.isLogin||!userId)throw Error('牛客尚未登录，请先在浏览器登录。');
 if(!['0','1',''].includes(String(info.codeJudgeType??'')))throw Error('牛客当前题型需要专用提交方式，暂不支持提交答案、多文件或远程评测题。');
 const visited=new Set(),queue=[];
 for(const node of document.querySelectorAll('.answer-module,.answer-module *,#jsCodeEditor,#jsCodeEditor *'))if(node.__vue__)queue.push(node.__vue__);
 let editor;
 while(queue.length){const item=queue.shift();if(visited.has(item))continue;visited.add(item);
  if(typeof item.valCode==='function'&&typeof item.valLangue==='function'&&typeof item.runCode==='function'&&item.langMap){editor=item;break;}
  queue.push(...(item.$children||[]));
 }
 if(!editor)return {waiting:true};
 if(info.questionId&&String(editor.runCodeInfo?.questionId)!==String(info.questionId))throw Error('牛客编辑器的提交题号未能核对，未提交。');
 if(action==='prepare'){
  const options=Object.entries(editor.langMap).map(([value,item])=>({value,label:item.text||item.name||value}));
  const requested=job.language.toLowerCase().replace(/\s/g,'');
  const matches=options.filter(item=>item.label.toLowerCase().replace(/\s/g,'')===requested);
  if(!matches.length)matches.push(...options.filter(item=>item.label.toLowerCase().replace(/\s/g,'').includes(requested)));
  if(matches.length!==1)throw Error('牛客编译器无法唯一匹配 '+job.language+'，可用：'+options.map(item=>item.label).join('、'));
  editor.valLangue(matches[0].value,true);await editor.$nextTick();editor.goSelfTest?.(false);editor.valCode(job.source);
  if(editor.valCode()!==job.source)throw Error('牛客编辑器源码写入校验失败，未提交。');
  return {language:matches[0].label};
 }
 if(action==='submit'){
  if(window.__ojhelperNowcoderSubmitted===job.key)throw Error('本任务已经触发提交，请先核对网站记录。');
  if(editor.valCode()!==job.source||editor.isInTest)throw Error('牛客表单在提交前发生变化，未提交。');
  window.__ojhelperNowcoderSubmitted=job.key;
  editor.runCode();return {clicked:true};
 }
 return {submissionId:editor.codeSubmit?.submissionId||null};
}
function readNowcoderStandings(expected){
 const dashboard=nowcoderDashboard(location.href);
 if(!dashboard||dashboard.contest!==expected.contest||!location.hash.startsWith('#rank'))return {waiting:true};
 const table=Array.from(document.querySelectorAll('table')).find(node=>/排名/.test(node.textContent)&&/罚时|总用时|通过|得分/.test(node.textContent));
 if(!table)return {waiting:true};
 const rows=Array.from(table.querySelectorAll('tr')).map(row=>Array.from(row.querySelectorAll('th,td'),node=>(node.innerText||node.textContent).replace(/\s+/g,' ').trim()));
 if(rows.length<1)return {waiting:true};
 const pages=Array.from(document.querySelectorAll('a[href]')).filter(link=>/下一页|上一页|^\d+$/.test(link.textContent.trim())&&link.getAttribute('href').includes('#rank')).map(link=>({label:link.textContent.trim(),url:new URL(link.getAttribute('href'),location.href).href}));
 return {snapshot:{kind:'nowcoder-standings',contest:dashboard.contest,section:'contest',url:location.href,title:document.title,description:'牛客比赛榜单（当前页，保留页面可见排名与统计）',headers:rows[0],rows:rows.slice(1),pages,capturedAt:new Date().toISOString()}};
}
if(typeof module!=='undefined')module.exports={nowcoderReadApi,readNowcoderProblem,nowcoderEditorAction,readNowcoderStandings};
