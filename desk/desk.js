const el=id=>document.getElementById(id);
const invoke=window.__TAURI__?.core?.invoke;
const token=invoke?'':location.hash.slice(1)||sessionStorage.getItem('desk');
if(token){sessionStorage.setItem('desk',token);history.replaceState(null,'','/');}
const labels={review:'待验收',accepted:'已验收',revise:'需改进',approval:'等你决定',unknown:'中断待确认',
  failed:'未完成',cancelled:'已停止',queued:'排队中',running:'执行中',stopping:'停止中'};
const names={codex:'Codex',claude:'Claude',agy:'Antigravity'};
const prompt=el('prompt');
const stale=()=>parent&&!jobs.some(j=>j.id===parent.id&&j.resumable);
const live=j=>['running','approval','queued','stopping'].includes(j.state);
let rev=-1,busy=false,online=false,selected='',parent=null,uncertain,health,diagnosing=false;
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
const kind=()=>parent?.kind||(/审查|评审|review/i.test(prompt.value)?'review':
  /改|修|实现|代码|测试|开发|build|fix/i.test(prompt.value)?'code':
  /写|文档|总结|周报|起草/i.test(prompt.value)?'writing':'research');
let suggestion,sequence=0;
function sync(){
  const project=projects[el('project').value];
  const editing=el('permission').value==='ask';
  const client=el('client').value||suggestion;
  const missing=health?.some(h=>h.client===client&&h.login==='missing');
  el('project').title=project?.path||'';
  el('route').textContent=!clients.length?'未找到客户端，请检查设置':
    !project?'点击 ＋ 打开文件夹':project.locked?'先展开中断任务，核对是否已停止':
    missing?'请先登录所选客户端':stale()?'接续目标已变化，请先保留草稿并重新选择':!client?'请选择客户端':
    names[client]+' · '+(editing?'可执行命令和修改文件':'分析与起草');
  el('send').disabled=!online||busy||!project||project.locked||missing||stale()||!client||!prompt.value.trim()||!!uncertain;
  el('context').hidden=!parent;
  el('target').textContent=parent?'接续 · '+parent.title:'';
  el('client').disabled=!!parent;
  el('project').disabled=!!parent||!projects.length;
  el('add').disabled=!!parent;
}
async function suggest(){
  const n=++sequence;
  if(!clients.length||el('client').value){sync();return;}
  suggestion=null;sync();
  try{
    const plan=await request({action:'suggest',kind:kind()});
    if(n===sequence){suggestion=plan.client;el('route').title=plan.reason;sync();}
  }catch{if(n===sequence)el('route').textContent='请选择可用的客户端';}
}
function follow(j,submitted=false){
  if(!submitted && (busy||prompt.value.trim())){
    warn('当前草稿已保留。请先处理草稿再切换任务。');return;
  }
  parent=j;
  if(j){
    el('project').value=String(j.project);el('client').value=j.client;
  }else el('client').value='';
  el('permission').value='read';suggest();prompt.focus();
}
function updateOutput(j,article){
  const result=article.querySelector('pre.answer');
  if(!result)return;
  request({action:'output',id:j.id}).then(({text})=>{
    if(article.isConnected && selected===j.id){
      const val=[j.reason,text,j.clipped?'已截断，请到原生客户端查看完整内容。':'',
        j.restored?'工作台未保存对话正文。请核对原客户端记录，再决定是否接续。':''].filter(Boolean).join('\n');
      if(result.textContent!==val)result.textContent=val||'等待客户端回复…';
    }
  }).catch(()=>{result.textContent='结果读取失败，请重新查看';});
}
function draw(j){
  const article=element('article',null,j.state);
  article.dataset.id=j.id;
  const line=element('div',null,'entry');
  const summary=button(j.title,()=>{
    selected=selected===j.id?'':j.id;
    drawList();
  },'summary');
  summary.setAttribute('aria-expanded',String(selected===j.id));
  const meta=element('div',null,'meta');
  const when=new Date(j.created).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
  meta.append(element('i',null,'dot'),[labels[j.state],projects[j.project].name,names[j.client],when].join(' · '));
  summary.append(meta);
  summary.title=projects[j.project].path+' · '+(j.task||j.id);
  line.append(summary);
  const send=action=>act({action,id:j.id});
  if(live(j)&&j.state!=='stopping')line.append(button('停止',()=>send('stop')));
  else if(j.resumable&&clients.includes(j.client))line.append(button('接续',()=>follow(j)));
  article.append(line);
  if(j.approval){
    const {key,label}=j.approval;
    const decide=allow=>act({id:j.id,action:'decide',key,allow});
    article.append(element('pre',label),button('拒绝',()=>decide(false)),button('仅允许这次',()=>decide(true),'primary'));
  }
  if(selected===j.id){
    const answer=element('pre',null,'answer');
    const actions=element('div',null,'actions');
    if(j.state==='review'){
      actions.append(button('验收通过',()=>send('accept')),button('需要改进',async()=>{
        if(await send('revise')&&j.resumable)follow(j);
      }));
    }
    if(j.state==='unknown'){
      actions.append(button('核对中断任务',async()=>{
        if(await confirmAction('确认原客户端已停止？','请先核对原生会话和已产生的变更。确认后将解除工作区锁，不会重新提交任务。'))
          await act({action:'reconcile',id:j.id,allow:true});
      }));
    }else if(!live(j))actions.append(button('归档',()=>send('archive')));
    article.append(answer);
    article.append(actions);
  }
  return article;
}
function drawList(){
  const list=el('jobs');
  const ranked=[...jobs].sort((a,b)=>Number(!!b.approval)-Number(!!a.approval));
  const rows=new Map([...list.children].map(node=>[node.dataset.id,node]));
  ranked.forEach((j,i)=>{
    const signature=JSON.stringify([j,selected===j.id]);
    let row=rows.get(j.id);
    if(row?.dataset.signature!==signature){
      const next=draw(j);next.dataset.signature=signature;
      if(row)row.replaceWith(next);
      row=next;
    }
    if(list.children[i]!==row)list.insertBefore(row,list.children[i]||null);
    rows.delete(j.id);
    if(selected===j.id)updateOutput(j,row);
  });
  for(const node of rows.values())node.remove();
}
function render(data){
  if(!data.jobs||data.rev<=rev)return;
  rev=data.rev;jobs=data.jobs;
  if(projects.length!==data.projects.length||rev===0){
    const last=el('project').value;
    projects=data.projects;
    if(projects.length)el('project').replaceChildren(...projects.map((p,i)=>new Option(p.name,i)));
    if(last)el('project').value=last;
  }
  projects=data.projects;
  if(!clients.length){
    clients=data.clients;
    clients.forEach(c=>el('client').add(new Option(names[c],c)));
    suggest();
  }
  if(!jobs.some(j=>j.id===selected))selected='';
  if(!prompt.value && !parent && !busy && data.rev>0)suggest();

  el('board').hidden=!jobs.length;
  const count=state=>jobs.filter(j=>j.state===state).length;
  el('counts').textContent=count('approval')+' 待决定 · '+count('running')+' 执行中 · '+count('review')+' 待验收';
  const s=data.stats;
  el('stats').textContent=s.tasks+' 个任务 · '+s.decisions+' 次审批请求 · '+s.corrections+' 项需改进 · '+s.first+'/'+s.accepted+' 首次通过';
  drawList();
  if(uncertain&&jobs.some(j=>j.id===uncertain.id)){
    if(prompt.value===uncertain.text)prompt.value='';
    uncertain=null;warn('已确认接收，无需重发。');
  }
  sync();
}
async function act(body){
  if(busy)return false;
  busy=true;sync();
  try{
    const data=await request(body);
    if(body.action==='submit'){
      selected=body.id;
      if(prompt.value===body.text)prompt.value='';
      if(!prompt.value)follow(null,true);
    }
    render(data);warn('');
    if(body.action==='submit')el('jobs').lastElementChild?.scrollIntoView({block:'center'});
    return true;
  }catch(error){
    if(error.status===409){
      warn('请求未能处理，请核对登录、任务和项目状态。');
      return false;
    }
    if(body.action==='submit')uncertain=body;
    warn('操作未确认，请先核对任务。不会自动重发。');
    return false;
  }finally{busy=false;sync();}
}
el('composer').onsubmit=async e=>{
  e.preventDefault();
  if(el('send').disabled)return;
  const client=el('client').value||suggestion;
  const project=Number(el('project').value);
  const permission=el('permission').value;
  const text=prompt.value;
  const bound=parent?.id;
  if(permission==='ask'&&!await confirmAction('允许执行本次任务？',names[client]+' · '+projects[project].path+
    (client==='codex'?'\n可在工作区写入和执行命令，不再逐项询问。需要额外权限时停止。':
      '\n客户端可按本机权限运行工具、修改项目。客户端要求批准时会在这里询问。')))return;
  if(stale()||bound!==parent?.id||el('send').disabled||text!==prompt.value||
     project!==Number(el('project').value)||client!==(el('client').value||suggestion))return;
  await act({action:'submit',id:crypto.randomUUID(),client,kind:kind(),project,permission,text,parent:parent?.id});
};
let typing;
prompt.oninput=()=>{
  if(uncertain&&prompt.value!==uncertain.text)uncertain=null;
  clearTimeout(typing);sync();typing=setTimeout(suggest,240);
};
prompt.onkeydown=e=>{
  if(e.key==='Enter'&&(e.metaKey||e.ctrlKey)&&!e.isComposing){e.preventDefault();el('composer').requestSubmit();}
};
document.addEventListener('keydown',event=>{
  if(event.isComposing||el('prefs').open||el('confirm').open)return;
  if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='l'){
    event.preventDefault();prompt.focus();
  }
});
el('client').onchange=suggest;
el('project').onchange=el('permission').onchange=sync;
el('reset').onclick=()=>follow(null);
el('add').hidden=!invoke;
el('add').onclick=async()=>{
  if(projects.length && prompt.value.trim()){warn('请先处理当前目录中的草稿。');return;}
  try{
    const path=await invoke('choose_project_folder');
    if(!path)return;
    if(projects.length && prompt.value.trim()){warn('请先处理当前目录中的草稿。');return;}
    const result=await request({action:'add',path});
    render(result);el('project').value=result.project;warn('');sync();
  }catch{warn('无法添加目录，请检查路径和访问权限。');}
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
  el('health').classList.toggle('ready',online&&clients.length>0);
  el('health').textContent=!online?'连接中断':!clients.length?'缺少客户端':
    health?.some(h=>h.available&&(h.error||h.login==='missing'||h.plugins?.missing.length))?'检查设置':'已发现 '+clients.length+' 个客户端';
}
async function poll(){
  try{
    const data=await request({action:'status',rev});
    online=true;render(data);
  }catch{online=false;}
  updateHealth();sync();setTimeout(poll,document.hidden?6000:1100);
}
async function boot(){
  if(invoke){
    const error=await invoke('workbench_startup_error');
    if(error){warn(error);return;}
  }
  el('shortcut').textContent=/mac/i.test(navigator.platform)?'⌘ Enter 发送':'Ctrl + Enter 发送';
  await poll();
}
boot().catch(()=>warn('无法连接本机工作台，请重启应用。'));
