import {references} from './links.js';
import {projectHint,decisionDraft,suggestedReply,readingMeter,active,attention,needsReply,statusKey,conversations,destinations,destination,recallDraft,draftConflict,category,related,localQuestion,homeStatus,nextActions,planDraft} from './work.js';
const el=id=>document.getElementById(id);
const invoke=window.__TAURI__?.core?.invoke;
const token=invoke?'':location.hash.slice(1)||sessionStorage.getItem('desk');
if(token){sessionStorage.setItem('desk',token);history.replaceState(null,'','/');}
const labels={review:'已回复',choice:'需要你决定',blocked:'遇到阻碍',unchecked:'等待核对',accepted:'已验收',revise:'待调整',approval:'请求授权',unknown:'中断待确认',
  failed:'未完成',cancelled:'已停止',queued:'排队中',running:'执行中',stopping:'停止中'};
const names={codex:'Codex',claude:'Claude',agy:'Antigravity'};
const prompt=el('prompt');
let rev=-1,busy=false,online=false,selected='',anchor,health,diagnosing=false;
let jobs=[],projects=[],clients=[],settings;
const warn=message=>el('notice').textContent=message;
async function request(body){
  if(invoke){
    const r=await invoke('workbench_request',{method:'POST',path:'/api/desk',body:JSON.stringify(body)});
    if(r.status!==200)throw Object.assign(Error(),{status:r.status});
    return JSON.parse(r.body);
  }
  const r=await fetch('/desk',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify(body),signal:AbortSignal.timeout(24000)});
  if(!r.ok)throw Object.assign(Error(),{status:r.status});
  return r.json();
}
function element(tag,text,style){
  const node=document.createElement(tag);
  if(text)node.textContent=text;
  if(style)node.className=style;
  return node;
}
function button(label,fn,style){
  const node=element('button',label,style);
  node.type='button';node.onclick=fn;return node;
}
function confirmAction(title,detail){
  const dialog=el('confirm');
  el('confirmTitle').textContent=title;el('confirmBody').textContent=detail;
  dialog.returnValue='';
  dialog.showModal();
  return new Promise(resolve=>dialog.onclose=()=>resolve(dialog.returnValue==='yes'));
}
const drafts=new Map(),uncertain=new Map();
let groups=[],choice='',summary=false,focus=false,folded=true,drawer=false;
let storage;
try{storage=window.localStorage;}catch{ /* Session only. */ }
const meter=readingMeter(storage);
const reading=()=>selected&&!document.hidden&&document.hasFocus()&&!modal();
function trackReading(){
  if(reading())meter.pulse();
  else if(selected)meter.stop();
}
for(const event of ['pointerdown','keydown','wheel','focus','visibilitychange']){
  window.addEventListener(event,trackReading,{passive:true});
}
for(const event of ['blur','pagehide'])window.addEventListener(event,meter.stop);
document.addEventListener('scroll',trackReading,true);
const small=matchMedia('(max-width: 760px)');
const current=()=>groups.find(g=>g.id===selected);
const target=()=>destination(current(),prompt.value,choice);
const parent=()=>target()==='continue'?current()?.last:null;
const conflict=()=>draftConflict(anchor,current()?.last,choice,el('project').value);
const bindDraft=()=>{
  const last=current()?.last;
  anchor=last&&{id:last.id,project:last.project,client:last.client};
};
const clientFor=()=>parent()?.client||el('client').value||undefined;
const kind=()=>parent()?.kind||category(prompt.value);
const modal=()=>!!document.querySelector('dialog[open]');
const projectIndex=()=>el('project').value===''?-1:Number(el('project').value);
let refs=[],planning=false,homeProject,autoScope=false,chosen=false,ambiguous=[];
function matchProject(){
  const inbox=projects.findIndex(p=>p.inbox);
  ambiguous=[];
  if(inbox<0||selected||scoped()||chosen||uncertain.has(selected))return;
  const ids=destinations(projects,prompt.value);
  if(ids.length>1)ambiguous=ids;
  const next=ids.length===1?ids[0]:inbox;
  if(next!==projectIndex())el('permission').value='read';
  el('project').value=String(next);autoScope=next!==inbox;
}
function useProject(i){
  el('project').value=String(i);chosen=true;autoScope=false;ambiguous=[];
  el('permission').value='read';options(false);sync();prompt.focus();
}
const scoped=()=>planning||refs.length>0;
const local=()=>!(parent()&&needsReply(parent()))&&!scoped()&&!uncertain.has(selected)&&localQuestion(prompt.value);
function resetDraft(){
  prompt.value='';choice='';anchor=null;refs=[];planning=false;el('permission').value='read';
  ambiguous=[];chosen=false;autoScope=false;
  if(!selected&&projects[0]?.inbox)el('project').value=homeProject='0';
}
function sync(){
  const prev=parent(),project=projects[el('project').value];
  const client=clientFor()||settings?.roles[kind()].client||settings?.roles.lead.client;
  const missing=health?.some(h=>h.client===client&&h.login==='missing');
  const reason=uncertain.has(selected)?'发送未确认，请核对后再编辑。':
    ambiguous.length?'涉及多个项目，请选这次使用的文件夹。':
    conflict()?'原对话已变化，请重新选择这份草稿的去向。':
    !online?'正在连接工作台…':!project?'先选择这件工作所在的文件夹':
    project.locked?'请先核对中断的工作':prev&&active(prev)?'正在处理。可以先写下追问，或另开一件工作。':
    prev&&!prev.resumable?'这次对话无法继续，可以另开一件工作':
    missing||!clients.length||client&&!clients.includes(client)?'请在设置中检查登录和可用工具':
    !client&&!clients.some(c=>c!=='agy'&&!health?.some(h=>h.client===c&&h.login==='missing'))?
      '暂时无法自动选择，请检查设置':'';
  el('send').disabled=busy||!prompt.value.trim()||(!local()&&!!reason);
  el('route').textContent=local()?'本地查看，不调用模型':reason||(scoped()?'仅分析 · 发送前可检查内容':'')||(el('permission').value==='ask'?'执行前会请你确认':'');
  el('project').title=project?.path||'';
  el('project').hidden=!projects.length;
  el('project').disabled=!!prev||busy||scoped();
  el('add').hidden=!invoke||!!prev||scoped();
  el('add').disabled=busy;
  el('add').querySelector('span').textContent='添加文件夹';
  el('add').title='添加文件夹';
  el('context').hidden=(!current()||summary&&!!prev)&&!conflict();
  el('context').disabled=busy||scoped();
  const suggest=el('useSuggestion');
  const note=el('saveDecision');
  if(note)note.hidden=busy||!prev||prev.outcome!=='choice'||!!conflict()||!project||project.inbox||
    !decisionDraft(project.card.decisions,prompt.value);
  if(suggest)suggest.hidden=busy||!!prompt.value||scoped()||!!conflict()||
    prev?.outcome==='choice'&&!el('thread').querySelector('.answer h2')||
    !prev||!prev.resumable||uncertain.has(selected)||el('permission').value!=='read';
  el('context').textContent=conflict()?'保留草稿，改为新工作':prev?'继续当前对话  ·  另开一件':'作为新工作发送  ·  改为追问';
  prompt.placeholder=prev&&needsReply(prev)?'直接回复这件事…':prev?'继续问，或告诉我哪里需要调整…':'说说你的想法…';
  el('scope').textContent=project?(current()&&!prev?'新工作 · ':autoScope?'已匹配 · ':'')+project.name:'打开文件夹';
  el('scope').title=project?.path||'打开文件夹';
  el('scope').disabled=busy||!!prev||scoped();
  el('more').disabled=busy;
  el('quick').hidden=!selected;
  el('permission').disabled=busy||scoped()||!!project?.inbox;
  el('manage').hidden=!current()||current().last.superseded||current().last.state==='unknown';
  el('manage').disabled=busy;
  el('attach').hidden=!!prev||refs.length>=3||!availableSources().length;
  el('attach').disabled=busy||uncertain.has(selected);
  showSuggestions();
  prompt.readOnly=busy;
}
function layout(){
  showAgenda();
  const show=small.matches?drawer:!focus&&!folded;
  document.body.classList.toggle('sidebar',show);
  el('side').hidden=!show;
  el('toggle').setAttribute('aria-expanded',String(show));
  el('shade').hidden=!show||!small.matches;
  el('focus').setAttribute('aria-pressed',String(focus));
  el('focus').title=focus?'退出专注':'专注';
  el('focus').setAttribute('aria-label',el('focus').title);
  el('focus').querySelector('span').textContent=el('focus').title;
}
function remember(){
  if(!selected)homeProject=projects[0]?.inbox?'0':el('project').value;
  if(prompt.value||refs.length)drafts.set(selected,{text:prompt.value,project:el('project').value,choice,anchor,refs,planning,autoScope,chosen,ambiguous});
  else drafts.delete(selected);
}
function openWork(key,autofocus=true,preview=false){
  if(busy||modal())return;
  remember();
  selected=key;
  summary=preview;
  meter.view(reading()?(preview?'brief':'full'):null);
  const draft=recallDraft(drafts,key,current()?.last.project??homeProject??el('project').value);
  autoScope=!!draft.autoScope;chosen=!!draft.chosen;ambiguous=draft.ambiguous||[];
  choice=draft.choice;anchor=draft.anchor;refs=draft.refs||[];planning=!!draft.planning;
  if(projects[draft.project])el('project').value=draft.project;
  prompt.value=draft.text;
  el('permission').value='read';
  drawer=false;options(false);layout();warn('');drawList();drawThread(true);sync();
  if(autofocus)prompt.focus();
}
function openUpdate(group){
  const j=group.last;
  // History always opens the full thread. Home opens just this turn.
  openWork(group.id,needsReply(j),!active(j)||!!j.approval);
}
function drawList(){
  const wait=groups.filter(g=>attention(g.last)&&g.id!==selected);
  el('pending').hidden=!wait.length||!selected;
  el('pending').textContent=wait.length+' 件等你决定';
  el('pending').onclick=()=>{
    if(wait.length>1)showActivity(homeStatus(wait)[0]);
    else if(wait.length)openUpdate(wait[0]);
  };
  const term=el('search').value.trim().toLowerCase();
  const list=el('list');
  const orphans=[...drafts.keys()].filter(key=>key&&!groups.some(g=>g.id===key));
  const signature=JSON.stringify([selected,term,orphans,groups.map(g=>[g.id,g.title,g.last.state,g.last.superseded,g.last.filed,g.last.id,drafts.has(g.id)]),drafts.has('')]);
  if(list.dataset.signature===signature)return;
  list.dataset.signature=signature;
  el('new').classList.toggle('draft',drafts.has(''));
  const scroll=list.scrollTop;
  list.replaceChildren();
  for(const [section,label] of [['decision','需要你决定'],['current','当前工作'],['history','历史工作']]){
    const matches=groups.filter(g=>g.section===section&&(!term||g.turns.some(j=>
      (g.title+' '+j.title+' '+projects[j.project].name).toLowerCase().includes(term))));
    if(!matches.length&&section!=='current')continue;
    list.append(element('h3',label));
    if(!matches.length)list.append(element('p',term?'没有找到相关工作':'交代的工作会出现在这里。'));
    for(const g of matches){
      const j=g.last;
      const row=button('',()=>openWork(g.id),'row '+statusKey(j));
      row.setAttribute('aria-current',String(g.id===selected));
      row.title=g.title+' · '+projects[j.project].path;
      row.append(element('i',null,'dot'),element('span',g.title),
        element('small',[projects[j.project].name,labels[statusKey(j)],drafts.has(g.id)?'草稿':''].filter(Boolean).join(' · ')));
      list.append(row);
    }
  }
  for(const key of orphans){
    list.append(button('未发送的草稿 · '+drafts.get(key).text.slice(0,10),()=>openWork(key)));
  }
  list.scrollTop=scroll;
}
function resultLinks(job,area,text,limit=16,brief){
  if(!area||!['review','accepted','revise'].includes(job.state))return;
  area.replaceChildren();
  const files=(brief?.checks||[]).filter(c=>c.status==='present').map(c=>({type:'file',target:c.path}));
  const links=references(text).filter(link=>!files.some(f=>f.target===link.target));
  for(const {type,target} of [...files,...links].slice(0,limit)){
    const url=type==='url';
    const action=button(url?new URL(target).host:target.split(/[\\/]/).filter(Boolean).at(-1),async()=>{
      if(!invoke&&url){window.open(target,'_blank','noopener,noreferrer');return;}
      action.disabled=true;
      try{
        if(!invoke){
          await navigator.clipboard.writeText(target);action.textContent='已复制路径';
        }else if(url)await invoke('open_external_url',{url:target});
        else{
          const {root}=await request({action:'resultRoot',id:job.id});
          const revealed=await invoke('open_result_path',{root,target});
          if(revealed)action.textContent='已在文件夹中定位';
        }
      }catch(error){
        warn(typeof error==='string'?error:'无法打开，请核对项目、路径或默认应用。');
      }finally{action.disabled=false;}
    });
    const verb=url?'浏览器打开':invoke?'打开或定位':'复制路径';
    action.title=verb+' · '+target;
    action.setAttribute('aria-label',action.title);
    action.prepend(element('span',url?'↗':invoke?'打开':'复制'));
    area.append(action);
  }
}
function renderBrief(node,j,text,brief){
  node.replaceChildren();
  if(j.reason&&!brief?.checks)node.append(element('p',j.reason));
  if(!brief){
    const cut=text.length>320||j.clipped;
    node.append(element('div',text.slice(0,320)+(cut?'…':''),'excerpt'));
    if(cut)node.append(element('small',j.clipped?'回答已截断，请在原工具查看。':'仅显示开头，可展开对话。'));
    return;
  }
  node.append(element('h2',j.outcome==='unchecked'?'交付文件待核对':brief.headline));
  if(j.reason&&j.outcome!=='unchecked')node.append(element('p',j.reason));
  for(const [label,body] of [['建议',brief.suggestion],['影响',brief.impact],['下一步',brief.next],['工具自述的核验情况',brief.evidence]]){
    if(!body)continue;
    const line=element('div',null,'detail');
    line.append(element('small',label),element('span',body));node.append(line);
  }
}
function showChecks(j,article,brief){
  if(!brief?.checks)return;
  const states={missing:'没找到',empty:'空文件',unavailable:'无法读取',unsupported:'范围外或不支持'};
  const area=element('div',null,'checks');
  area.append(element('small',j.inspection?'已重新核对 · 未检查内容':'本机核对 · 未检查内容'));
  for(const c of brief.checks){
    area.append(element('div',c.path+' · '+(states[c.status]||'文件存在，'+c.size+' 字节')));
  }
  if(!j.superseded&&j.state==='review'){
    area.append(button('重新核对文件',()=>act({action:'recheck',id:j.id})));
  }
  article.querySelector('.deliverables').before(area);
}
function updateOutput(j,node){
  if(j.restored){
    node.textContent=j.hasFiles&&needsReply(j)?'重启后不保留文件清单。请让原工具重新核对并列出交付文件。':
      '上次对话的正文未保存在工作台。'+(needsReply(j)&&j.resumable?'可追问「请重述需要我处理的事」，或在原工具中查看。':'');
    return;
  }
  const version=String(rev);
  node.dataset.version=version;
  request({action:'output',id:j.id}).then(({text,brief})=>{
    if(!node.isConnected||node.dataset.version!==version)return;
    const value=[j.reason,text,j.clipped?'内容已截断，请在原工具中查看全文。':''].filter(Boolean).join('\n');
    if(summary&&!active(j)){renderBrief(node,j,text,brief);sync();}
    else if(value&&node.textContent!==value)node.textContent=value;
    showChecks(j,node.parentElement,brief);
    if(!active(j)&&!['choice','blocked','unchecked'].includes(j.outcome)&&text)resultLinks(j,node.parentElement.querySelector('.deliverables'),text,16,brief);
  }).catch(()=>{if(node.dataset.version===version)node.textContent='读取失败，请重新打开这件工作。';});
}
function jobScope(job){
  const label=job.state==='unknown'&&!job.kind?'受影响的文件夹':'执行目录';
  return (names[job.client]||'原工具')+' · '+label+'\n'+projects[job.project].path;
}
function drawThread(reset=false){
  const group=current(),thread=el('thread');
  el('heading').textContent=group?.title||'';
  el('welcome').hidden=!!group;
  thread.hidden=!group;
  thread.classList.toggle('summary',summary&&!!group);
  thread.setAttribute('aria-label',summary?'工作摘要':'当前对话');
  if(reset||!group)thread.replaceChildren();
  if(!group)return;
  const scroll=thread.scrollTop;
  const rows=new Map([...thread.children].map(node=>[node.dataset.id,node]));
  for(const j of summary?[group.last]:group.turns){
    let row=rows.get(j.id);
    rows.delete(j.id);
    const last=group.last===j&&!j.superseded;
    const signature=JSON.stringify([j.state,j.approval?.key,last,j.resumable,j.filed,summary,j.outcome,j.inspection]);
    if(row?.dataset.signature!==signature){
      const next=element('article');
      next.dataset.id=j.id;next.dataset.signature=signature;
      const answer=element(summary?'div':'pre',j.state==='queued'?'等待前一项工作完成…':active(j)?'正在处理…':'','answer');
      const meta=element('div',null,'meta');
      const time=new Date(j.created).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
      meta.append(element('i',null,'dot '+statusKey(j)),element('span',labels[statusKey(j)]+' · '+time));
      if(j.renewed)meta.append(element('small',j.state==='queued'?'等待接续':'已带上交接摘要，新会话继续'));
      if(j.checkOf)meta.append(element('small','独立验收'));
      if(j.applied?.length)meta.append(element('small',j.applied.join(' · ')));
      const send=action=>act({action,id:j.id});
      if(active(j)&&j.state!=='stopping')meta.append(button('停止',()=>send('stop')));
      if(summary){
        meta.append(button('查看完整对话',()=>{summary=false;meter.view('full');drawThread(true);sync();}));
        next.append(meta);
      }else next.append(element('div',j.title,'question'),meta);
      if(j.approval){
        const {key,label}=j.approval;
        const decide=allow=>act({id:j.id,action:'decide',key,allow});
        const panel=element('section',null,'decision');
        panel.append(element('strong','需要你的同意才能继续'),element('p',jobScope(j),'location'),element('pre',label),
          button('拒绝',()=>decide(false)),button('仅允许这次',()=>decide(true),'primary'));
        next.append(panel);
      }
      if(summary&&j.approval)answer.hidden=true;
      next.append(answer,element('div',null,'deliverables'));
      const actions=element('div',null,'actions');
      if(last&&summary&&needsReply(j)&&(j.outcome==='unchecked'||j.outcome==='choice'&&!j.restored)){
        const choice=j.outcome==='choice';
        const draft=button(choice?'按建议起草回复':'起草复核请求',()=>{
          if(busy||modal()||prompt.value||scoped()||conflict()||uncertain.has(selected)||
            parent()?.id!==j.id||!parent().resumable||el('permission').value!=='read')return;
          // Fixed text only. Review and send are separate user actions.
          prompt.value=choice?suggestedReply:'请只读核对上次的交付，列出实际存在的项目文件，说明哪些仍未完成。不要修改或外发。';
          prompt.oninput();prompt.focus();prompt.select();
        });
        draft.id='useSuggestion';draft.hidden=true;actions.append(draft);
      }
      if(last&&j.outcome==='choice'&&!j.restored&&!projects[j.project].inbox){
        const note=button('记到项目档案…',()=>{
          const value=decisionDraft(projects[j.project].card.decisions,prompt.value);
          if(!value||parent()?.id!==j.id||busy||modal()||conflict()||uncertain.has(selected))return;
          el('records').click();
          el('decisions').value=value;
          el('bookStatus').textContent='已加入你的草稿，检查后保存才会生效。';
          el('decisions').focus();
          el('decisions').setSelectionRange(value.length,value.length);
        });
        note.id='saveDecision';note.hidden=true;actions.append(note);
      }
      if(last&&['review','revise','failed'].includes(j.state)){
        const file=button(j.filed?'恢复到待看':'移到历史',async()=>{
          if(await act({action:'file',id:j.id,allow:!j.filed})&&summary)openWork('');
        });
        file.title='保留会话，不计为验收';
        actions.append(file);
      }
      if(summary)actions.append(button('返回首页',quick));
      if(!summary&&last&&j.state==='review'&&!needsReply(j)){
        actions.append(button('符合预期',()=>send('accept')),button('需要调整',async()=>{
          if(await send('revise'))prompt.focus();
        }));
      }
      if(j.state==='unknown'){
        next.append(element('p',jobScope(j),'location'));
        actions.append(button('核对中断的工作',async()=>{
          if(await confirmAction('确认这件工作已停止？',jobScope(j)+'\n\n请先核对原工具的会话和已发生的变更。确认后会解除文件夹锁，不会重发。'))
            await act({action:'reconcile',id:j.id,allow:true});
        }));
      }else if(!summary&&!active(j))actions.append(button('归档本轮',async()=>{
        if(last&&prompt.value){warn('请先处理当前草稿。');return;}
        if(await confirmAction('归档这轮对话？','归档后这轮正文会从工作台清除，无法再从这里继续。'))await send('archive');
      }));
      next.append(actions);
      if(row)row.replaceWith(next);else thread.append(next);
      row=next;
      updateOutput(j,answer);
    }else if(active(j))updateOutput(j,row.querySelector('.answer'));
  }
  for(const node of rows.values())node.remove();
  thread.scrollTop=reset?(summary?0:thread.scrollHeight):scroll;
}
function render(data){
  if(!data.jobs||data.rev<=rev)return;
  const initial=rev===-1;
  rev=data.rev;jobs=data.jobs;groups=conversations(jobs);
  if(initial||projects.length!==data.projects.length){
    const last=el('project').value;
    el('project').replaceChildren(...data.projects.map((p,i)=>new Option(p.name,i)));
    if(last)el('project').value=last;
  }
  projects=data.projects;settings=data.settings;
  if(initial){
    clients=data.clients;
    clients.forEach(c=>el('client').add(new Option(names[c],c)));
  }
  for(const [key,submission] of uncertain){
    if(!jobs.some(j=>j.id===submission.id))continue;
    uncertain.delete(key);
    drafts.delete(key);
    if(key===selected&&prompt.value===submission.text){
      resetDraft();warn('已确认接收，无需重发。');
    }
  }
  if(selected&&!current()&&!prompt.value&&!refs.length&&!busy){
    openWork('',false);
  }
  const s=data.stats;
  const accepted=s.accepted?s.first+'/'+s.accepted+' 首次通过':'尚无人工验收';
  el('stats').textContent=s.tasks+' 件工作 · '+s.choices+' 次取舍 · '+s.blocks+' 次受阻 · '+s.decisions+' 次审批请求 · '+s.corrections+' 件调整 · '+accepted;
  el('insight').textContent=s.repeatChoices?s.repeatChoices+' 件工作多次请你决定。若反复遇到同一个问题，可把答案记入项目档案。':'';
  el('insight').hidden=!s.repeatChoices;
  drawList();drawThread();sync();
  if(el('prefs').open)showLearning();
}
async function act(body){
  if(busy)return false;
  let backToHome=false;
  busy=true;sync();
  try{
    const data=await request(body);
    render(data);warn('');
    backToHome=summary&&(body.action==='submit'||body.action==='reconcile'||
      (body.action==='decide'&&!current()?.last.approval));
    if(body.action==='submit'){
      drafts.delete(selected);
      // Capture from home leaves the input ready. In a conversation, stay with the reply.
      if(selected)selected=jobs.find(j=>j.id===body.id)?.task||body.id;
      else homeProject=el('project').value;
      resetDraft();options(false);
      drawer=false;layout();drawList();drawThread(true);prompt.focus();
    }
    return true;
  }catch(error){
    if(error.status===409){warn('未能处理，请核对工作状态、引用、登录和文件夹。');return false;}
    if(body.action==='submit'){
      if(jobs.some(j=>j.id===body.id)){
        drafts.delete(selected);resetDraft();
        warn('已确认接收，无需重发。');return true;
      }
      uncertain.set(selected,body);
    }
    warn('操作未确认，请先核对工作列表。不会自动重发。');
    return false;
  }finally{
    busy=false;
    if(backToHome||selected&&!current()&&!prompt.value&&!refs.length)openWork('',false);
    sync();
  }
}
el('composer').onsubmit=async e=>{
  e.preventDefault();
  if(el('send').disabled)return;
  if(local()){const view=local();resetDraft();drafts.delete(selected);sync();showToday(view);return;}
  const explicit=clientFor(),project=projectIndex(),permission=el('permission').value;
  const text=prompt.value,bound=parent()?.id;
  let client=explicit,reviewRevision;
  // Read-only work is routed atomically by the queue. For execution, bind the
  // authorization to the exact client whose permission policy was shown.
  if(permission==='ask'){
    busy=true;sync();
    try{
      if(!client)client=(await request({action:'suggest',kind:kind(),project})).client;
      const peer=!bound&&kind()==='code'?projects[project].card.reviewer:'';
      reviewRevision=peer?projects[project].card.revision:'';
      if(!client||modal()||!await confirmAction('允许在这个文件夹执行任务？',projects[project].path+
        (peer?'\n完成后会将标题和结果摘录交给 '+names[peer]+' 独立验收。':'')+
        (client==='codex'?'\n可在工作区写入和执行命令，不再逐项询问。需要额外权限时停止。':
          '\n工具可按本机权限执行命令、修改项目。需要额外批准时会在这里询问。')))return;
    }catch{warn('暂时无法自动选择，请检查设置。');return;}
    finally{busy=false;sync();}
    if(bound!==parent()?.id||el('send').disabled||text!==prompt.value||permission!==el('permission').value||
       project!==projectIndex()||explicit!==clientFor())return;
  }
  await act({action:'submit',id:crypto.randomUUID(),client,kind:kind(),project,permission,text,parent:bound,planning,briefing:true,reviewRevision,refs:refs.map(({id,text})=>({id,text}))});
};
prompt.oninput=()=>{
  if(uncertain.has(selected)&&prompt.value!==uncertain.get(selected).text)uncertain.delete(selected);
  if(!prompt.value&&!refs.length){
    choice='';anchor=null;planning=false;
    if(current())el('project').value=String(current().last.project);
    if(selected&&!current()){openWork('');return;}
  }else if(!anchor)bindDraft();
  matchProject();sync();
};
prompt.onkeydown=e=>{
  if(e.key==='Enter'&&(e.metaKey||e.ctrlKey)&&!e.isComposing){e.preventDefault();el('composer').requestSubmit();}
};
function quick(){
  if(modal())return;
  folded=true;openWork('');
}
el('home').onclick=el('new').onclick=el('quick').onclick=quick;
function options(show){
  el('options').hidden=!show;
  el('more').setAttribute('aria-expanded',String(show));
}
el('more').onclick=()=>options(el('options').hidden);
el('scope').onclick=()=>{
  if(!projects.length&&invoke)el('add').click();
  else{options(true);el('project').focus();}
};
el('dayView').onclick=()=>{drawer=false;layout();showToday('today');};
el('toggle').onclick=()=>{
  if(small.matches)drawer=!drawer;
  else{folded=document.body.classList.contains('sidebar');focus=false;}
  layout();
};
el('shade').onclick=()=>{drawer=false;layout();};
el('focus').onclick=()=>{focus=!focus;drawer=false;folded=true;layout();};
small.addEventListener('change',()=>{drawer=false;layout();});
el('search').oninput=drawList;
el('context').onclick=()=>{
  choice=conflict()||parent()?'new':'continue';
  if(choice==='continue')bindDraft();
  if(parent())el('project').value=String(parent().project);
  el('permission').value='read';sync();prompt.focus();
};
document.addEventListener('keydown',event=>{
  if(event.isComposing||modal())return;
  if(event.key==='Escape'&&!el('options').hidden){options(false);prompt.focus();return;}
  if(event.key==='Escape'&&drawer){drawer=false;layout();return;}
  if(!event.metaKey&&!event.ctrlKey)return;
  const action={l:()=>prompt.focus(),j:quick,b:()=>el('toggle').click()}[event.key.toLowerCase()];
  if(action){event.preventDefault();action();}
});
el('client').onchange=()=>{sync();};
el('project').onchange=()=>{
  if(current())choice='new';
  useProject(projectIndex());
};
el('permission').onchange=()=>{options(false);sync();prompt.focus();};
el('add').onclick=async()=>{
  if(scoped())return;
  const initial=prompt.value;
  const key=selected;
  try{
    const path=await invoke('choose_project_folder');
    if(!path||key!==selected||parent()||busy||scoped()||prompt.value!==initial)return;
    const result=await request({action:'add',path});
    render(result);
    if(key!==selected||parent()||busy||scoped()||prompt.value!==initial)return;
    if(current())choice='new';
    useProject(result.project);warn('');
  }catch{warn('无法添加文件夹，请检查路径和访问权限。');}
};
const roleNames={lead:'领航员',research:'分析与设计',code:'全栈研发',review:'产品验收',writing:'知识与写作'};
const examples={lead:'理解目标，协调工作，汇总结果',research:'比较方案、说明取舍',code:'实现改动并验证',review:'独立检查结果和证据',writing:'整理材料，写给目标读者'};
function toolOptions(select,empty){
  select.replaceChildren(new Option(empty,''));
  for(const [id,name] of Object.entries(names))select.add(new Option(name,id));
}
function editRoles(){
  el('roles').replaceChildren();el('roleStatus').textContent='';
  for(const [key,label] of Object.entries(roleNames)){
    const row=element('div',null,'assignment');
    const line=element('label',label,'bar');
    const select=element('select'),description=element('input');
    select.id='role-'+key;description.id='job-'+key;
    toolOptions(select,key==='lead'?'自动选择':'跟随领航员');
    select.value=settings.roles[key].client;
    description.value=settings.roles[key].description;
    description.placeholder=examples[key];description.maxLength=260;
    description.setAttribute('aria-label',label+'职责');
    line.append(select);row.append(line,description);el('roles').append(row);
  }
  el('rotation').checked=settings.rollover;
}
el('saveRoles').onclick=async()=>{
  const roles={};
  for(const key of Object.keys(roleNames))roles[key]={client:el('role-'+key).value,description:el('job-'+key).value};
  const value={about:settings.about,rollover:el('rotation').checked,roles};
  const ok=await act({action:'personal',id:crypto.randomUUID(),value});
  if(ok)el('client').value='';
  el('roleStatus').textContent=ok?'已保存，下一件新工作生效。':'未能确认保存，请重新检查。';
};
function readCard(){
  const project=projects[el('bookProject').value];
  if(!project)return;
  el('bookPath').textContent=project.path;
  for(const key of ['aliases','goal','decisions','reviewer'])el(key).value=project.card[key];
  el('bookStatus').textContent='';
}
el('bookProject').onchange=readCard;
el('records').onclick=()=>{
  if(!settings||busy)return;
  el('about').value=settings.about;
  el('bookStatus').textContent='';
  const list=el('bookProject');
  list.replaceChildren();
  projects.forEach((p,i)=>{if(!p.inbox)list.add(new Option(p.name,i));});
  if(projects[projectIndex()]&&!projects[projectIndex()].inbox)list.value=String(projectIndex());
  el('projectNotes').hidden=!list.options.length;
  el('withoutProject').hidden=!!list.options.length;
  toolOptions(el('reviewer'),'关闭');
  readCard();
  el('notebook').showModal();
};
el('closeBook').onclick=()=>el('notebook').close();
el('saveAbout').onclick=async()=>{
  const ok=await act({action:'personal',id:crypto.randomUUID(),value:{...settings,about:el('about').value}});
  el('bookStatus').textContent=ok?'个人说明已保存。':'未能确认保存。';
};
el('saveProject').onclick=async()=>{
  const project=Number(el('bookProject').value);
  const value=Object.fromEntries(['aliases','goal','decisions','reviewer'].map(k=>[k,el(k).value]));
  const allow=!!value.reviewer&&projects[project].card.reviewer!==value.reviewer;
  if(allow){
    if(!await confirmAction('开启独立验收？',projects[project].path+'\n确认执行的新开发任务完成后，将把标题和最多 1600 字结果交给 '+names[value.reviewer]+' 做一次只读验收，可能产生额外费用。'))return;
  }
  const ok=await act({action:'project',id:crypto.randomUUID(),project,value,allow});
  el('bookStatus').textContent=ok?'项目档案已保存。':'未能确认保存。';
};
function showMeter(){
  const {ms,brief,full,paused}=meter.totals();
  const duration=ms<60000?Math.round(ms/1000)+' 秒':Math.round(ms/6000)/10+' 分钟';
  el('spent').textContent=(meter.sessionOnly()?'存储不可用，仅本窗口有效 · ':'')+(paused?'已暂停 · ':'')+'查看约 '+duration+' · 摘要 '+brief+' 次 · 完整对话 '+full+' 次';
  el('pauseMeter').textContent=paused?'恢复统计':'暂停统计';
}
el('pauseMeter').onclick=()=>{meter.pause(!meter.totals().paused);showMeter();};
el('clearMeter').onclick=async()=>{
  if(await confirmAction('清除本机查看统计？','工作记录、档案和验收反馈都会保留。')){
    meter.clear();showMeter();
  }
};
el('settings').onclick=()=>{if(!settings||busy)return;meter.stop();showMeter();editRoles();showLearning();el('prefs').showModal();diagnose();};
el('close').onclick=()=>el('prefs').close();
el('refresh').onclick=()=>diagnose();
function todo({group,reason}){
  const row=button('',()=>{
    el('today').close();
    openUpdate(group);
  },'todo '+(attention(group.last)?'urgent':''));
  row.append(element('i',null,'dot '+group.last.state),element('span',group.title),
    element('small',projects[group.last.project].name,'project'),element('small',reason));
  row.title=group.title+' · '+projects[group.last.project].path;
  return row;
}
function statusLabel({kind,items}){
  if(kind==='decision')return items.length>1?items.length+' 件等你处理':labels[statusKey(items[0].last)];
  if(kind==='active')return items.length>1?items.length+' 件处理中':labels[items[0].last.state];
  return {review:items[0].last.outcome==='result'?'查看结果':'查看回复',revise:'待调整',failed:'未完成'}[items[0].last.state];
}
function showActivity(row){
  const dialog=el('activity');
  el('activityTitle').textContent=statusLabel(row);
  dialog.dataset.kind=row.kind;
  el('activityItems').replaceChildren(...row.items.map(g=>{
    const item=button('',()=>{
      dialog.close();openUpdate(g);
    },'todo');
    item.append(element('i',null,'dot '+statusKey(g.last)),element('span',g.title),element('small',labels[statusKey(g.last)]));
    item.title=g.title+' · '+projects[g.last.project].path;
    return item;
  }));
  if(!dialog.open)dialog.showModal();
}
el('dismissActivity').onclick=()=>el('activity').close();
function showAgenda(){
  const pane=el('agenda');
  const rows=homeStatus(groups).filter(r=>!focus||r.kind==='decision');
  pane.hidden=!!selected||!rows.length;
  if(pane.hidden&&!el('activity').open)return;
  const signature=JSON.stringify(rows.map(r=>r.items.map(g=>[g.last.id,g.last.state,g.title])));
  if(pane.dataset.signature===signature)return;
  pane.dataset.signature=signature;
  if(el('activity').open){
    const row=rows.find(r=>r.kind===el('activity').dataset.kind);
    if(row)showActivity(row);else el('activity').close();
  }
  pane.replaceChildren(...rows.map(row=>{
    const group=row.items[0],multiple=row.items.length>1;
    const entry=button('',()=>{
      if(multiple)showActivity(row);
      else openUpdate(group);
    },'statusRow '+row.kind+' '+group.last.state);
    if(row.kind==='result'&&!group.last.outcome)entry.classList.add('unverified');
    const icon=element('i',null,'signal');
    icon.setAttribute('aria-hidden','true');
    const title=multiple?row.items.map(g=>g.title).join('、'):group.title;
    entry.append(icon,element('strong',statusLabel(row)),element('span',title));
    entry.title=multiple?statusLabel(row):title+' · '+projects[group.last.project].name;
    entry.setAttribute('aria-label',statusLabel(row)+'，'+title);
    if(row.kind!=='result')return entry;
    const line=element('div',null,'resultRow');
    const file=button('收起',()=>act({action:'file',id:group.last.id,allow:true}),'file');
    file.title='移到历史，保留会话，不计为验收';
    line.append(entry,file);
    return line;
  }));
  if(rows[0]?.kind==='result'&&rows[0].items[0].last.state==='review'){
    const job=rows[0].items[0].last;
    const links=element('div',null,'deliverables');
    pane.append(links);
    request({action:'output',id:job.id}).then(({text,brief})=>{
      if(links.isConnected)resultLinks(job,links,text,2,brief);
    }).catch(()=>{ /* The full result remains accessible from the status row. */ });
  }
}
function showToday(view){
  const decisions=view==='decision';
  const items=nextActions(groups.filter(g=>!decisions||attention(g.last)));
  el('todayTitle').textContent=decisions?'等你决定':'今天先做什么';
  el('actions').replaceChildren(...items.map(todo));
  if(!items.length)el('actions').append(element('p',decisions?'目前没有需要你决定的工作。':'暂时没有需要处理的工作。'));
  const project=projectIndex(),draft=planDraft(groups,project,labels);
  const occupied=selected?drafts.has(''):!!(prompt.value||refs.length);
  el('plan').hidden=decisions||!draft||!!occupied;
  el('planNote').textContent=decisions?'优先列出中断和授权，同类按等待时间排序，最多三件。':
    occupied?'新工作中已有草稿，请先处理草稿。':
    draft?'可用「'+projects[project].name+'」的工作标题和状态起草清单。编辑后手动发送，才会请 AI 分析依赖和优先级。':'这里只展示本地建议。';
  el('plan').onclick=()=>{
    if(busy||project!==projectIndex()||selected&&drafts.has(''))return;
    el('today').close();openWork('');
    if(selected||prompt.value||refs.length)return;
    planning=true;choice='new';el('project').value=String(project);
    prompt.value=draft;prompt.scrollTop=0;prompt.oninput();prompt.focus();
  };
  el('today').showModal();
}
el('dismissToday').onclick=()=>el('today').close();
el('dismissWork').onclick=()=>el('workOptions').close();
el('manage').onclick=()=>{
  const job=current().last,dialog=el('workOptions');
  el('nickname').value=job.nickname||'';
  const area=el('priorities');
  area.replaceChildren();
  for(const [action,on,off,enabled] of [
    ['pin','标为优先','取消优先',job.pinned],['later','一小时后再看','恢复提醒',job.deferUntil>Date.now()]
  ]){
    if(!job.filed&&!needsReply(job)&&['review','failed','revise'].includes(job.state))area.append(button(enabled?off:on,()=>{
      dialog.close();act({action,id:job.id,allow:!enabled});
    }));
  }
  dialog.returnValue='';
  dialog.onclose=()=>{
    if(dialog.returnValue==='save')act({action:'rename',id:job.id,nickname:el('nickname').value});
  };
  dialog.showModal();
};
function availableSources(){
  return groups.filter(g=>g.last.project===projectIndex()&&!g.last.restored&&!g.last.superseded&&!needsReply(g.last)&&
    ['review','accepted'].includes(g.last.state)&&!refs.some(r=>r.id===g.last.id));
}
el('dismissSources').onclick=()=>el('sources').close();
el('attach').onclick=()=>{
  const dialog=el('sources'),project=projectIndex();
  const rows=availableSources().map(({title,last})=>{
    const row=element('details');
    row.append(element('summary',title));
    row.ontoggle=async()=>{
      if(!row.open||row.children.length>1)return;
      const preview=element('pre','读取中…');row.append(preview);
      try{
        const ref=await request({action:'reference',id:last.id,project});
        preview.textContent=ref.text;
        row.append(button(ref.clipped?'添加以上摘录（已截断）':'添加到新工作',()=>{
          if(project!==projectIndex()||parent()||!availableSources().some(g=>g.last.id===last.id)){
            preview.textContent='工作状态已改变，请重新选择。';return;
          }
          refs=[...refs,{...ref,title}];choice='new';el('permission').value='read';
          dialog.close();options(false);sync();prompt.focus();
        }));
      }catch{preview.textContent='结果已不可用，请重新选择。';}
    };
    return row;
  });
  el('choices').replaceChildren(...rows);
  dialog.onclose=()=>el('choices').replaceChildren();
  dialog.showModal();
};
function showSuggestions(){
  showAgenda();
  const choices=el('ambiguity');
  if(choices.dataset.ids!==ambiguous.join()){
    choices.dataset.ids=ambiguous.join();
    choices.replaceChildren(...ambiguous.map(i=>{
      const {name,path}=projects[i];
      const duplicate=ambiguous.some(j=>j!==i&&projects[j].name===name);
      const option=button(duplicate?path:name,()=>useProject(i));
      option.title=path;
      return option;
    }));
  }
  const attached=el('attached'),matches=el('matches');
  const ids=refs.map(r=>r.id).join(',');
  if(attached.dataset.ids!==ids){
    attached.dataset.ids=ids;
    attached.replaceChildren(...refs.map(ref=>{
      const row=element('details');
      row.append(element('summary',ref.title+(ref.clipped?' · 摘录':'')),element('pre',ref.text),
        button('移除引用',()=>{
          if(busy||uncertain.has(selected))return;
          refs=refs.filter(r=>r.id!==ref.id);sync();
        }));
      return row;
    }));
  }
  const signature=JSON.stringify([selected,rev,prompt.value,projectIndex(),choice,scoped(),busy,focus,uncertain.has(selected)]);
  if(matches.dataset.signature===signature)return;
  matches.dataset.signature=signature;
  matches.replaceChildren();
  if(busy||ambiguous.length||scoped()||choice||focus||uncertain.has(selected)||conflict())return;
  if(!selected&&!chosen&&projects[projectIndex()]?.inbox&&!local()){
    const i=projectHint(projects,prompt.value);
    if(i>=0){
      const pick=button('使用「'+projects[i].name+'」的档案',()=>useProject(i));
      pick.title='目标或决定中有相似内容，点击后切换到 '+projects[i].path;
      matches.append(pick);return;
    }
  }
  const options=related(groups,projectIndex(),prompt.value,selected);
  for(const g of options){
    if(drafts.has(g.id)||uncertain.has(g.id))continue;
    matches.append(button('继续「'+g.title+'」',()=>{
      const latest=groups.find(item=>item.id===g.id)?.last;
      if(busy||modal()||drafts.has(g.id)||latest?.id!==g.last.id||!latest.resumable||latest.project!==projectIndex())return;
      const text=prompt.value;
      resetDraft();openWork(g.id);
      prompt.value=text;choice='continue';bindDraft();sync();
    }));
  }
}
function showLearning(){
  const area=el('learning'),project=projectIndex(),dir=projects[project];
  const signature=JSON.stringify([project,dir?.learning]);
  if(area.dataset.signature===signature)return;
  area.dataset.signature=signature;
  area.replaceChildren();
  if(!dir)return;
  const {paused,entries}=dir.learning;
  const kinds={code:'开发',review:'评审',research:'分析',writing:'写作'};
  area.append(element('h3',dir.name+' · 回答偏好'+(paused?'（已暂停）':'')),
    element('p','点「需要调整」后提出格式要求，再点「符合预期」。两件同类工作验证后，用于本文件夹新的分析与起草。'));
  for(const e of entries)area.append(element('p',kinds[e.kind]+' · '+e.label+' · '+e.count+' 件'+(e.enabled?' · 已生效':'')));
  const actions=element('div',null,'actions');
  const change=async mode=>{
    if(mode==='reset'&&!await confirmAction('清除这个文件夹的回答偏好？','清除已学和待验证的格式，不影响工作和验收记录。'))return;
    if(!await act({action:'learning',id:crypto.randomUUID(),project,mode,allow:mode==='reset'})){
      area.append(element('p','更改未确认，请重新检查。'));
    }
  };
  actions.append(button(paused?'恢复学习':'暂停学习',()=>change(paused?'resume':'pause')),
    button('清除偏好',()=>change('reset')));
  area.append(actions);
}
async function diagnose(){
  if(diagnosing)return;
  diagnosing=true;el('refresh').disabled=true;
  try{
    const {hosts,install}=await request({action:'hosts'});
    health=hosts;
    for(const option of el('client').options)option.disabled=hosts.some(h=>h.client===option.value&&h.login==='missing');
    const installing=install?.state==='busy';
    const rows=hosts.map(({client,plugins,login,error,available})=>{
      const row=element('div');
      row.append(element('strong',names[client]));
      if(!available){row.append(element('p','未找到客户端，请安装后重启'));return row;}
      const used=jobs.some(j=>j.client===client&&!j.restored&&['accepted','revise','review'].includes(j.state));
      const auth=login==='ready'?'已登录':login==='missing'?'需登录':used?'本次会话已连接':'登录待核对';
      row.append(element('p',auth+' · '+(error||plugins.enabled.length+'/6 个插件已启用')));
      if(plugins){
        const {disabled,missing,mixed,versions}=plugins;
        const details=element('details');details.append(element('summary','查看插件'));
        for(const [name,v] of Object.entries(versions))details.append(element('div',name+' · '+v+(disabled.includes(name)?' · 已停用':'')));
        if(mixed)details.append(element('p','版本不一致，请核对兼容性'));
        row.append(details);
        if(missing.length&&!installing)row.append(button('补齐 '+missing.length+' 个插件',async()=>{
          if(!await confirmAction('为 '+names[client]+' 安装插件？','来源 github.com/wdx9413/craft-marketplace\n'+missing.join('、')+
            '\n沿用客户端市场。可能新增市场并安装可执行的 Hook。已停用项保持原状。'))return;
          try{await request({action:'install',client,names:missing,confirm:true});await diagnose();}
          catch{row.append(element('p','安装未确认，请重新检查。'));}
        }));
      }
      if(install?.client===client)row.append(element('p',installing?'安装中…':install.state==='ready'?'已安装，请重启会话并核对 Hook 信任。':'未能确认安装，请核对官方市场来源和网络。'));
      return row;
    });
    el('hosts').replaceChildren(...rows);
    if(installing)setTimeout(diagnose,2500);
    updateHealth();
  }catch{el('hosts').textContent='诊断失败，请稍后重新检查。';}
  finally{diagnosing=false;el('refresh').disabled=false;}
}
function updateHealth(){
  el('health').textContent=!online?'连接中断':!clients.length?'需要设置':
    health?.some(h=>h.available&&(h.error||h.login==='missing'||h.plugins?.missing.length))?'待检查':'';
}
async function poll(){
  try{
    const data=await request({action:'status',rev});
    online=true;render(data);
  }catch{online=false;}
  updateHealth();sync();setTimeout(poll,document.hidden?6000:1100);
}
async function boot(){
  layout();
  if(invoke){
    const error=await invoke('workbench_startup_error');
    if(error){warn(error);return;}
    window.__TAURI__.event?.listen('craft-entry-open',quick).catch(()=>{});
  }
  const mod=/mac/i.test(navigator.platform)?'⌘':'Ctrl +';
  el('shortcut').textContent=mod+' Enter 发送';
  el('newKey').textContent=mod+' J';
  await poll();
}
boot().catch(()=>warn('无法连接本机工作台，请重启应用。'));
