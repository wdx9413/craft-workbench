import {references} from './links.js';
import {
  active,attention,needsReply,statusKey,conversations,destination,recallDraft,draftConflict,
  category,related,localQuestion,homeStatus,nextActions,planDraft,matchFolderNotes,
  needsFolderIntent,writeIntent,suggestedReply,readingMeter
} from './work.js';

const el=id=>document.getElementById(id);
const invoke=window.__TAURI__?.core?.invoke;
const token=invoke?'':location.hash.slice(1)||sessionStorage.getItem('desk');
if(token){sessionStorage.setItem('desk',token);history.replaceState(null,'','/');}

const labels={
  review:'已回复',choice:'需要你决定',blocked:'遇到阻碍',unchecked:'等待核对',
  accepted:'已验收',revise:'待调整',approval:'请求授权',unknown:'中断待确认',
  failed:'未完成',cancelled:'已停止',queued:'排队中',running:'执行中',stopping:'停止中'
};
const names={codex:'Codex',claude:'Claude',agy:'Antigravity'};
const mod=/mac/i.test(navigator.platform)?'⌘':'Ctrl+';
const prompt=el('prompt');

let rev=-1,busy=false,online=false,selected='',anchor,health,lastInstall,diagnosing=false;
let jobs=[],projects=[],clients=[],defaultPilot='',settings,notes=[],routingRules=[];
let groups=[],choice='',summary=false,planning=false,planningProject=-1;
let pendingClarify=null,toastTimer=0;
let historyTab='all',archiveTab='folder',settingsTab='tools';
let editingNoteId='',editingRuleId='',autoDiscovered=false;
const drafts=new Map(),uncertain=new Map(),notifiedStates=new Map();

function showToast(msg){
  clearTimeout(toastTimer);
  const node=el('toast');
  if(!msg){node.hidden=true;node.textContent='';return;}
  node.textContent=msg;node.hidden=false;
  toastTimer=setTimeout(()=>{node.hidden=true;},2600);
}

function resizePrompt(){
  prompt.style.height='auto';
  const max=Math.round(window.innerHeight*0.30);
  prompt.style.height=Math.min(max,Math.max(76,prompt.scrollHeight))+'px';
}

// Strict DOM-only Markdown renderer (zero innerHTML, 100% XSS-safe).
function appendInline(parentNode,text){
  const re=/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g;
  let last=0,m;
  while((m=re.exec(text))){
    if(m.index>last)parentNode.append(document.createTextNode(text.slice(last,m.index)));
    const tokenText=m[0];
    if(tokenText.startsWith('`')){
      parentNode.append(element('code',tokenText.slice(1,-1),'md-inline'));
    }else{
      parentNode.append(element('strong',tokenText.slice(2,-2)));
    }
    last=m.index+tokenText.length;
  }
  if(last<text.length)parentNode.append(document.createTextNode(text.slice(last)));
}

function renderMarkdown(container,raw){
  container.replaceChildren();
  const lines=String(raw||'').split(/\r?\n/);
  let i=0;
  while(i<lines.length){
    const line=lines[i];
    if(!line.trim()){i++;continue;}
    const fence=/^\s*(`{3,}|~{3,})/.exec(line);
    if(fence){
      const marker=fence[1][0].repeat(fence[1].length);
      const codeLines=[];i++;
      while(i<lines.length&&!lines[i].trim().startsWith(marker)){codeLines.push(lines[i]);i++;}
      if(i<lines.length)i++;
      const pre=element('pre',null,'md-code');
      pre.append(element('code',codeLines.join('\n')));
      container.append(pre);
      continue;
    }
    const heading=/^(#{1,4})\s+(.+)$/.exec(line);
    if(heading){
      const h=element(heading[1].length<=2?'h3':'h4');
      appendInline(h,heading[2].trim());
      container.append(h);i++;continue;
    }
    if(/^\s*>\s?/.test(line)){
      const bq=element('blockquote');
      const parts=[];
      while(i<lines.length&&/^\s*>\s?/.test(lines[i])){parts.push(lines[i].replace(/^\s*>\s?/,''));i++;}
      appendInline(bq,parts.join('\n'));
      container.append(bq);continue;
    }
    if(/^\s*[-*•]\s+/.test(line)){
      const ul=element('ul');
      while(i<lines.length&&/^\s*[-*•]\s+/.test(lines[i])){
        const li=element('li');
        appendInline(li,lines[i].replace(/^\s*[-*•]\s+/,''));
        ul.append(li);i++;
      }
      container.append(ul);continue;
    }
    if(/^\s*\d+[.)]\s+/.test(line)){
      const ol=element('ol');
      while(i<lines.length&&/^\s*\d+[.)]\s+/.test(lines[i])){
        const li=element('li');
        appendInline(li,lines[i].replace(/^\s*\d+[.)]\s+/,''));
        ol.append(li);i++;
      }
      container.append(ol);continue;
    }
    const para=[];
    while(i<lines.length&&lines[i].trim()&&!/^\s*(`{3,}|~{3,}|#{1,4}\s|>\s?|[-*•]\s|\d+[.)]\s)/.test(lines[i])){
      para.push(lines[i]);i++;
    }
    const p=element('p');
    appendInline(p,para.join('\n'));
    container.append(p);
  }
}

let storage;
try{storage=window.localStorage;}catch{ /* Session only. */ }
const meter=readingMeter(storage);
const modal=()=>!!document.querySelector('dialog[open]');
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

const warn=message=>el('notice').textContent=message||'';
async function request(body){
  if(invoke){
    const r=await invoke('workbench_request',{method:'POST',path:'/api/desk',body:JSON.stringify(body)});
    if(r.status!==200)throw Object.assign(Error(),{status:r.status,body:r.body});
    return JSON.parse(r.body);
  }
  const r=await fetch('/desk',{
    method:'POST',
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify(body),
    signal:AbortSignal.timeout(24000)
  });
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
  el('confirmTitle').textContent=title;
  el('confirmBody').textContent=detail;
  dialog.returnValue='';
  dialog.showModal();
  return new Promise(resolve=>dialog.onclose=()=>resolve(dialog.returnValue==='yes'));
}

/* ---------- Custom Delayed Tooltip (600ms initial, 0ms toolbar glide) ---------- */
(function setupTooltips(){
  const tip=el('tooltip'),tipTitle=el('tipTitle'),tipKey=el('tipKey'),tipDesc=el('tipDesc');
  let showTimer=0,graceUntil=0,activeTarget=null;
  function position(target){
    const rect=target.getBoundingClientRect();
    tip.hidden=false;
    const tipRect=tip.getBoundingClientRect();
    let left=rect.left+rect.width/2-tipRect.width/2;
    left=Math.max(12,Math.min(window.innerWidth-tipRect.width-12,left));
    const top=rect.bottom+9;
    tip.style.left=left+'px';
    tip.style.top=top+'px';
  }
  function show(target){
    if(modal()||!target?.dataset?.tipTitle)return;
    activeTarget=target;
    tipTitle.textContent=target.dataset.tipTitle;
    tipDesc.textContent=target.dataset.tipDesc||'';
    if(target.dataset.tipKey){
      tipKey.hidden=false;tipKey.textContent=mod+target.dataset.tipKey;
    }else tipKey.hidden=true;
    position(target);
    requestAnimationFrame(()=>tip.classList.add('visible'));
  }
  function hide(immediate=false){
    clearTimeout(showTimer);
    if(activeTarget){
      graceUntil=immediate?0:Date.now()+420;
      activeTarget=null;
    }
    tip.classList.remove('visible');
    tip.hidden=true;
  }
  document.addEventListener('pointerover',e=>{
    const target=e.target.closest?.('[data-tip-title]');
    if(!target||target===activeTarget)return;
    clearTimeout(showTimer);
    const delay=Date.now()<graceUntil?0:600;
    if(delay===0)show(target);
    else showTimer=setTimeout(()=>show(target),delay);
  });
  document.addEventListener('pointerout',e=>{
    const target=e.target.closest?.('[data-tip-title]');
    if(!target)return;
    if(e.relatedTarget&&target.contains(e.relatedTarget))return;
    hide(false);
  });
  document.addEventListener('focusin',e=>{
    const target=e.target.closest?.('[data-tip-title]');
    if(target&&target.matches(':focus-visible'))show(target);
  });
  document.addEventListener('focusout',()=>hide(true));
  document.addEventListener('pointerdown',()=>hide(true));
})();

/* ---------- Core State Helpers ---------- */
const current=()=>groups.find(g=>g.id===selected);
const target=()=>destination(current(),prompt.value,choice);
const parent=()=>target()==='continue'?current()?.last:null;
const conflict=()=>draftConflict(anchor,current()?.last,choice,String(current()?.last?.project??''));
const bindDraft=()=>{
  const last=current()?.last;
  anchor=last&&{id:last.id,project:last.project,client:last.client};
};
const kind=()=>parent()?.kind||category(prompt.value);
const inboxIndex=()=>projects.findIndex(p=>p.inbox);
const local=()=>!(parent()&&needsReply(parent()))&&!planning&&!uncertain.has(selected)&&localQuestion(prompt.value);

function resetDraft(){
  prompt.value='';choice='';anchor=null;planning=false;planningProject=-1;pendingClarify=null;
  resizePrompt();
  renderClarify();
}
function remember(){
  if(prompt.value)drafts.set(selected,{text:prompt.value,choice,anchor,planning});
  else drafts.delete(selected);
}
function openWork(key,autofocus=true,preview=false){
  if(busy)return;
  remember();
  selected=key;
  summary=preview;
  pendingClarify=null;
  renderClarify();
  meter.view(reading()?(preview?'brief':'full'):null);
  const draft=recallDraft(drafts,key,0);
  choice=draft.choice||'';anchor=draft.anchor||null;planning=!!draft.planning;
  prompt.value=draft.text||'';
  warn('');
  drawThread(true);
  showAgenda();
  sync();
  if(autofocus)prompt.focus();
}
function openUpdate(group){
  const j=group.last;
  openWork(group.id,needsReply(j),!active(j)||!!j.approval);
}
function quick(){
  closeAllModals();
  openWork('');
}

function closeAllModals(){
  for(const d of document.querySelectorAll('dialog[open]'))d.close();
}

function availableActiveClients(){
  return clients.filter(c=>!settings?.tools?.[c]?.paused&&!health?.some(h=>h.client===c&&h.login==='missing'));
}

function sync(){
  const prev=parent();
  const avail=availableActiveClients();
  const reason=uncertain.has(selected)?'发送未确认，请先核对工作历史。':
    conflict()?'原对话已变化，请改为新工作继续。':
    !online?'正在连接本机工作台…':
    prev&&active(prev)?'正在处理，可以先写下追问，或另开一件工作。':
    prev&&!prev.resumable?'这次对话无法继续，可以另开一件工作。':
    !avail.length&&!local()?'请在设置中检查已启用的 AI 工具和登录状态。':'';
  el('send').disabled=busy||!prompt.value.trim()||(!local()&&!!reason);
  el('route').textContent=local()?'本地查看，不调用模型':reason;
  el('context').hidden=(!current()||summary&&!!prev)&&!conflict();
  el('context').disabled=busy;
  el('context').textContent=conflict()?'保留草稿，改为新工作':prev?'继续当前对话 · 改为新工作':'作为新工作发送 · 改为追问';
  prompt.placeholder=prev&&needsReply(prev)?'直接回复这件事…':prev?'继续问，或告诉我哪里需要调整…':'说说你的想法…';
  el('quick').hidden=!selected;
  el('manage').hidden=!current()||current().last.superseded||current().last.state==='unknown';
  el('manage').disabled=busy;
  const suggest=el('useSuggestion');
  if(suggest)suggest.hidden=busy||!!prompt.value||!!conflict()||
    prev?.outcome==='choice'&&!el('thread').querySelector('.answer h2')||
    !prev||!prev.resumable||uncertain.has(selected);
  showRelatedMatches();
  prompt.readOnly=busy;
  updatePendingPill();
}

function updatePendingPill(){
  const wait=groups.filter(g=>attention(g.last)&&g.id!==selected);
  el('pending').hidden=!wait.length||!selected;
  el('pending').textContent=wait.length+' 件等你决定';
  el('pending').onclick=()=>{
    if(wait.length>1)openHistoryModal('decision');
    else if(wait.length)openUpdate(wait[0]);
  };
}

function showRelatedMatches(){
  const matches=el('matches');
  const signature=JSON.stringify([selected,rev,prompt.value,choice,busy,uncertain.has(selected)]);
  if(matches.dataset.signature===signature)return;
  matches.dataset.signature=signature;
  matches.replaceChildren();
  if(busy||choice||uncertain.has(selected)||conflict()||local())return;
  const matchedFolders=matchFolderNotes(notes,projects,prompt.value);
  const projectIdx=matchedFolders.length===1&&matchedFolders[0].projectIndex>=0?matchedFolders[0].projectIndex:(current()?.last?.project??inboxIndex());
  if(projectIdx<0)return;
  const options=related(groups,projectIdx,prompt.value,selected);
  for(const g of options){
    if(drafts.has(g.id)||uncertain.has(g.id))continue;
    matches.append(button('继续「'+g.title+'」',()=>{
      const latest=groups.find(item=>item.id===g.id)?.last;
      if(busy||modal()||drafts.has(g.id)||latest?.id!==g.last.id||!latest.resumable)return;
      const text=prompt.value;
      resetDraft();openWork(g.id);
      prompt.value=text;choice='continue';bindDraft();sync();
    }));
  }
}

/* ---------- Conversational Clarification & Execution Confirmation ---------- */
async function ensureWorkspaceForPath(folderPath,description=''){
  const existingIdx=projects.findIndex(p=>!p.inbox&&p.path?.toLowerCase()===folderPath.toLowerCase());
  if(existingIdx>=0)return existingIdx;
  const result=await request({action:'add',path:folderPath,description});
  render(result);
  return result.project;
}

function renderClarify(){
  const area=el('clarifyArea');
  area.replaceChildren();
  if(!pendingClarify)return;
  const card=element('div',null,'clarify-card');

  if(pendingClarify.type==='folder'){
    const {text,candidates,ambiguous}=pendingClarify;
    card.append(
      element('h3',ambiguous?'找到多个相关文件夹，这次在哪个里面处理？':'这件事需要在哪个文件夹里处理？'),
      element('p',ambiguous?'点选一个文件夹后会直接继续，无需重新输入。':'选一个已有文件夹，或添加新文件夹并记入档案。')
    );
    const pills=element('div',null,'pill-row');
    for(const item of candidates){
      const pill=button('',async()=>{
        if(busy)return;
        try{
          busy=true;sync();
          const idx=await ensureWorkspaceForPath(item.path,item.description);
          busy=false;
          await proceedWithFolder(text,idx,item.name);
        }catch{busy=false;warn('无法打开该文件夹，请检查路径是否存在。');sync();}
      },'folder-pill');
      pill.append(element('strong',item.name),element('small',item.description||item.path));
      pill.title=item.path;
      pills.append(pill);
    }
    card.append(pills);
    const foot=element('div',null,'editor-foot');
    if(invoke){
      foot.append(button('添加新文件夹…',async()=>{
        if(busy)return;
        try{
          const chosenPath=await invoke('choose_project_folder');
          if(!chosenPath)return;
          busy=true;sync();
          const idx=await ensureWorkspaceForPath(chosenPath);
          busy=false;
          await proceedWithFolder(text,idx,projects[idx]?.name||chosenPath);
        }catch{busy=false;warn('无法添加文件夹，请检查访问权限。');sync();}
      },'btn-soft'));
    }else{
      foot.append(button('去档案添加目录',()=>{pendingClarify=null;renderClarify();openArchiveModal('folder',true);},'btn-soft'));
    }
    if(!ambiguous&&inboxIndex()>=0){
      foot.append(button('不绑定目录，直接回答',async()=>{
        if(busy)return;
        const q=text;pendingClarify=null;renderClarify();
        await dispatchSubmit({text:q,project:inboxIndex(),permission:'read'});
      },'btn-ghost'));
    }
    foot.append(button('取消',()=>{pendingClarify=null;renderClarify();prompt.focus();},'btn-ghost'));
    card.append(foot);
  }

  if(pendingClarify.type==='confirmWrite'){
    const {text,project,folderName,suggestedClient}=pendingClarify;
    let chosenClient=suggestedClient;
    card.append(
      element('h3',`允许在「${folderName}」直接执行？`),
      element('p','确认后将直接修改文件并执行命令，不再逐项弹窗打断。')
    );
    const meta=element('div',null,'clarify-meta');
    meta.append(element('code',projects[project]?.path||''));
    const avail=availableActiveClients();
    if(avail.length>1){
      const label=element('span','执行工具');
      const sel=element('select');
      for(const c of avail)sel.add(new Option(names[c],c));
      sel.value=chosenClient;
      sel.onchange=()=>{chosenClient=sel.value;};
      meta.append(label,sel);
    }else if(chosenClient){
      meta.append(element('span','· '+names[chosenClient]));
    }
    card.append(meta);
    const foot=element('div',null,'editor-foot');
    foot.append(
      button('取消',()=>{pendingClarify=null;renderClarify();prompt.focus();},'btn-ghost'),
      button('仅先分析',async()=>{
        if(busy)return;
        pendingClarify=null;renderClarify();
        await dispatchSubmit({text,project,permission:'read',client:chosenClient!==suggestedClient?chosenClient:undefined,manualOverride:chosenClient!==suggestedClient});
      },'btn-soft'),
      button('允许执行',async()=>{
        if(busy)return;
        pendingClarify=null;renderClarify();
        await dispatchSubmit({text,project,permission:'ask',client:chosenClient!==suggestedClient?chosenClient:undefined,manualOverride:chosenClient!==suggestedClient});
      },'btn-primary')
    );
    card.append(foot);
  }

  area.append(card);
}

async function proceedWithFolder(text,projectIdx,folderName){
  const dir=projects[projectIdx];
  if(!dir){warn('未找到目标工作区。');return;}
  if(dir.locked){warn('该文件夹存在未核对的中断任务，请先在历史中核对。');return;}
  const wantsWrite=!dir.inbox&&!planning&&writeIntent(text);
  if(wantsWrite){
    busy=true;sync();
    let suggestedClient='';
    try{
      const plan=await request({action:'suggest',kind:category(text),project:projectIdx,text});
      suggestedClient=plan.client;
    }catch{busy=false;warn('暂时没有可用的 AI 工具，请检查设置。');sync();return;}
    finally{busy=false;sync();}
    pendingClarify={type:'confirmWrite',text,project:projectIdx,folderName:folderName||dir.name,suggestedClient};
    renderClarify();
    return;
  }
  pendingClarify=null;renderClarify();
  await dispatchSubmit({text,project:projectIdx,permission:'read'});
}

async function dispatchSubmit({text,project,permission,client,bound,manualOverride=false}){
  const dir=projects[project];
  const reviewRevision=permission==='ask'&&!bound&&category(text)==='code'?(dir?.card?.revision||''):'';
  await act({
    action:'submit',
    id:crypto.randomUUID(),
    client,
    manualOverride,
    kind:bound?parent()?.kind:category(text),
    project,
    permission,
    text,
    parent:bound,
    planning,
    briefing:true,
    reviewRevision,
    refs:[]
  });
}

el('composer').onsubmit=async e=>{
  e.preventDefault();
  if(el('send').disabled)return;
  const text=prompt.value.trim();
  if(!text)return;
  if(local()){
    const view=local();resetDraft();drafts.delete(selected);sync();
    openHistoryModal(view==='decision'?'decision':'today');
    return;
  }
  const prev=parent();
  if(prev){
    const dir=projects[prev.project];
    if(!dir.inbox&&writeIntent(text)){
      pendingClarify={type:'confirmWrite',text,project:prev.project,folderName:dir.name,suggestedClient:prev.client};
      // Follow-up execution keeps original session & client.
      const ok=await confirmAction(`允许在「${dir.name}」继续执行修改？`,`目录：${dir.path}\n工具：${names[prev.client]}`);
      pendingClarify=null;renderClarify();
      if(!ok)return;
      await dispatchSubmit({text,project:prev.project,permission:'ask',client:prev.client,bound:prev.id});
      return;
    }
    await dispatchSubmit({text,project:prev.project,permission:'read',client:prev.client,bound:prev.id});
    return;
  }

  // Preserve target project for drafted daily plans.
  if(planning&&planningProject>=0&&projects[planningProject]){
    await dispatchSubmit({text,project:planningProject,permission:'read'});
    return;
  }

  // New conversation: resolve folder automatically from Craft Notes.
  const folderMatches=matchFolderNotes(notes,projects,text);
  if(folderMatches.length===1){
    try{
      busy=true;sync();
      const idx=await ensureWorkspaceForPath(folderMatches[0].path,folderMatches[0].description);
      busy=false;
      await proceedWithFolder(text,idx,folderMatches[0].name);
    }catch{busy=false;warn('无法访问匹配的文件夹，请检查档案中的路径。');sync();}
    return;
  }
  if(folderMatches.length>1){
    pendingClarify={type:'folder',text,candidates:folderMatches,ambiguous:true};
    renderClarify();
    return;
  }
  if(needsFolderIntent(text)){
    const allFolders=[
      ...notes.filter(n=>n.kind==='folder'&&n.status!=='revoked').map(n=>({name:n.name,path:n.target,description:n.description})),
      ...projects.filter(p=>!p.inbox&&!notes.some(n=>n.kind==='folder'&&n.target?.toLowerCase()===p.path?.toLowerCase()))
        .map(p=>({name:p.name,path:p.path,description:p.card?.goal||''}))
    ];
    pendingClarify={type:'folder',text,candidates:allFolders.slice(0,8),ambiguous:false};
    renderClarify();
    return;
  }
  // Pure Q&A: run transparently in background inbox without surfacing "随手问".
  const idx=inboxIndex()>=0?inboxIndex():0;
  if(!projects[idx]){
    pendingClarify={type:'folder',text,candidates:[],ambiguous:false};
    renderClarify();
    return;
  }
  await dispatchSubmit({text,project:idx,permission:'read'});
};

/* ---------- Home Agenda & Thread Rendering ---------- */
function statusLabel({kind,items}){
  if(kind==='decision')return items.length>1?items.length+' 件等你处理':labels[statusKey(items[0].last)];
  if(kind==='active')return items.length>1?items.length+' 件处理中':labels[items[0].last.state];
  return {review:items[0].last.outcome==='result'?'查看结果':'查看回复',revise:'待调整',failed:'未完成'}[items[0].last.state];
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
        warn(typeof error==='string'?error:'无法打开，请核对路径或默认应用。');
      }finally{action.disabled=false;}
    });
    const verb=url?'浏览器打开':invoke?'打开或定位':'复制路径';
    action.title=verb+' · '+target;
    action.prepend(element('span',url?'↗':invoke?'打开':'复制'));
    area.append(action);
  }
}

function showAgenda(){
  const pane=el('agenda');
  const rows=homeStatus(groups);
  pane.hidden=!!selected||!rows.length;
  if(pane.hidden)return;
  const signature=JSON.stringify(rows.map(r=>r.items.map(g=>[g.last.id,g.last.state,g.title])));
  if(pane.dataset.signature===signature)return;
  pane.dataset.signature=signature;
  pane.replaceChildren(...rows.map(row=>{
    const group=row.items[0],multiple=row.items.length>1;
    const entry=button('',()=>{
      if(multiple)openHistoryModal(row.kind==='decision'?'decision':'all');
      else openUpdate(group);
    },'statusRow '+row.kind+' '+group.last.state);
    if(row.kind==='result'&&!group.last.outcome)entry.classList.add('unverified');
    const icon=element('i',null,'signal');
    icon.setAttribute('aria-hidden','true');
    const title=multiple?row.items.map(g=>g.title).join('、'):group.title;
    entry.append(icon,element('strong',statusLabel(row)),element('span',title));
    if(row.kind!=='result')return entry;
    const line=element('div',null,'resultRow');
    const file=button('收起',()=>act({action:'file',id:group.last.id,allow:true}),'file');
    line.append(entry,file);
    return line;
  }));
  if(rows[0]?.kind==='result'&&rows[0].items[0].last.state==='review'){
    const job=rows[0].items[0].last;
    const links=element('div',null,'deliverables');
    pane.append(links);
    request({action:'output',id:job.id}).then(({text,brief})=>{
      if(links.isConnected)resultLinks(job,links,text,2,brief);
    }).catch(()=>{});
  }
}

function renderBrief(node,j,text,brief){
  node.replaceChildren();
  if(j.reason&&!brief?.checks)node.append(element('p',j.reason));
  if(!brief){
    const cut=text.length>320||j.clipped;
    node.append(element('div',text.slice(0,320)+(cut?'…':''),'excerpt'));
    if(cut)node.append(element('small',j.clipped?'回答已截断，请在原工具查看。':'仅显示开头，可展开完整对话。'));
    return;
  }
  node.append(element('h2',j.outcome==='unchecked'?'交付文件待核对':brief.headline));
  if(j.reason&&j.outcome!=='unchecked')node.append(element('p',j.reason));
  for(const [label,body] of [['建议',brief.suggestion],['影响',brief.impact],['下一步',brief.next],['核验',brief.evidence]]){
    if(!body)continue;
    const line=element('div',null,'detail');
    line.append(element('small',label),element('span',body));
    node.append(line);
  }
}

function showChecks(j,article,brief){
  if(!brief?.checks)return;
  const states={missing:'没找到',empty:'空文件',unavailable:'无法读取',unsupported:'范围外或不支持'};
  const area=element('div',null,'checks');
  area.append(element('small',j.inspection?'已重新核对':'本机文件核对'));
  for(const c of brief.checks){
    area.append(element('div',c.path+' · '+(states[c.status]||'存在，'+c.size+' 字节')));
  }
  if(!j.superseded&&j.state==='review'){
    area.append(button('重新核对文件',()=>act({action:'recheck',id:j.id})));
  }
  article.querySelector('.deliverables').before(area);
}

function updateOutput(j,node){
  if(j.restored){
    node.textContent='上次对话正文未保存在工作台。'+(needsReply(j)&&j.resumable?'可以直接追问继续。':'');
    return;
  }
  const version=String(rev);
  node.dataset.version=version;
  request({action:'output',id:j.id}).then(({text,brief})=>{
    if(!node.isConnected||node.dataset.version!==version)return;
    const value=[j.reason,text,j.clipped?'内容已截断，请在原工具中查看全文。':''].filter(Boolean).join('\n');
    if(summary&&!active(j)){renderBrief(node,j,text,brief);sync();}
    else if(value&&node.dataset.rendered!==value){
      node.dataset.rendered=value;
      if(active(j))node.textContent=value;
      else renderMarkdown(node,value);
    }
    showChecks(j,node.parentElement,brief);
    if(!active(j)&&!['choice','blocked','unchecked'].includes(j.outcome)&&text){
      resultLinks(j,node.parentElement.querySelector('.deliverables'),text,16,brief);
    }
  }).catch(()=>{if(node.dataset.version===version)node.textContent='读取失败，请重新打开。';});
}

function drawThread(reset=false){
  const group=current(),thread=el('thread');
  el('heading').textContent=group?.title||'';
  el('welcome').hidden=!!group;
  thread.hidden=!group;
  thread.classList.toggle('summary',summary&&!!group);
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
      const answer=element('div',j.state==='queued'?'排队等待中…':active(j)?'正在处理…':'',summary?'answer':'answer md-body');
      const meta=element('div',null,'meta');
      const time=new Date(j.created).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
      const projName=projects[j.project]?.inbox?'':projects[j.project]?.name;
      const metaText=[labels[statusKey(j)],names[j.client],projName,time].filter(Boolean).join(' · ');
      meta.append(element('i',null,'dot '+statusKey(j)),element('span',metaText));
      if(j.renewed)meta.append(element('small',j.state==='queued'?'等待接续':'新会话接续'));
      if(j.checkOf)meta.append(element('small','交叉复核'));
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
        panel.append(
          element('strong','需要你的同意才能继续'),
          element('pre',label),
          button('拒绝',()=>decide(false)),
          button('允许这次',()=>decide(true),'btn-primary')
        );
        next.append(panel);
      }
      if(summary&&j.approval)answer.hidden=true;
      next.append(answer,element('div',null,'deliverables'));
      const actions=element('div',null,'actions');
      if(last&&summary&&needsReply(j)&&(j.outcome==='unchecked'||j.outcome==='choice'&&!j.restored)){
        const isChoice=j.outcome==='choice';
        const draft=button(isChoice?'按建议起草回复':'起草复核请求',()=>{
          if(busy||modal()||prompt.value||conflict()||uncertain.has(selected)||parent()?.id!==j.id||!parent().resumable)return;
          prompt.value=isChoice?suggestedReply:'请只读核对上次交付，列出实际存在的项目文件，说明哪些未完成。';
          prompt.oninput();prompt.focus();prompt.select();
        });
        draft.id='useSuggestion';draft.hidden=true;actions.append(draft);
      }
      if(last&&['review','revise','failed'].includes(j.state)){
        actions.append(button(j.filed?'恢复到待看':'移到历史',async()=>{
          if(await act({action:'file',id:j.id,allow:!j.filed})&&summary)openWork('');
        }));
      }
      if(summary)actions.append(button('返回首页',quick));
      if(!summary&&last&&j.state==='review'&&!needsReply(j)){
        actions.append(
          button('符合预期',()=>send('accept')),
          button('需要调整',async()=>{if(await send('revise'))prompt.focus();})
        );
      }
      if(j.state==='unknown'){
        actions.append(button('核对中断的工作',async()=>{
          if(await confirmAction('确认这件工作已停止？','确认后会解除目录锁，不会自动重发。')){
            await act({action:'reconcile',id:j.id,allow:true});
          }
        }));
      }else if(!summary&&!active(j)){
        actions.append(button('归档本轮',async()=>{
          if(last&&prompt.value){warn('请先处理当前草稿。');return;}
          if(await confirmAction('归档这轮对话？','归档后这轮正文会从工作台清除。'))await send('archive');
        }));
      }
      next.append(actions);
      if(row)row.replaceWith(next);else thread.append(next);
      row=next;
      updateOutput(j,answer);
    }else if(active(j))updateOutput(j,row.querySelector('.answer'));
  }
  for(const node of rows.values())node.remove();
  thread.scrollTop=reset?(summary?0:thread.scrollHeight):scroll;
}

/* ---------- Wide Modal 1: History ---------- */
function openHistoryModal(tab='all'){
  historyTab=tab;
  for(const b of document.querySelectorAll('[data-history-tab]')){
    b.classList.toggle('active',b.dataset.historyTab===historyTab);
  }
  renderHistoryModal();
  if(!el('historyModal').open)el('historyModal').showModal();
}

function renderHistoryModal(){
  const decisionGroups=groups.filter(g=>g.section==='decision');
  el('countAll').textContent=String(groups.length);
  el('countDecision').textContent=String(decisionGroups.length);
  const box=el('historyContent');
  box.replaceChildren();
  const term=el('historySearch').value.trim().toLowerCase();

  if(historyTab==='today'){
    const items=nextActions(groups);
    if(!items.length){
      box.append(element('div','目前没有需要优先处理的工作。','empty-state'));
    }else{
      box.append(element('div','建议优先处理','group-label'));
      for(const {group,reason} of items){
        box.append(buildHistoryRow(group,reason,attention(group.last)?'warn':''));
      }
    }
    const targetProject=projects.findIndex(p=>!p.inbox);
    const draft=targetProject>=0?planDraft(groups,targetProject,labels):'';
    if(draft){
      const foot=element('div',null,'editor-foot');
      foot.append(button('起草今日安排',()=>{
        el('historyModal').close();
        openWork('');
        planning=true;planningProject=targetProject;choice='new';prompt.value=draft;prompt.oninput();prompt.focus();
      },'btn-soft'));
      box.append(foot);
    }
    return;
  }

  const sections=historyTab==='decision'
    ? [['decision','需要你决定']]
    : [['decision','需要你决定'],['current','当前进行'],['history','历史记录']];
  let totalRendered=0;
  for(const [sec,label] of sections){
    const list=groups.filter(g=>g.section===sec&&(!term||g.turns.some(j=>{
      const proj=projects[j.project]?.inbox?'':(projects[j.project]?.name||'');
      return (g.title+' '+j.title+' '+proj).toLowerCase().includes(term);
    })));
    if(!list.length)continue;
    totalRendered+=list.length;
    box.append(element('div',label,'group-label'));
    for(const g of list){
      const key=statusKey(g.last);
      const chipStyle=attention(g.last)?'warn':active(g.last)?'run':['review','accepted'].includes(key)?'ok':'';
      box.append(buildHistoryRow(g,labels[key],chipStyle));
    }
  }
  if(!totalRendered){
    box.append(element('div',term?'没有找到匹配的工作。':'交代的工作会自动出现在这里。','empty-state'));
  }
}

function buildHistoryRow(g,statusText,chipStyle){
  const j=g.last;
  const row=button('',()=>{
    el('historyModal').close();
    openWork(g.id,true,false);
  },'history-row');
  row.setAttribute('aria-current',String(g.id===selected));
  const dot=element('i',null,'dot '+statusKey(j));
  const main=element('div',null,'history-main');
  main.append(element('div',g.title,'history-title'));
  const proj=projects[j.project]?.inbox?'':projects[j.project]?.name;
  const time=new Date(j.created).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
  main.append(element('div',[proj,names[j.client],time,drafts.has(g.id)?'有草稿':''].filter(Boolean).join(' · '),'history-meta'));
  row.append(dot,main,element('span',statusText,'status-chip '+chipStyle));
  return row;
}

/* ---------- Wide Modal 2: Archive (Craft Notes) ---------- */
const ARCHIVE_META={
  folder:{title:'文件夹',sub:'对话中直接说文件夹名称或用途时会自动查找，新目录也会在使用中逐步记入。',targetLabel:'文件夹路径',placeholder:'/Users/你的路径'},
  device:{title:'设备',sub:'记录本机与常用开发设备的基本说明，方便跨环境理解上下文。',targetLabel:'设备标识',placeholder:'local 或 ssh-dev-01'},
  app:{title:'系统应用',sub:'记录你常用的编辑器、笔记和办公软件，说明它们分别用来干什么。',targetLabel:'应用路径或命令',placeholder:'/Applications/Obsidian.app'}
};

async function openArchiveModal(tab='folder',openEditor=false){
  archiveTab=tab;
  hideNoteEditor();
  renderArchiveModal();
  if(openEditor)showNoteEditor();
  if(!el('archiveModal').open)el('archiveModal').showModal();
  if(!autoDiscovered&&(!notes.some(n=>n.kind==='device')||!notes.some(n=>n.kind==='app'))){
    const ok=await act({action:'notes',id:crypto.randomUUID(),op:'discover'});
    if(ok){
      autoDiscovered=true;
      if(el('archiveModal').open)renderArchiveModal();
    }
  }
}

function showNoteEditor(item){
  editingNoteId=item?.id||'';
  const meta=ARCHIVE_META[archiveTab];
  el('noteTargetLabel').textContent=meta.targetLabel;
  el('noteTarget').placeholder=meta.placeholder;
  el('pickFolderBtn').hidden=!(archiveTab==='folder'&&invoke);
  el('noteName').value=item?.name||'';
  el('noteTarget').value=item?.target||'';
  el('noteDesc').value=item?.description||'';
  el('noteError').textContent='';
  el('noteEditor').hidden=false;
  el('noteName').focus();
}
function hideNoteEditor(){
  editingNoteId='';
  el('noteEditor').hidden=true;
  el('noteError').textContent='';
}

function renderArchiveModal(){
  const byKind=k=>notes.filter(n=>n.kind===k);
  el('countFolder').textContent=String(byKind('folder').length);
  el('countDevice').textContent=String(byKind('device').length);
  el('countApp').textContent=String(byKind('app').length);
  for(const b of document.querySelectorAll('[data-archive-tab]')){
    b.classList.toggle('active',b.dataset.archiveTab===archiveTab);
  }
  const meta=ARCHIVE_META[archiveTab];
  el('archiveSectionTitle').textContent=meta.title;
  el('archiveSectionSub').textContent=meta.sub;
  const list=el('archiveList');
  list.replaceChildren();
  const items=byKind(archiveTab);
  if(!items.length){
    list.append(element('div',`还没有记录任何${meta.title}，点右上角「添加」或「重新发现本机环境」。`,'empty-state'));
    return;
  }
  for(const item of items){
    const card=element('div',null,'note-card');
    const top=element('div',null,'note-top');
    top.append(element('span',item.name,'note-name'));
    if(item.status==='observed')top.append(element('span','待确认','status-chip warn'));
    const actions=element('div',null,'note-actions');
    if(item.status==='observed'){
      actions.append(button('确认',()=>act({action:'notes',id:crypto.randomUUID(),op:'confirm',note:{id:item.id}}),'btn-soft'));
    }
    actions.append(
      button('编辑',()=>showNoteEditor(item),'btn-ghost'),
      button('删除',async()=>{
        if(await confirmAction(`移除「${item.name}」？`,'只从档案移除说明，不会删除本机文件或应用。')){
          await act({action:'notes',id:crypto.randomUUID(),op:'remove',note:{id:item.id}});
          renderArchiveModal();
        }
      },'btn-danger')
    );
    top.append(actions);
    card.append(top);
    if(item.target)card.append(element('div',item.target,'note-path'));
    card.append(element('p',item.description||'暂未填写说明','note-desc'));
    list.append(card);
  }
}

/* ---------- Wide Modal 3: Settings (ONLY 2 Tabs: AI 工具 + 任务分工) ---------- */
function openSettingsModal(tab='tools'){
  settingsTab=tab;
  hideRuleEditor();
  renderSettingsTabs();
  renderRoutingPane();
  if(!el('settingsModal').open)el('settingsModal').showModal();
  diagnose();
}

function renderSettingsTabs(){
  for(const b of document.querySelectorAll('[data-settings-tab]')){
    b.classList.toggle('active',b.dataset.settingsTab===settingsTab);
  }
  const isTools=settingsTab==='tools';
  el('settingsToolsPane').hidden=!isTools;
  el('settingsRoutingPane').hidden=isTools;
  el('refreshHosts').hidden=!isTools;
  el('settingsSectionTitle').textContent=isTools?'AI 工具':'任务分工';
  el('settingsSectionSub').textContent=isTools
    ?'查看本机可用工具与剩余额度，随时调整模型或暂停某端。'
    :'默认免配置自动分配，也可以随时编辑偏好与协作方式。';
}

function formatReset(resetsAt){
  if(!resetsAt)return '';
  const ts=typeof resetsAt==='number'?(resetsAt<1e12?resetsAt*1000:resetsAt):Date.parse(resetsAt);
  if(!Number.isFinite(ts)||ts<=Date.now())return '';
  const d=new Date(ts);
  return d.toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})+' 重置';
}

function showSettingsError(msg){
  const node=el('settingsError');
  if(!node)return;
  node.textContent=msg||'';
  node.hidden=!msg;
}

async function saveToolConfig(client,patch){
  if(!settings?.tools)return false;
  showSettingsError('');
  const nextTools={...settings.tools,[client]:{...settings.tools[client],...patch}};
  const ok=await act({action:'settings',id:crypto.randomUUID(),value:{tools:nextTools}});
  if(!ok){
    showSettingsError('保存工具配置失败，请检查模型名称格式或稍后重试。');
    if(health&&el('settingsModal').open)renderHostCards(health,lastInstall);
  }
  return ok;
}

function renderHostCards(hostsData,install){
  const container=el('hostCards');
  container.replaceChildren();
  const installing=install?.state==='busy';
  for(const item of hostsData){
    const {client,available,login,plugins,error,quota,hooks}=item;
    const cfg=settings?.tools?.[client]||{paused:false,model:'',effort:''};
    const card=element('div',null,'tool-card'+(cfg.paused?' paused':''));

    const top=element('div',null,'tool-top');
    top.append(element('span',names[client],'tool-name'));
    const statusText=!available?'未安装':cfg.paused?'已暂停':login==='ready'?'已就绪':login==='missing'?'需登录':'已安装';
    const chipCls=!available||cfg.paused?'':login==='missing'?'warn':'ok';
    top.append(element('span',statusText,'status-chip '+chipCls));
    if(available&&!cfg.paused&&defaultPilot===client){
      top.append(element('span','默认领航员','lead-badge'));
    }

    const right=element('div',null,'tool-right');
    if(available){
      const toggleLabel=element('label',null,'switch');
      toggleLabel.title=cfg.paused?'恢复使用':'暂时停用（额度用尽时可一键关闭）';
      const input=document.createElement('input');
      input.type='checkbox';
      input.checked=!cfg.paused;
      input.onchange=async()=>{
        await saveToolConfig(client,{paused:!input.checked});
        renderHostCards(hostsData,install);
      };
      toggleLabel.append(input,element('i'));
      right.append(toggleLabel);
    }
    top.append(right);
    card.append(top);

    // Remaining quota percentage — ONLY rendered when actually supported!
    if(available&&quota&&typeof quota.remainingPercent==='number'){
      const qRow=element('div',null,'quota-row');
      const pct=quota.remainingPercent;
      const bar=element('div',null,'quota-bar');
      const fill=element('div',null,'quota-fill'+(pct<=15?' low':pct<=40?' mid':''));
      fill.style.width=pct+'%';
      bar.append(fill);
      qRow.append(element('span','剩余额度 '+pct+'%','quota-text'),bar);
      const resetText=formatReset(quota.resetsAt);
      if(resetText)qRow.append(element('span',resetText,'quota-reset'));
      card.append(qRow);
    }

    if(available&&client!=='agy'){
      const controls=element('div',null,'tool-controls');
      const modelField=element('label',null,'mini-field');
      modelField.append(element('span','默认模型'));
      const modelInput=document.createElement('input');
      modelInput.placeholder='跟随工具默认';
      modelInput.maxLength=80;
      modelInput.value=cfg.model||'';
      modelInput.onchange=()=>saveToolConfig(client,{model:modelInput.value.trim()});
      modelField.append(modelInput);

      const effortField=element('label',null,'mini-field');
      effortField.append(element('span','思考深度'));
      const effortSelect=document.createElement('select');
      for(const [val,lbl] of [['','默认'],['low','低'],['medium','中'],['high','高'],['xhigh','极高']]){
        effortSelect.add(new Option(lbl,val));
      }
      effortSelect.value=cfg.effort||'';
      effortSelect.onchange=()=>saveToolConfig(client,{effort:effortSelect.value});
      effortField.append(effortSelect);
      controls.append(modelField,effortField);
      card.append(controls);
    }
    if(available){
      // Collapsible Craft plugins status
      const details=element('details',null,'plugin-box');
      const summaryLine=element('summary');
      const pluginStatus=error?'插件清单检查失败':plugins?`Craft 插件 · ${plugins.enabled.length}/6 已启用`:'插件状态未知';
      summaryLine.append(element('span',pluginStatus));
      if(plugins?.missing?.length){
        summaryLine.append(element('span',`缺 ${plugins.missing.length} 个`,'status-chip warn'));
      }else if(plugins&&plugins.enabled.length===6){
        summaryLine.append(element('span','完整','status-chip ok'));
      }
      details.append(summaryLine);
      if(plugins){
        const grid=element('div',null,'plugin-list');
        for(const [name,ver] of Object.entries(plugins.versions)){
          grid.append(element('div',`${name} · ${ver}${plugins.disabled.includes(name)?'（停用）':''}`,'plugin-item'));
        }
        for(const miss of plugins.missing){
          grid.append(element('div',`${miss} · 未安装`,'plugin-item'));
        }
        details.append(grid);
        const foot=element('div',null,'plugin-foot');
        if(client==='codex'&&hooks?.untrustedCount){
          foot.append(element('small',`检测到 ${hooks.untrustedCount} 项未持久化信任的 Hook，工作台执行时自动放行。`));
        }else foot.append(element('span'));
        if(plugins.missing.length&&!installing){
          foot.append(button('补齐 '+plugins.missing.length+' 个插件',async()=>{
            if(!await confirmAction(`为 ${names[client]} 安装缺失插件？`,plugins.missing.join('、')))return;
            try{await request({action:'install',client,names:plugins.missing,confirm:true});await diagnose();}
            catch{warn('插件安装未确认，请检查网络与客户端。');}
          },'btn-soft'));
        }
        details.append(foot);
      }
      if(install?.client===client){
        details.open=true;
        details.append(element('p',installing?'正在安装插件…':install.state==='ready'?'已安装完成。':'安装未确认，请重试。','sub'));
      }
      card.append(details);
    }else{
      card.append(element('p','未在本机检测到该命令，安装并登录后点「重新检测」即可接入。','sub'));
    }
    container.append(card);
  }
}

function showRuleEditor(rule){
  editingRuleId=rule?.id||'';
  el('ruleScenario').value=rule?.scenario||'';
  el('ruleClient').value=rule?.client||'codex';
  el('ruleNote').value=rule?.note||'';
  el('ruleError').textContent='';
  el('ruleEditor').hidden=false;
  el('ruleScenario').focus();
}
function hideRuleEditor(){
  editingRuleId='';
  el('ruleEditor').hidden=true;
  el('ruleError').textContent='';
}

function renderRoutingPane(){
  if(!settings)return;
  const list=el('ruleList');
  list.replaceChildren();
  if(!routingRules.length){
    list.append(element('div','当前全部由系统自动分配。使用中会逐步沉淀偏好，你也可以点右上角「添加偏好」手动指定。','empty-state'));
  }else{
    for(const rule of routingRules){
      const row=element('div',null,'rule-row');
      const main=element('div',null,'rule-main');
      main.append(element('div',rule.scenario,'rule-title'));
      if(rule.note)main.append(element('div',rule.note,'rule-note'));
      const targetTag=element('span',names[rule.client]||'自动','rule-target');
      const toggleLabel=element('label',null,'switch');
      const chk=document.createElement('input');
      chk.type='checkbox';chk.checked=!!rule.active;
      chk.onchange=()=>act({action:'routing',id:crypto.randomUUID(),op:'toggle',rule:{id:rule.id}});
      toggleLabel.append(chk,element('i'));
      row.append(
        main,targetTag,toggleLabel,
        button('编辑',()=>showRuleEditor(rule),'btn-ghost'),
        button('删除',()=>act({action:'routing',id:crypto.randomUUID(),op:'remove',rule:{id:rule.id}}),'btn-danger')
      );
      list.append(row);
    }
  }
  el('rolloverToggle').checked=settings.rollover!==false;
  el('crossReviewToggle').checked=!!settings.crossReview?.enabled;
  el('crossReviewer').hidden=!settings.crossReview?.enabled;
  el('crossReviewer').value=settings.crossReview?.reviewer||'claude';
}

/* ---------- Network / Polling / Actions ---------- */
async function diagnose(){
  if(diagnosing)return;
  diagnosing=true;el('refreshHosts').disabled=true;
  try{
    const {hosts:hostsData,install}=await request({action:'hosts'});
    health=hostsData;lastInstall=install;
    if(el('settingsModal').open)renderHostCards(hostsData,install);
    if(install?.state==='busy')setTimeout(diagnose,2500);
    updateHealth();
  }catch{
    if(el('settingsModal').open)el('hostCards').textContent='检测失败，请点击「重新检测」。';
  }finally{diagnosing=false;el('refreshHosts').disabled=false;}
}

function updateHealth(){
  const issue=!online||!clients.length||health?.some(h=>h.available&&(h.error||h.login==='missing'||h.plugins?.missing.length));
  el('healthDot').hidden=!issue;
}

function maybeNotify(nextJobs){
  if(!invoke)return;
  const inBackground=document.hidden||!document.hasFocus();
  for(const j of nextJobs){
    if(j.restored||j.superseded)continue;
    const key=statusKey(j);
    const prevKey=notifiedStates.get(j.id);
    if(prevKey===key)continue;
    notifiedStates.set(j.id,key);
    if(!prevKey||!inBackground)continue;
    if(attention(j)){
      invoke('notify',{title:'Craft · 需要你决定',body:j.title}).catch(()=>{});
    }else if(j.state==='review'){
      invoke('notify',{title:'Craft · 工作已完成',body:j.title}).catch(()=>{});
    }
  }
}

function render(data){
  if(!data.jobs||data.rev<=rev)return;
  const initial=rev===-1;
  rev=data.rev;
  if(initial){
    for(const j of data.jobs)notifiedStates.set(j.id,statusKey(j));
  }else{
    maybeNotify(data.jobs);
  }
  jobs=data.jobs;
  groups=conversations(jobs);
  projects=data.projects||[];
  settings=data.settings;
  clients=data.clients||[];
  defaultPilot=data.defaultPilot||'';
  notes=data.notes||[];
  routingRules=data.routing?.rules||[];

  for(const [key,submission] of uncertain){
    if(!jobs.some(j=>j.id===submission.id))continue;
    uncertain.delete(key);drafts.delete(key);
    if(key===selected&&prompt.value===submission.text){
      resetDraft();warn('已确认接收，无需重发。');
    }
  }
  if(selected&&!current()&&!prompt.value&&!busy)openWork('',false);
  showAgenda();
  drawThread();
  sync();
  if(el('historyModal').open)renderHistoryModal();
  if(el('archiveModal').open)renderArchiveModal();
  if(el('settingsModal').open){
    if(health)renderHostCards(health,lastInstall);
    renderRoutingPane();
  }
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
      const createdJob=jobs.find(j=>j.id===body.id);
      if(selected)selected=createdJob?.task||body.id;
      else if(createdJob){
        const proj=projects[createdJob.project];
        const where=proj&&!proj.inbox?`在「${proj.name}」中`:'';
        showToast(`已交给 ${names[createdJob.client]||'AI'} ${where}处理`);
      }
      resetDraft();
      showAgenda();drawThread(true);prompt.focus();
    }
    return true;
  }catch(error){
    if(error.status===409){warn('未能完成操作，请检查工作状态或设置。');return false;}
    if(body.action==='submit'){
      if(jobs.some(j=>j.id===body.id)){drafts.delete(selected);resetDraft();warn('已确认接收，无需重发。');return true;}
      uncertain.set(selected,body);
    }
    warn('操作未确认，请先在历史中核对。不会自动重发。');
    return false;
  }finally{
    busy=false;
    if(backToHome||selected&&!current()&&!prompt.value)openWork('',false);
    sync();
  }
}

/* ---------- Event Wiring ---------- */
prompt.oninput=()=>{
  resizePrompt();
  if(pendingClarify&&prompt.value.trim()!==pendingClarify.text){
    pendingClarify=null;renderClarify();
  }
  if(uncertain.has(selected)&&prompt.value!==uncertain.get(selected).text)uncertain.delete(selected);
  if(!prompt.value){
    choice='';anchor=null;planning=false;planningProject=-1;
    if(selected&&!current()){openWork('');return;}
  }else if(!anchor)bindDraft();
  sync();
};
prompt.onkeydown=e=>{
  if(e.key==='Enter'&&(e.metaKey||e.ctrlKey)&&!e.isComposing){e.preventDefault();el('composer').requestSubmit();}
};

el('home').onclick=el('quick').onclick=el('historyNew').onclick=quick;
el('context').onclick=()=>{
  choice=conflict()||parent()?'new':'continue';
  if(choice==='continue')bindDraft();
  sync();prompt.focus();
};

el('historyBtn').onclick=()=>openHistoryModal('all');
el('archiveBtn').onclick=()=>openArchiveModal('folder');
el('settingsBtn').onclick=()=>openSettingsModal('tools');

for(const btn of document.querySelectorAll('[data-close]')){
  btn.onclick=()=>el(btn.dataset.close).close();
}
for(const dialog of document.querySelectorAll('dialog.wide-modal')){
  dialog.addEventListener('click',e=>{if(e.target===dialog)dialog.close();});
}

for(const btn of document.querySelectorAll('[data-history-tab]')){
  btn.onclick=()=>{historyTab=btn.dataset.historyTab;openHistoryModal(historyTab);};
}
el('historySearch').oninput=renderHistoryModal;

for(const btn of document.querySelectorAll('[data-archive-tab]')){
  btn.onclick=()=>{archiveTab=btn.dataset.archiveTab;hideNoteEditor();renderArchiveModal();};
}
el('addNoteBtn').onclick=()=>showNoteEditor();
el('cancelNoteBtn').onclick=hideNoteEditor;
el('pickFolderBtn').onclick=async()=>{
  try{
    const path=await invoke('choose_project_folder');
    if(!path)return;
    el('noteTarget').value=path;
    if(!el('noteName').value.trim())el('noteName').value=path.split(/[\\/]/).filter(Boolean).at(-1)||'';
  }catch{el('noteError').textContent='无法打开文件夹选择器。';}
};
el('saveNoteBtn').onclick=async()=>{
  const name=el('noteName').value.trim();
  const target=el('noteTarget').value.trim();
  const description=el('noteDesc').value.trim();
  if(!name){el('noteError').textContent='请填写名称。';return;}
  if(archiveTab==='folder'&&!target){el('noteError').textContent='请填写文件夹路径。';return;}
  const ok=await act({
    action:'notes',id:crypto.randomUUID(),op:'upsert',
    note:{id:editingNoteId||undefined,kind:archiveTab,name,target,description,status:'confirmed'}
  });
  if(ok){hideNoteEditor();renderArchiveModal();}
  else el('noteError').textContent='保存失败，请核对路径是否存在且不含凭据信息。';
};
el('discoverNotes').onclick=async()=>{
  await act({action:'notes',id:crypto.randomUUID(),op:'discover'});
  renderArchiveModal();
};

for(const btn of document.querySelectorAll('[data-settings-tab]')){
  btn.onclick=()=>{settingsTab=btn.dataset.settingsTab;hideRuleEditor();renderSettingsTabs();if(settingsTab==='routing')renderRoutingPane();};
}
el('refreshHosts').onclick=()=>diagnose();
el('addRuleBtn').onclick=()=>showRuleEditor();
el('cancelRuleBtn').onclick=hideRuleEditor;
el('saveRuleBtn').onclick=async()=>{
  const scenario=el('ruleScenario').value.trim();
  const client=el('ruleClient').value;
  const note=el('ruleNote').value.trim();
  if(!scenario){el('ruleError').textContent='请填写场景或关键词。';return;}
  const existingRule=editingRuleId?routingRules.find(r=>r.id===editingRuleId):null;
  const ok=await act({
    action:'routing',id:crypto.randomUUID(),op:'upsert',
    rule:{id:editingRuleId||undefined,scenario,client,note,active:existingRule?existingRule.active:true}
  });
  if(ok){hideRuleEditor();renderRoutingPane();}
  else el('ruleError').textContent='保存失败，请检查输入。';
};
el('rolloverToggle').onchange=()=>act({action:'settings',id:crypto.randomUUID(),value:{rollover:el('rolloverToggle').checked}});
async function saveCrossReview(){
  const enabled=el('crossReviewToggle').checked;
  const reviewer=el('crossReviewer').value||'claude';
  el('crossReviewer').hidden=!enabled;
  await act({action:'settings',id:crypto.randomUUID(),value:{crossReview:{enabled,reviewer}}});
}
el('crossReviewToggle').onchange=saveCrossReview;
el('crossReviewer').onchange=saveCrossReview;

el('dismissWork').onclick=()=>el('workOptions').close();
el('manage').onclick=()=>{
  const job=current()?.last;
  if(!job)return;
  const dialog=el('workOptions');
  el('nickname').value=job.nickname||'';
  const area=el('priorities');
  area.replaceChildren();
  for(const [action,on,off,enabled] of [
    ['pin','标为优先','取消优先',job.pinned],
    ['later','一小时后再看','恢复提醒',job.deferUntil>Date.now()]
  ]){
    if(!job.filed&&!needsReply(job)&&['review','failed','revise'].includes(job.state)){
      area.append(button(enabled?off:on,()=>{dialog.close();act({action,id:job.id,allow:!enabled});},'btn-soft'));
    }
  }
  dialog.returnValue='';
  dialog.onclose=()=>{if(dialog.returnValue==='save')act({action:'rename',id:job.id,nickname:el('nickname').value});};
  dialog.showModal();
};

document.addEventListener('keydown',event=>{
  if(event.isComposing)return;
  if(event.key==='Escape'&&pendingClarify&&!modal()){
    pendingClarify=null;renderClarify();prompt.focus();return;
  }
  if(modal())return;
  if(!event.metaKey&&!event.ctrlKey)return;
  const key=event.key.toLowerCase();
  const map={
    l:()=>prompt.focus(),
    j:quick,
    b:()=>openHistoryModal('all'),
    k:()=>openArchiveModal('folder'),
    ',':()=>openSettingsModal('tools')
  };
  if(map[key]){event.preventDefault();map[key]();}
});

async function poll(){
  try{
    const data=await request({action:'status',rev});
    online=true;render(data);
  }catch{online=false;}
  updateHealth();sync();
  setTimeout(poll,document.hidden?6000:1100);
}

el('quitCancel').onclick=()=>el('quitModal').close();
el('quitHide').onclick=()=>{
  el('quitModal').close();
  if(invoke)invoke('hide_main_window').catch(()=>{});
};
el('quitForce').onclick=()=>{
  el('quitModal').close();
  if(invoke)invoke('confirm_app_exit').catch(()=>{});
};

async function boot(){
  if(invoke){
    const error=await invoke('workbench_startup_error');
    if(error){warn(error);return;}
    window.__TAURI__.event?.listen('craft-entry-open',quick).catch(()=>{});
    window.__TAURI__.event?.listen('craft-quit-requested',event=>{
      const count=Number(event?.payload)||1;
      el('quitTitle').textContent=`还有 ${count} 件工作正在后台执行`;
      if(!el('quitModal').open)el('quitModal').showModal();
    }).catch(()=>{});
  }
  el('shortcut').textContent=mod+'Enter 发送';
  resizePrompt();
  await poll();
  // Silently probe host availability once at boot so defaultPilot & health dot are accurate immediately.
  diagnose();
}
boot().catch(()=>warn('无法连接本机工作台，请重启应用。'));
