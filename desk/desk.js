import {active,attention,conversations,destination,recallDraft,draftConflict} from './work.js';
const el=id=>document.getElementById(id);
const invoke=window.__TAURI__?.core?.invoke;
const token=invoke?'':location.hash.slice(1)||sessionStorage.getItem('desk');
if(token){sessionStorage.setItem('desk',token);history.replaceState(null,'','/');}
const labels={review:'已完成',accepted:'已验收',revise:'修改中',approval:'等你决定',unknown:'中断待确认',
  failed:'未完成',cancelled:'已停止',queued:'排队中',running:'执行中',stopping:'停止中'};
const names={codex:'Codex',claude:'Claude',agy:'Antigravity'};
const prompt=el('prompt');
let rev=-1,busy=false,online=false,selected='',anchor,health,diagnosing=false;
let jobs=[],projects=[],clients=[];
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
let groups=[],choice='',suggestion,sequence=0,focus=false,folded=false,drawer=false;
const small=matchMedia('(max-width: 760px)');
const current=()=>groups.find(g=>g.id===selected);
const target=()=>destination(current(),prompt.value,choice);
const parent=()=>target()==='continue'?current()?.last:null;
const conflict=()=>draftConflict(anchor,current()?.last,choice,el('project').value);
const bindDraft=()=>{
  const last=current()?.last;
  anchor=last&&{id:last.id,project:last.project,client:last.client};
};
const clientFor=()=>parent()?.client||el('client').value||suggestion;
const kind=()=>parent()?.kind||(/审查|评审|review/i.test(prompt.value)?'review':
  /改|修|实现|代码|测试|开发|build|fix/i.test(prompt.value)?'code':
  /写|文档|总结|周报|起草/i.test(prompt.value)?'writing':'research');

function sync(){
  const prev=parent(),project=projects[el('project').value],client=clientFor();
  const missing=health?.some(h=>h.client===client&&h.login==='missing');
  const reason=uncertain.has(selected)?'发送未确认，请核对后再编辑。':
    conflict()?'原对话已变化，请重新选择这份草稿的去向。':
    !online?'正在连接工作台…':!project?'先选择这件工作所在的文件夹':
    project.locked?'请先核对中断的工作':prev&&active(prev)?'正在处理。可以先写下追问，或另开一件工作。':
    prev&&!prev.resumable?'这次对话无法继续，可以另开一件工作':
    missing||!clients.length||client&&!clients.includes(client)?'请在设置中检查登录和可用工具':
    !client?'暂时无法自动选择，请检查设置':'';
  el('send').disabled=!!reason||busy||!prompt.value.trim();
  el('route').textContent=reason||(el('permission').value==='ask'?'执行前会请你确认':'');
  el('project').title=project?.path||'';
  el('project').hidden=!projects.length;
  el('project').disabled=!!prev||busy;
  el('add').hidden=!invoke||!!prev;
  el('add').disabled=busy;
  el('add').querySelector('span').textContent=projects.length?'':'打开文件夹';
  el('add').title='添加文件夹';
  el('context').hidden=!current()&&!conflict();
  el('context').disabled=busy;
  el('context').textContent=conflict()?'保留草稿，改为新工作':prev?'继续当前对话  ·  另开一件':'作为新工作发送  ·  改为追问';
  prompt.placeholder=prev?'继续问，或告诉我哪里需要调整…':'写下你想完成的事…';
  el('permission').disabled=busy;
  prompt.readOnly=busy;
}
async function suggest(){
  const n=++sequence;
  if(parent()||el('client').value||!clients.length){sync();return;}
  const category=kind();
  try{
    const plan=await request({action:'suggest',kind:category});
    if(n===sequence)suggestion=plan.client;
  }catch{if(n===sequence)suggestion=null;}
  sync();
}
function layout(){
  const show=small.matches?drawer:!focus&&!folded;
  document.body.classList.toggle('sidebar',show);
  el('side').hidden=!show;
  el('toggle').setAttribute('aria-expanded',String(show));
  el('shade').hidden=!show||!small.matches;
  el('focus').setAttribute('aria-pressed',String(focus));
  el('focus').querySelector('span').textContent=focus?'退出专注':'专注';
}
function remember(){
  if(prompt.value)drafts.set(selected,{text:prompt.value,project:el('project').value,choice,anchor});
  else drafts.delete(selected);
}
function openWork(key,autofocus=true){
  if(busy||el('confirm').open||el('prefs').open)return;
  remember();
  selected=key;
  const draft=recallDraft(drafts,key,current()?.last.project??el('project').value);
  choice=draft.choice;anchor=draft.anchor;
  if(projects[draft.project])el('project').value=draft.project;
  prompt.value=draft.text;
  el('permission').value='read';
  drawer=false;layout();warn('');drawList();drawThread(true);sync();suggest();
  if(autofocus)prompt.focus();
}
function drawList(){
  const wait=groups.filter(g=>attention(g.last));
  el('pending').hidden=!wait.length;
  el('pending').textContent=wait.length+' 件等你决定';
  el('pending').onclick=()=>{
    const next=wait[(wait.indexOf(current())+1)%wait.length];
    if(next)openWork(next.id,false);
  };
  const term=el('search').value.trim().toLowerCase();
  const list=el('list');
  const orphans=[...drafts.keys()].filter(key=>key&&!groups.some(g=>g.id===key));
  const signature=JSON.stringify([selected,term,orphans,groups.map(g=>[g.id,g.title,g.last.state,g.last.id,drafts.has(g.id)]),drafts.has('')]);
  if(list.dataset.signature===signature)return;
  list.dataset.signature=signature;
  el('new').classList.toggle('draft',drafts.has(''));
  const scroll=list.scrollTop;
  list.replaceChildren();
  for(const [section,label] of [['decision','需要你决定'],['current','当前工作'],['history','历史工作']]){
    const matches=groups.filter(g=>g.section===section&&(!term||g.turns.some(j=>
      (j.title+' '+projects[j.project].name).toLowerCase().includes(term))));
    if(!matches.length&&section!=='current')continue;
    list.append(element('h3',label));
    if(!matches.length)list.append(element('p',term?'没有找到相关工作':'交代的工作会出现在这里。'));
    for(const g of matches){
      const j=g.last;
      const row=button('',()=>openWork(g.id),'row '+j.state);
      row.setAttribute('aria-current',String(g.id===selected));
      row.title=g.title+' · '+projects[j.project].path;
      row.append(element('i',null,'dot'),element('span',g.title),
        element('small',[projects[j.project].name,labels[j.state],drafts.has(g.id)?'草稿':''].filter(Boolean).join(' · ')));
      list.append(row);
    }
  }
  for(const key of orphans){
    list.append(button('未发送的草稿 · '+drafts.get(key).text.slice(0,10),()=>openWork(key)));
  }
  list.scrollTop=scroll;
}
function updateOutput(j,node){
  if(j.restored){node.textContent='上次对话的正文未保存在工作台。';return;}
  const version=String(rev);
  node.dataset.version=version;
  request({action:'output',id:j.id}).then(({text})=>{
    if(!node.isConnected||node.dataset.version!==version)return;
    const value=[j.reason,text,j.clipped?'内容已截断，请在原工具中查看全文。':''].filter(Boolean).join('\n');
    if(value&&node.textContent!==value)node.textContent=value;
  }).catch(()=>{if(node.dataset.version===version)node.textContent='读取失败，请重新打开这件工作。';});
}
function drawThread(reset=false){
  const group=current(),thread=el('thread');
  el('heading').textContent=group?.title||'新工作';
  el('welcome').hidden=!!group;
  thread.hidden=!group;
  if(reset||!group)thread.replaceChildren();
  if(!group)return;
  const scroll=thread.scrollTop;
  const rows=new Map([...thread.children].map(node=>[node.dataset.id,node]));
  for(const j of group.turns){
    let row=rows.get(j.id);
    rows.delete(j.id);
    const last=group.last===j;
    const signature=JSON.stringify([j.state,j.approval?.key,last,j.resumable]);
    if(row?.dataset.signature!==signature){
      const next=element('article');
      next.dataset.id=j.id;next.dataset.signature=signature;
      const answer=element('pre',j.state==='queued'?'等待前一项工作完成…':active(j)?'正在处理…':'','answer');
      const meta=element('div',null,'meta');
      const time=new Date(j.created).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
      meta.append(element('i',null,'dot '+j.state),element('span',labels[j.state]+' · '+time));
      const send=action=>act({action,id:j.id});
      if(active(j)&&j.state!=='stopping')meta.append(button('停止',()=>send('stop')));
      next.append(element('div',j.title,'question'),meta);
      if(j.approval){
        const {key,label}=j.approval;
        const decide=allow=>act({id:j.id,action:'decide',key,allow});
        const panel=element('section',null,'decision');
        panel.append(element('strong','需要你的同意才能继续'),element('pre',label),
          button('拒绝',()=>decide(false)),button('仅允许这次',()=>decide(true),'primary'));
        next.append(panel);
      }
      next.append(answer);
      const actions=element('div',null,'actions');
      if(last&&j.state==='review'){
        actions.append(button('符合预期',()=>send('accept')),button('需要调整',async()=>{
          if(await send('revise'))prompt.focus();
        }));
      }
      if(j.state==='unknown'){
        actions.append(button('核对中断的工作',async()=>{
          if(await confirmAction('确认这件工作已停止？','请先核对原工具的会话和已发生的变更。确认后会解除文件夹锁，不会重发。'))
            await act({action:'reconcile',id:j.id,allow:true});
        }));
      }else if(!active(j))actions.append(button('归档本轮',async()=>{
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
  thread.scrollTop=reset?thread.scrollHeight:scroll;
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
  projects=data.projects;
  if(initial){
    clients=data.clients;
    clients.forEach(c=>el('client').add(new Option(names[c],c)));
    suggest();
  }
  for(const [key,submission] of uncertain){
    if(!jobs.some(j=>j.id===submission.id))continue;
    uncertain.delete(key);
    drafts.delete(key);
    if(key===selected&&prompt.value===submission.text){
      prompt.value='';choice='';anchor=null;el('permission').value='read';warn('已确认接收，无需重发。');
    }
  }
  if(selected&&!current()&&!prompt.value&&!busy){
    openWork('',false);
  }
  const s=data.stats;
  el('stats').textContent=s.tasks+' 件工作 · '+s.decisions+' 次审批请求 · '+s.corrections+' 件调整 · '+s.first+'/'+s.accepted+' 首次通过';
  drawList();drawThread();sync();
}
async function act(body){
  if(busy)return false;
  busy=true;sync();
  try{
    const data=await request(body);
    render(data);warn('');
    if(body.action==='submit'){
      drafts.delete(selected);
      selected=jobs.find(j=>j.id===body.id)?.task||body.id;
      prompt.value='';choice='';anchor=null;el('permission').value='read';
      drawer=false;layout();drawList();drawThread(true);prompt.focus();
    }
    return true;
  }catch(error){
    if(error.status===409){warn('未能处理，请核对登录、工作状态和文件夹。');return false;}
    if(body.action==='submit'){
      if(jobs.some(j=>j.id===body.id)){
        drafts.delete(selected);prompt.value='';choice='';anchor=null;el('permission').value='read';
        warn('已确认接收，无需重发。');return true;
      }
      uncertain.set(selected,body);
    }
    warn('操作未确认，请先核对工作列表。不会自动重发。');
    return false;
  }finally{
    busy=false;
    if(selected&&!current()&&!prompt.value)openWork('',false);
    sync();
  }
}
el('composer').onsubmit=async e=>{
  e.preventDefault();
  if(el('send').disabled)return;
  const client=clientFor(),project=Number(el('project').value),permission=el('permission').value;
  const text=prompt.value,bound=parent()?.id;
  if(permission==='ask'&&!await confirmAction('允许在这个文件夹执行任务？',projects[project].path+
    (client==='codex'?'\n可在工作区写入和执行命令，不再逐项询问。需要额外权限时停止。':
      '\n工具可按本机权限执行命令、修改项目。需要额外批准时会在这里询问。')))return;
  if(bound!==parent()?.id||el('send').disabled||text!==prompt.value||permission!==el('permission').value||
     project!==Number(el('project').value)||client!==clientFor())return;
  await act({action:'submit',id:crypto.randomUUID(),client,kind:kind(),project,permission,text,parent:bound});
};
let typing;
prompt.oninput=()=>{
  if(uncertain.has(selected)&&prompt.value!==uncertain.get(selected).text)uncertain.delete(selected);
  if(!prompt.value){
    choice='';anchor=null;
    if(current())el('project').value=String(current().last.project);
    if(selected&&!current()){openWork('');return;}
  }else if(!anchor)bindDraft();
  clearTimeout(typing);sync();typing=setTimeout(suggest,240);
};
prompt.onkeydown=e=>{
  if(e.key==='Enter'&&(e.metaKey||e.ctrlKey)&&!e.isComposing){e.preventDefault();el('composer').requestSubmit();}
};
function quick(){
  if(el('prefs').open||el('confirm').open)return;
  openWork('');
}
el('new').onclick=el('quick').onclick=quick;
el('toggle').onclick=()=>{
  if(small.matches)drawer=!drawer;
  else{folded=document.body.classList.contains('sidebar');focus=false;}
  layout();
};
el('shade').onclick=()=>{drawer=false;layout();};
el('focus').onclick=()=>{focus=!focus;drawer=false;folded=false;layout();};
small.addEventListener('change',()=>{drawer=false;layout();});
el('search').oninput=drawList;
el('context').onclick=()=>{
  choice=conflict()||parent()?'new':'continue';
  if(choice==='continue')bindDraft();
  if(parent())el('project').value=String(parent().project);
  el('permission').value='read';sync();suggest();prompt.focus();
};
document.addEventListener('keydown',event=>{
  if(event.isComposing||el('prefs').open||el('confirm').open)return;
  if(event.key==='Escape'&&drawer){drawer=false;layout();return;}
  if(!event.metaKey&&!event.ctrlKey)return;
  const action={l:()=>prompt.focus(),j:quick,b:()=>el('toggle').click()}[event.key.toLowerCase()];
  if(action){event.preventDefault();action();}
});
el('client').onchange=()=>{sync();suggest();};
el('project').onchange=()=>{if(current())choice='new';el('permission').value='read';sync();};
el('permission').onchange=sync;
el('add').onclick=async()=>{
  if(projects.length&&prompt.value.trim()){warn('请先处理当前文件夹中的草稿。');return;}
  const key=selected;
  try{
    const path=await invoke('choose_project_folder');
    if(!path||key!==selected||parent()||busy||projects.length&&prompt.value.trim())return;
    const result=await request({action:'add',path});
    render(result);
    if(key!==selected||parent()||busy||projects.length>1&&prompt.value.trim())return;
    if(current())choice='new';
    el('project').value=result.project;el('permission').value='read';warn('');sync();prompt.focus();
  }catch{warn('无法添加文件夹，请检查路径和访问权限。');}
};
el('settings').onclick=()=>{el('prefs').showModal();diagnose();};
el('close').onclick=()=>el('prefs').close();
el('refresh').onclick=()=>diagnose();
async function diagnose(){
  if(diagnosing)return;
  diagnosing=true;el('refresh').disabled=true;
  try{
    const {hosts,install}=await request({action:'hosts'});
    health=hosts;
    for(const option of el('client').options)option.disabled=hosts.some(h=>h.client===option.value&&h.login==='missing');
    suggest();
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
