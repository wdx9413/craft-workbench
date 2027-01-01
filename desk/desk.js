import {references} from './links.js';
import {initLocale,getLocale,setLocale,t,applyI18n} from './i18n.js';
import {
  capabilityPlugins,inventoryState,active,attention,needsReply,statusKey,conversations,destination,recallDraft,draftConflict,
  category,operation,consequential,missingDiskAccess,related,localQuestion,homeStatus,matchFolderNotes,
  parseRoutine,steerIntent,stopOnly,needsFolderIntent,writeIntent,isContinuationCue,suggestedReply,readingMeter,craftSession,craftUnsupported
} from './work.js';

const el=id=>document.getElementById(id);
const invoke=window.__TAURI__?.core?.invoke;
const token=invoke?'':location.hash.slice(1)||sessionStorage.getItem('desk');
if(token){sessionStorage.setItem('desk',token);history.replaceState(null,'','/');}

const labelFor=key=>t('status.'+key);
const effortLabel=lvl=>{
  const k='tool.effort.'+lvl;
  const v=t(k);
  return v===k?lvl:v;
};
const localeTag=()=>t('html.lang');
const permName=item=>{
  const k='perm.'+item.id+'.name';
  const v=t(k);
  return v===k?item.name:v;
};
const permDesc=item=>{
  const k='perm.'+item.id+'.desc';
  const v=t(k);
  return v===k?item.description:v;
};
const names={codex:'Codex',agy:'Antigravity',claude:'Claude',craft:'Craft'};
const reasonFor=job=>job.craftError?t('craft.'+job.craftError):job.reason;
const directCraft=()=>!el('craftOptions').hidden;
let craftHealth,probeVersion=0;
const SCENE_PRESETS=['写方案','代码开发','修 Bug','代码评审','调研分析','写文档'];
const ACTION_PRESETS=['起草方案','编写代码','评审并修改','排查定位','润色整理'];
const DEFAULT_ORDER=['codex','agy','claude'];
const mod=/mac/i.test(navigator.platform)?'⌘':'Ctrl+';
const prompt=el('prompt');

let rev=-1,busy=false,online=false,selected='',anchor,health,lastInstall,diagnosing=false;
let jobs=[],projects=[],clients=[],defaultPilot='',settings,notes=[],routingRules=[],configPath='',homeDir='';
let cachedQuotas={},historySummaries={},quotaRefreshing=new Set(),lastQuotaAutoRefresh=0;
const manualRefreshing=new Set();
const isQuotaSpinning=client=>quotaRefreshing.has(client)||manualRefreshing.has(client);
let groups=[],choice='';
let pendingClarify=null,handoffTarget=null,replyTargetId='',toastTimer=0;
let attachedImages=[],draftSteps=[],openModelPicker='',openStepPicker=-1;
let archiveTab='folder',settingsTab='tools';
let editingNoteId='',editingRuleId='',lastTraySig='',lastViewedWorkId='';
let systemPerms=null,permBannerDismissed=false;
const drafts=new Map(),uncertain=new Map(),notifiedStates=new Map();
const modelCatalogs=new Map(),loadingModels=new Set();

let storage;
try{storage=window.localStorage;}catch{ /* Session only. */ }
initLocale(storage,typeof navigator!=='undefined'?navigator.language:'zh');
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

const warn=message=>{
  el('notice').textContent=message||'';
  if(message)trackUi('notice',{message});
};
function trackUi(event,fields={}){
  request({action:'trace',event,fields}).catch(()=>{});
}
window.addEventListener('error',e=>trackUi('error',{message:e.message||'js_error',file:e.filename||'',line:e.lineno||0}));
window.addEventListener('unhandledrejection',e=>trackUi('unhandled_rejection',{reason:String(e.reason||'')}));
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

async function request(body){
  if(invoke){
    const r=await invoke('workbench_request',{method:'POST',path:'/api/desk',body:JSON.stringify(body)});
    if(r.status!==200)throw Object.assign(Error(),{status:r.status,body:r.body});
    return JSON.parse(r.body);
  }
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),30000);
  try{
    const r=await fetch('/desk',{
      method:'POST',
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:JSON.stringify(body),signal:controller.signal
    });
    if(!r.ok)throw Object.assign(Error(),{status:r.status,body:await r.text()});
    return await r.json();
  }finally{clearTimeout(timer);}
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
function svgIcon(symbolId){
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  const use=document.createElementNS('http://www.w3.org/2000/svg','use');
  use.setAttribute('href','#'+symbolId);
  svg.append(use);
  return svg;
}
function confirmAction(title,detail){
  const dialog=el('confirm');
  el('confirmTitle').textContent=title;
  el('confirmBody').textContent=detail;
  dialog.returnValue='';
  dialog.showModal();
  return new Promise(resolve=>dialog.onclose=()=>resolve(dialog.returnValue==='yes'));
}

/* ---------- Strict DOM-Only Markdown Renderer (Zero innerHTML) ---------- */
function appendInline(parentNode,text){
  const re=/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g;
  let last=0,m;
  while((m=re.exec(text))){
    if(m.index>last)parentNode.append(document.createTextNode(text.slice(last,m.index)));
    const tokenText=m[0];
    if(tokenText.startsWith('`'))parentNode.append(element('code',tokenText.slice(1,-1),'md-inline'));
    else parentNode.append(element('strong',tokenText.slice(2,-2)));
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
      container.append(pre);continue;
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
    if(/^\s*\|.+\|\s*$/.test(line)&&i+1<lines.length&&/^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i+1])){
      const splitCells=row=>row.trim().replace(/^\|/,'').replace(/\|$/,'').split('|').map(c=>c.trim());
      const headers=splitCells(line);
      i+=2;
      const wrap=element('div',null,'md-table-wrap');
      const table=element('table',null,'md-table');
      const thead=document.createElement('thead');
      const htr=document.createElement('tr');
      for(const h of headers){const th=document.createElement('th');appendInline(th,h);htr.append(th);}
      thead.append(htr);table.append(thead);
      const tbody=document.createElement('tbody');
      while(i<lines.length&&/^\s*\|.+\|\s*$/.test(lines[i])){
        const tr=document.createElement('tr');
        for(const cell of splitCells(lines[i])){const td=document.createElement('td');appendInline(td,cell);tr.append(td);}
        tbody.append(tr);i++;
      }
      table.append(tbody);wrap.append(table);container.append(wrap);continue;
    }
    const para=[];
    while(i<lines.length&&lines[i].trim()&&!/^\s*(`{3,}|~{3,}|#{1,4}\s|>\s?|[-*•]\s|\d+[.)]\s|\|.+\|\s*$)/.test(lines[i])){
      para.push(lines[i]);i++;
    }
    const p=element('p');
    appendInline(p,para.join('\n'));
    container.append(p);
  }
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
    tip.style.left=left+'px';
    tip.style.top=(rect.bottom+9)+'px';
  }
  function show(target){
    if(modal()||!target?.dataset?.tipTitle)return;
    activeTarget=target;
    tipTitle.textContent=target.dataset.tipTitle;
    tipDesc.textContent=target.dataset.tipDesc||'';
    if(target.dataset.tipKey){tipKey.hidden=false;tipKey.textContent=mod+target.dataset.tipKey;}
    else tipKey.hidden=true;
    position(target);
    requestAnimationFrame(()=>tip.classList.add('visible'));
  }
  function hide(immediate=false){
    clearTimeout(showTimer);
    if(activeTarget){graceUntil=immediate?0:Date.now()+420;activeTarget=null;}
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
const inboxIndex=()=>projects.findIndex(p=>p.inbox);
const local=()=>!(parent()&&needsReply(parent()))&&!uncertain.has(selected)&&localQuestion(prompt.value);
const toolOrder=()=>settings?.order?.length?settings.order:DEFAULT_ORDER;

function turnMode(dir,text){
  if(!dir||dir.inbox||dir.path===homeDir)return 'read';
  return operation(text);
}
function resetDraft(){
  prompt.value='';choice='';anchor=null;pendingClarify=null;handoffTarget=null;replyTargetId='';attachedImages=[];
  resizePrompt();
  renderAttachments();
  renderHandoffBar();
  renderClarify();
}
function remember(){
  if(prompt.value)drafts.set(selected,{text:prompt.value,choice,anchor});
  else drafts.delete(selected);
}
function openWork(key,autofocus=true){
  if(busy)return;
  if(!key){
    selected='';
    handoffTarget=null;
    if(el('historyModal')?.open)el('historyModal').close();
    el('thread').hidden=true;
    el('heading').textContent='';
    el('manage').hidden=true;
    showHomeState();
    sync();
    if(autofocus)prompt.focus();
    return;
  }
  selected=key;
  lastViewedWorkId=key;
  handoffTarget=null;
  pendingClarify=null;
  renderClarify();
  meter.view('full');
  warn('');
  if(!el('historyModal').open)el('historyModal').showModal();
  renderHistoryModal();
  drawThread(true);
  syncHistoryComposer();
  sync();
  if(autofocus&&el('historyPrompt'))el('historyPrompt').focus();
}
function openUpdate(group){
  openHistoryModal(group.id);
}
function closeAllModals(){
  for(const d of document.querySelectorAll('dialog[open]'))d.close();
}
function quick(){
  closeAllModals();
  openWork('');
}
function availableActiveClients(){
  return toolOrder().filter(c=>clients.includes(c)&&!settings?.tools?.[c]?.paused&&!health?.some(h=>h.client===c&&h.login==='missing'));
}

function greetingHeadline(){
  const hour=new Date().getHours();
  if(hour<6)return t('greet.night');
  if(hour<12)return t('greet.morning');
  if(hour<18)return t('greet.afternoon');
  return t('greet.evening');
}

function showHomeState(){
  const rows=homeStatus(groups);
  const showGreeting=!rows.length&&!pendingClarify;
  const typing=!!prompt.value.trim();

  el('welcome').hidden=false;
  el('greeting').hidden=!showGreeting;
  el('thread').hidden=true;
  el('heading').textContent='';
  if(showGreeting)el('greetTitle').textContent=greetingHeadline();

  // Dynamic contextual starters stay anchored while drafting (zero layout jump on typing).
  const startersBox=el('starters');
  const folderNames=notes.filter(n=>n.kind==='folder').slice(0,2).map(n=>n.name);
  const starterSig=JSON.stringify([getLocale(),showGreeting,folderNames]);
  if(startersBox.dataset.signature!==starterSig){
    startersBox.dataset.signature=starterSig;
    startersBox.replaceChildren();
    if(showGreeting){
      const suggestions=[];
      if(folderNames[0])suggestions.push(t('starter.progress',{name:folderNames[0]}));
      if(folderNames[1])suggestions.push(t('starter.structure',{name:folderNames[1]}));
      suggestions.push(t('starter.today'));
      for(const text of suggestions.slice(0,3)){
        startersBox.append(button(text,()=>{
          prompt.value=text;
          prompt.oninput();
          prompt.focus();
        },'starter-chip'));
      }
    }
  }
  startersBox.classList.toggle('dimmed',showGreeting&&typing);

  // Agenda rows (decisions / active / fresh result).
  const pane=el('agenda');
  pane.hidden=!rows.length;
  if(pane.hidden)return;
  const signature=JSON.stringify([getLocale(),rows.map(r=>r.items.map(g=>[g.last.id,g.last.state,g.last.outcome,g.title,g.last.extraDirs?.length||0]))]);
  if(pane.dataset.signature===signature)return;
  pane.dataset.signature=signature;
  pane.replaceChildren(...rows.map(row=>{
    const group=row.items[0],multiple=row.items.length>1;
    if(row.kind==='result'){
      return buildHomeResultCard(group);
    }
    if(row.kind==='decision'&&!multiple&&(group.last.state==='failed'||needsReply(group.last))){
      return buildHomeResultCard(group,{isDecision:true});
    }
    const entry=button('',()=>{
      if(multiple)openHistoryModal();
      else openUpdate(group);
    },'statusRow '+row.kind+' '+group.last.state);
    const icon=element('i',null,'signal');
    icon.setAttribute('aria-hidden','true');
    const title=multiple?row.items.map(g=>g.title).join('、'):group.title;
    entry.append(icon,element('strong',statusLabel(row)),element('span',title));
    return entry;
  }));
}

function isInboxOrWriteBlocked(job,brief,text=''){
  if(projects[job.project]?.inbox)return true;
  const hay=[brief?.headline||'',brief?.next||'',text.slice(-500)].join('\n');
  return /收件箱|只读|写入权限|文件写入|无写权限|可执行任务|绑定.*目录/.test(hay);
}

function isOsPermissionBlocked(brief,text=''){
  const hay=[brief?.headline||'',brief?.next||'',text.slice(-500)].join('\n');
  return /完全磁盘|辅助功能|屏幕录制|系统设置|TCC|Operation not permitted|EPERM|EACCES|permission denied/i.test(hay);
}

async function openBindFoldersForBlocked(group,brief){
  if(busy)return;
  const job=group.last;
  const seedPrompt=brief?.next&&/「([^」]{4,120})」/.exec(brief.next)?.[1]
    ? /「([^」]{4,120})」/.exec(brief.next)[1]
    : (group.title||'继续实施刚才的优化任务');
  if(el('historyModal')?.open)el('historyModal').close();
  selected='';
  prompt.value=seedPrompt;
  resizePrompt();
  let matched=[],discovered=[],unresolved=[];
  try{
    const res=await request({action:'resolveFolders',text:`${group.title} ${brief?.next||''}`});
    matched=res.matched||[];
    discovered=res.discovered||[];
    unresolved=res.unresolved||[];
  }catch{ /* fall back to archived folders below */ }
  const archivedFolders=notes
    .filter(n=>n.kind==='folder'&&n.role!=='root'&&!n.missing)
    .map(n=>({name:n.name,path:n.target,description:n.description||'',repoName:n.repoName||'',source:'archive'}));
  if(!matched.length&&!discovered.length){
    matched=archivedFolders.slice(0,12);
  }else{
    for(const af of archivedFolders){
      const k=af.path.toLowerCase();
      if(!matched.some(m=>m.path.toLowerCase()===k)&&!discovered.some(d=>d.path.toLowerCase()===k)){
        matched.push(af);
      }
    }
  }
  const selectedPaths=new Set([...matched,...discovered].map(item=>item.path.toLowerCase()));
  pendingClarify={type:'folder',text:seedPrompt,matched,discovered,unresolved,fallback:[],selectedPaths};
  renderClarify();
  sync();
}

function focusHomeReply(group){
  if(!group)return;
  if(directCraft()||group.last.client==='craft')return openUpdate(group);
  replyTargetId=group.id;
  lastViewedWorkId=group.id;
  renderHandoffBar();
  sync();
  prompt.focus();
}

function buildOutcomeActionButtons(group,job,text,brief,{inModal=false}={}){
  const bar=element('div',null,'unblock-actions');
  if(job.state==='failed'||job.client==='craft'){
    if(!inModal&&job.resumable)bar.append(button(t('home.continueChat'),()=>openUpdate(group),'btn-soft'));
    return bar;
  }
  if(job.outcome==='blocked'){
    if(isInboxOrWriteBlocked(job,brief,text)){
      bar.append(button(t('unblock.bindExec'),()=>openBindFoldersForBlocked(group,brief),'btn-primary'));
    }
    if(missingDiskAccess(systemPerms)&&isOsPermissionBlocked(brief,text)){
      bar.append(button(t('unblock.openSysPerm'),()=>openSystemPermission('full_disk_access',true),'btn-primary'));
    }
    if(!inModal&&job.resumable){
      bar.append(button(t('unblock.replyInline'),()=>focusHomeReply(group),'btn-soft'));
    }else if(inModal&&job.resumable){
      bar.append(button(t('unblock.replyInline'),()=>el('historyPrompt')?.focus(),'btn-soft'));
    }
  }else if(job.outcome==='choice'){
    if(job.resumable){
      bar.append(button(t('unblock.followSuggestion'),async()=>{
        if(busy)return;
        const nextPerm=job.permission==='ask'?'ask':'read';
        lastViewedWorkId=group.id;
        replyTargetId='';
        renderHandoffBar();
        await dispatchSubmit({
          text:t('mode.suggestion'),preserveDraft:true,
          project:job.project,permission:nextPerm,client:job.client,
          bound:job.id,extraDirs:job.extraDirs||[]
        });
      },'btn-primary'));
    }
    bar.append(button(t('unblock.enterDecision'),()=>{
      if(!inModal)focusHomeReply(group);
      else el('historyPrompt')?.focus();
    },'btn-soft'));
  }
  return bar;
}

function buildPreviewExcerpt(raw,maxChars=340,maxLines=6){
  const text=String(raw||'').trim();
  if(!text)return {excerpt:'',truncated:false};
  const lines=text.split(/\r?\n/).filter(l=>!/^【(?:请你决定|建议|影响|受阻|下一步|结果|核验|文件)】/.test(l.trim()));
  const kept=[];
  let charCount=0;
  let truncated=false;
  for(const line of lines){
    if(kept.length>=maxLines){truncated=true;break;}
    if(charCount+line.length>maxChars&&kept.length>0){
      const remain=Math.max(40,maxChars-charCount);
      kept.push(line.slice(0,remain).trimEnd()+'…');
      truncated=true;
      break;
    }
    kept.push(line);
    charCount+=line.length+1;
  }
  let excerpt=kept.join('\n').trim();
  if(!truncated&&excerpt.length>maxChars){
    excerpt=excerpt.slice(0,maxChars).trimEnd()+'…';
    truncated=true;
  }
  return {excerpt,truncated:truncated||lines.length>kept.length};
}

function buildHomeResultCard(group,{isDecision=false}={}){
  const job=group.last;
  const key=statusKey(job);
  const card=element('section',null,'home-result-card '+job.state+(isDecision?' decision-card':''));
  const head=element('div',null,'home-result-head');
  const meta=element('div',null,'home-result-meta');
  const projName=projects[job.project]?.inbox?t('home.inboxReadonly'):projects[job.project]?.name;
  const folderSummary=projName&&!projects[job.project]?.inbox&&(job.extraDirs?.length)?t('home.moreDirs',{name:projName,n:job.extraDirs.length}):projName;
  const badgeText=isDecision?(labelFor(key)||t('status.needHandle')):({review:t('status.review'),revise:t('status.revise'),failed:t('status.failed')}[job.state]||labelFor(key)||t('status.review'));
  meta.append(
    element('i',null,'dot '+key),
    element('strong',badgeText,'home-result-badge'),
    element('span',[names[job.client],folderSummary].filter(Boolean).join(' · '),'home-result-sub')
  );
  const actions=element('div',null,'home-result-actions');
  actions.append(
    button(t('home.viewFull'),()=>openUpdate(group),'btn-soft home-result-open'),
    button(t('home.dismiss'),()=>act({action:'file',id:job.id,allow:true}),'btn-ghost home-result-dismiss')
  );
  head.append(meta,actions);
  card.append(head);

  if(group.title){
    card.append(element('div',group.title,'home-result-question'));
  }

  const body=element('div',t('home.loadingSummary'),'home-result-body md-body');
  const foot=element('div',null,'home-result-foot');
  const links=element('div',null,'deliverables');
  card.append(body,links,foot);

  request({action:'output',id:job.id}).then(({text,brief})=>{
    if(!body.isConnected)return;
    body.replaceChildren();
    let hasMore=false;
    if(brief?.headline){
      body.append(element('div',brief.headline,'home-result-headline'));
      const detailPairs=[[t('brief.suggestion'),brief.suggestion],[t('brief.impact'),brief.impact],[t('brief.next'),brief.next],[t('brief.evidence'),brief.evidence]];
      for(const [label,val] of detailPairs){
        if(!val)continue;
        const line=element('div',null,'home-result-detail');
        line.append(element('small',label),element('span',val));
        body.append(line);
      }
      if(text&&text.length>brief.headline.length+80)hasMore=true;
    }else if(text){
      const {excerpt,truncated}=buildPreviewExcerpt(text);
      renderMarkdown(body,excerpt);
      hasMore=truncated||job.clipped;
    }else if(reasonFor(job)){
      body.append(element('p',reasonFor(job)));
    }else{
      body.append(element('p',t('home.finishedFallback')));
    }
    if(job.hasFiles&&brief?.checks?.some(c=>c.status==='present'))body.append(element('small',t('files.scope'),'sub'));
    if(job.state==='review'&&!needsReply(job)&&text){
      resultLinks(job,links,text,3,brief);
    }
    foot.replaceChildren();
    if(isDecision){
      const actionBar=buildOutcomeActionButtons(group,job,text||'',brief,{inModal:false});
      if(actionBar.children.length)foot.append(actionBar);
    }else{
      if(hasMore){
        foot.append(button(t('home.expandFull'),()=>openUpdate(group),'home-result-more'));
      }
      if(job.resumable){
        foot.append(button(t('home.continueChat'),()=>focusHomeReply(group),'btn-ghost home-result-reply'));
      }
    }
  }).catch(()=>{
    if(body.isConnected)body.textContent=reasonFor(job)||t('home.loadError');
  });

  return card;
}

function liveRouteHint(){
  const text=prompt.value.trim();
  if(!text)return '';
  const avail=availableActiveClients();
  const lead=names[defaultPilot]||names[avail[0]]||'';
  const parts=[];
  const folderMatches=matchFolderNotes(notes,projects,text);
  const attachedFolders=attachedImages.filter(a=>a.kind==='folder'&&a.path);
  if(folderMatches.length===1)parts.push(t('route.folderOne',{name:folderMatches[0].name}));
  else if(folderMatches.length>1)parts.push(t('route.folderMany',{name:folderMatches[0].name,n:folderMatches.length}));
  else if(attachedFolders.length===1)parts.push(t('route.folderOne',{name:attachedFolders[0].name}));
  else if(attachedFolders.length>1)parts.push(t('route.attachedFolders',{n:attachedFolders.length}));
  const lower=text.toLowerCase();
  const kind=category(text);
  const matchedRule=routingRules.find(r=>r.active&&avail.includes(r.client)&&!r.kind&&lower.includes(r.scenario.toLowerCase()))
    ||routingRules.find(r=>r.active&&avail.includes(r.client)&&r.kind===kind);
  if(matchedRule){
    const steps=settings?.labs?.multiStep!==false&&matchedRule.steps?.length>1?matchedRule.steps:[{client:matchedRule.client}];
    parts.push(t('route.pipeline',{flow:steps.map(s=>names[s.client]||s.client).join(' → ')}));
  }else if(folderMatches.length&&lead){
    parts.push(t('route.lead',{name:lead}));
  }
  return parts.join(' · ');
}

function renderFollowupBanner(){
  const banners=[el('followupBanner'),el('historyFollowupBanner')].filter(Boolean);
  const cur=current()?.last;
  for(const banner of banners){
    banner.replaceChildren();
    banner.hidden=!cur?.pendingFollowups?.length;
    if(banner.hidden)continue;
    for(const fu of cur.pendingFollowups){
      const row=element('div');
      row.append(element('span',fu.text),button(t('clarify.cancel'),()=>act({
        action:'cancelFollowup',id:crypto.randomUUID(),parent:cur.id,key:fu.id
      })));
      banner.append(row);
    }
    if(!active(cur))banner.append(button(t('follow.resume'),()=>act({
      action:'resumeFollowup',id:crypto.randomUUID(),parent:cur.id
    })));
  }
}

function followupNotice(text){
  const intent=steerIntent(text);
  return t(intent==='interrupt'?'follow.stop':intent==='withdraw'?'follow.withdraw':'follow.saved');
}

const historyDrafts=new Map();
function syncHistoryComposer(){
  const form=el('historyComposer');
  const input=el('historyPrompt');
  const sendBtn=el('historySend');
  if(!form||!input||!sendBtn)return;
  const group=current();
  const prev=group?.last;
  const taskId=group?.id||'';
  if(input.dataset.taskId!==taskId){
    if(input.dataset.taskId&&input.value)historyDrafts.set(input.dataset.taskId,input.value);
    input.value=historyDrafts.get(taskId)||'';
    historyDrafts.delete(taskId);
    input.dataset.taskId=taskId;
  }
  if(handoffTarget&&handoffTarget.fromId!==prev?.id)handoffTarget=null;
  if(!group||!prev){
    form.hidden=true;
    return;
  }
  const direct=prev.client==='craft';
  const canContinue=prev.resumable||!direct&&(active(prev)||!!handoffTarget||!!prev.pendingFollowup);
  renderFollowupBanner();
  form.hidden=!canContinue;
  if(!canContinue)return;
  input.placeholder=direct?t('craft.continue'):handoffTarget
    ?t('handoff.placeholder',{name:names[handoffTarget.client]})
    :(active(prev)?t('history.composerRunning'):needsReply(prev)?t('history.composerReply'):t('history.composerPlaceholder'));
  const issue=el('craftHistoryError');
  const unsupported=direct&&craftUnsupported(input.value.trim(),true);
  const rejected=direct&&issue.dataset.turn===prev.id;
  issue.hidden=!unsupported&&!rejected;
  issue.textContent=issue.hidden?'':t(unsupported?'craft.unsupported':'craft.rejected');
  input.readOnly=busy;
  sendBtn.disabled=busy||!online||!input.value.trim()||!issue.hidden||uncertain.has(taskId);
  const hb=el('historyHandoffBar');
  if(hb){
    hb.replaceChildren();
    if(!handoffTarget){hb.hidden=true;}
    else{
      hb.hidden=false;
      hb.append(
        element('span',t(handoffTarget.inspect?'handoff.inspectBanner':'handoff.historyBanner',{name:names[handoffTarget.client]})),
        button(t('clarify.cancel'),()=>{handoffTarget=null;syncHistoryComposer();})
      );
    }
  }
}

function craftProjects(project){
  const select=el('craftProject');
  select.replaceChildren(...projects.map((dir,index)=>{
    const option=new Option(dir.inbox?t('home.inboxReadonly'):dir.name+' · '+dir.path,String(index));
    option.title=dir.path;
    option.disabled=!!dir.locked;
    return option;
  }));
  select.value=String(project??projects.findIndex(p=>!p.locked));
  el('craftFolder').hidden=!invoke;
}
async function checkCraft(){
  const version=++probeVersion;
  const project=el('craftProject').selectedIndex;
  craftHealth=null;sync();
  let result;
  try{result=await request({action:'craftProbe',project});}
  catch{result={ready:false,reason:'invalid'};}
  if(version!==probeVersion||!directCraft())return;
  craftHealth=result;sync();
}
function syncCraft(){
  const field=el('craftSession');
  field.disabled=el('craftProject').disabled=el('craftFolder').disabled=busy;
  el('craftRefresh').disabled=busy||!craftHealth;
  const session=field.value.trim();
  const text=prompt.value.trim();
  const issue=session&&!craftSession(session)?'badSession':
    attachedImages.length||craftUnsupported(text)?'unsupported':
    projects[el('craftProject').selectedIndex]?.locked?'directory':craftHealth?.reason;
  const status=el('craftStatus');
  status.classList.toggle('warn',!!issue);
  status.textContent=issue?t('craft.'+issue):!craftHealth?t('settings.detecting'):
    [t('tool.ready'),craftHealth.model].filter(Boolean).join(' · ');
  return !!(online&&craftHealth?.ready&&!issue);
}
function sync(){
  const avail=availableActiveClients();
  const direct=directCraft();
  const toggle=el('craftToggle');
  toggle.disabled=busy||!online||!!replyTargetId||!!handoffTarget||!!pendingClarify;
  toggle.setAttribute('aria-expanded',String(direct));
  toggle.textContent=t(direct?'craft.selected':'craft.label');
  const reason=!online?t('route.connecting'):
    !avail.length&&!local()?t('route.noClient'):'';
  const enabled=direct?syncCraft():local()||!reason;
  el('send').disabled=busy||!prompt.value.trim()||!enabled||uncertain.has(selected);
  el('send').setAttribute('aria-label',t(direct?'craft.send':'composer.send'));
  const routeEl=el('route');
  const routeMsg=direct?'':local()?t('route.localView'):(reason||liveRouteHint());
  routeEl.textContent=routeMsg;
  routeEl.classList.toggle('warn',!!reason);
  el('quick').hidden=true;
  el('manage').hidden=true;
  const hm=el('historyManageBtn');
  if(hm){
    hm.hidden=!current()||current().last.superseded||current().last.state==='unknown';
    hm.disabled=busy;
  }
  showHomeState();
  showRelatedMatches();
  syncHistoryComposer();
  prompt.readOnly=busy;
  updatePendingPill();
}

function renderAttachments(){
  const box=el('attachments');
  if(!box)return;
  box.replaceChildren();
  for(const item of attachedImages){
    const chip=element('div',null,'attach-chip'+(item.kind?' '+item.kind:''));
    if(item.path){
      chip.dataset.tipTitle=item.kind==='folder'?'附带文件夹':item.kind==='image'?'附带图片':'附带文件';
      chip.dataset.tipDesc=item.path;
    }
    if(item.previewUrl){
      const img=document.createElement('img');
      img.src=item.previewUrl;img.alt='';
      chip.append(img);
    }else{
      const ico=element('span',null,'attach-icon');
      ico.append(svgIcon(item.kind==='folder'?'icon-folder':item.kind==='image'?'icon-image':'icon-file'));
      chip.append(ico);
    }
    const meta=element('div',null,'attach-meta');
    meta.append(element('span',item.name,'attach-name'));
    if(item.path&&item.fromPath){
      meta.append(element('span',item.path,'attach-path'));
    }
    chip.append(meta);
    chip.append(button('×',()=>{
      attachedImages=attachedImages.filter(a=>a.id!==item.id);
      renderAttachments();
      sync();
    }));
    box.append(chip);
  }
}

function readFilePreview(file){
  if(!file||!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>6*1024*1024)return Promise.resolve('');
  return new Promise(resolve=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(typeof reader.result==='string'?reader.result:'');
    reader.onerror=()=>resolve('');
    reader.readAsDataURL(file);
  });
}

async function attachImageFile(file){
  if(directCraft()){warn(t('craft.unsupported'));return;}
  if(!file||!['image/png','image/jpeg','image/webp'].includes(file.type))return;
  if(attachedImages.length>=8){warn('单次最多附带 8 个附件。');return;}
  if(file.size>6*1024*1024){warn('图片大小需在 6MB 以内。');return;}
  const dataUrl=await readFilePreview(file);
  const base64=dataUrl.split(',')[1]||'';
  if(!base64)return;
  try{
    const saved=await request({action:'attach',name:file.name||'screenshot.png',mime:file.type,dataBase64:base64});
    attachedImages=[...attachedImages,{id:saved.id,kind:'image',name:saved.name,path:saved.path,fromPath:false,previewUrl:dataUrl}];
    renderAttachments();
    sync();
    warn('');
  }catch{warn('图片附带失败，请重试。');}
}

async function attachLocalPath(rawPath,previewUrl=''){
  if(directCraft()){warn(t('craft.unsupported'));return false;}
  if(!rawPath||typeof rawPath!=='string')return false;
  if(attachedImages.length>=8){warn('单次最多附带 8 个附件。');return false;}
  try{
    const saved=await request({action:'attach',path:rawPath});
    if(saved.kind==='folder'&&pendingClarify?.type==='folder'){
      await addClarifyFolderPath(saved.path);
      return true;
    }
    if(attachedImages.some(a=>a.fromPath&&a.path===saved.path))return true;
    attachedImages=[...attachedImages,{
      id:saved.id,
      kind:saved.kind,
      name:saved.name,
      path:saved.path,
      fromPath:true,
      previewUrl:saved.kind==='image'?previewUrl:''
    }];
    renderAttachments();
    sync();
    warn('');
    return true;
  }catch{
    return false;
  }
}

function insertTextAtCursor(input,text){
  if(!text)return;
  const start=input.selectionStart??input.value.length;
  const end=input.selectionEnd??input.value.length;
  input.value=input.value.slice(0,start)+text+input.value.slice(end);
  const nextPos=start+text.length;
  input.selectionStart=input.selectionEnd=nextPos;
  resizePrompt();
  sync();
}

function extractCandidatePaths(text){
  if(!text||text.length>2400)return [];
  const lines=text.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  if(!lines.length||lines.length>8)return [];
  const looksLikePath=s=>{
    const u=((s.startsWith('"')&&s.endsWith('"'))||(s.startsWith("'")&&s.endsWith("'")))?s.slice(1,-1).trim():s;
    return /^(file:\/\/|\/|~\/|[A-Za-z]:[\\/])/.test(u)&&!/\s{2,}/.test(u);
  };
  return lines.every(looksLikePath)?lines:[];
}

function toolPillGroup(options,selectedVal,onSelect){
  const wrap=element('div',null,'tool-pills');
  for(const c of options){
    const pill=button(names[c]||c,()=>{
      selectedVal=c;
      for(const node of wrap.children)node.classList.toggle('active',node.dataset.val===c);
      onSelect(c);
    },'tool-pill'+(c===selectedVal?' active':''));
    pill.dataset.val=c;
    wrap.append(pill);
  }
  return wrap;
}

function renderHandoffBar(){
  const bar=el('handoffBar');
  if(!bar)return;
  bar.replaceChildren();
  if(handoffTarget){
    bar.hidden=false;
    bar.append(element('span',t('handoff.prefix')));
    bar.append(toolPillGroup(availableActiveClients(),handoffTarget.client,c=>{handoffTarget.client=c;}));
    bar.append(button(t('handoff.reviewEdit'),()=>{
      if(!prompt.value.trim()){
        prompt.value='请评审上一步的成果，指出关键问题并直接修改完善。';
        prompt.oninput();
      }
      prompt.focus();
    },'btn-soft'));
    bar.append(button(t('handoff.cancel'),()=>{handoffTarget=null;renderHandoffBar();sync();}));
    return;
  }
  if(replyTargetId){
    const targetGroup=groups.find(g=>g.id===replyTargetId);
    if(!targetGroup){replyTargetId='';bar.hidden=true;return;}
    bar.hidden=false;
    const shortTitle=targetGroup.title.length>30?targetGroup.title.slice(0,30)+'…':targetGroup.title;
    bar.append(
      element('span',t('home.replyingTo',{title:shortTitle})),
      button(t('clarify.cancel'),()=>{replyTargetId='';renderHandoffBar();sync();})
    );
    return;
  }
  bar.hidden=true;
}

function updatePendingPill(){
  const wait=groups.filter(g=>attention(g.last)&&g.id!==selected);
  el('pending').hidden=!wait.length||!selected;
  el('pending').textContent=t('pending.pill',{n:wait.length});
  el('pending').onclick=()=>{
    if(wait.length>1)openHistoryModal();
    else if(wait.length)openUpdate(wait[0]);
  };
  if(invoke){
    const activeCount=groups.filter(g=>active(g.last)).length;
    const decCount=groups.filter(g=>attention(g.last)).length;
    const sig=activeCount+':'+decCount;
    if(sig!==lastTraySig){
      lastTraySig=sig;
      invoke('update_tray_status',{active:activeCount,decisions:decCount}).catch(()=>{});
    }
  }
}

function showRelatedMatches(){
  const matches=el('matches');
  const signature=JSON.stringify([getLocale(),selected,rev,prompt.value,choice,busy,uncertain.has(selected),directCraft()]);
  if(matches.dataset.signature===signature)return;
  matches.dataset.signature=signature;
  matches.replaceChildren();
  if(directCraft()||busy||choice||uncertain.has(selected)||conflict()||local()||parseRoutine(prompt.value))return;
  const matchedFolders=matchFolderNotes(notes,projects,prompt.value);
  const matchedPaths=matchedFolders.map(m=>m.path).filter(Boolean);
  const matchedProjectIds=matchedFolders.map(m=>m.projectIndex).filter(i=>Number.isInteger(i)&&i>=0);
  const projectTarget=matchedProjectIds.length
    ? matchedProjectIds
    : (matchedPaths.length?null:(current()?.last?.project??null));
  const projectPaths=projects.map(p=>p.path||'');
  const options=related(groups,projectTarget,prompt.value,selected,{
    recentOnly:true,
    maxAgeMs:72*3600*1000,
    matchedPaths,
    projectPaths,
    preferId:lastViewedWorkId
  });
  for(const g of options){
    if(drafts.has(g.id)||uncertain.has(g.id))continue;
    if(matchedPaths.length&&(!matchedPaths.includes(projectPaths[g.last.project])||
       g.last.extraDirs?.some(path=>!matchedPaths.includes(path))))continue;
    matches.append(button(t('home.continueExisting',{title:g.title}),async()=>{
      const latest=groups.find(item=>item.id===g.id)?.last;
      if(busy||modal()||drafts.has(g.id)||latest?.id!==g.last.id||!latest.resumable)return;
      const text=prompt.value.trim();
      if(!text){focusHomeReply(g);return;}
      await autoContinueConversation(g,text,matchedPaths);
    }));
  }
}

/* ---------- Conversational Clarification & Execution Confirmation ---------- */
async function ensureWorkspaceForPath(folderPath,description='',{recordNote=true}={}){
  const existingIdx=projects.findIndex(p=>!p.inbox&&p.path?.toLowerCase()===folderPath.toLowerCase());
  if(existingIdx>=0)return existingIdx;
  const result=await request({action:'add',path:folderPath,description,recordNote});
  render(result);
  return result.project;
}

async function ensureDefaultExecWorkspace(){
  if(inboxIndex()>=0)return inboxIndex();
  if(homeDir){
    try{return await ensureWorkspaceForPath(homeDir,'',{recordNote:false});}
    catch{ /* fall back to existing non-inbox workspace or inbox */ }
  }
  const nonInbox=projects.findIndex(p=>!p.inbox);
  return nonInbox>=0?nonInbox:inboxIndex();
}

async function addClarifyFolderPath(rawPath){
  const cleaned=String(rawPath||'').trim();
  if(!cleaned||busy||pendingClarify?.type!=='folder')return;
  const {text,selectedPaths=new Set(),fallback=[]}=pendingClarify;
  try{
    busy=true;sync();
    const res=await request({action:'resolveFolders',text,extraRoot:cleaned});
    const snap=await request({action:'status'});
    render(snap);
    const nextSelected=new Set(selectedPaths);
    for(const item of [...(res.matched||[]),...(res.discovered||[])])nextSelected.add(item.path.toLowerCase());
    pendingClarify={
      type:'folder',text,
      matched:res.matched||[],
      discovered:res.discovered||[],
      unresolved:res.unresolved||[],
      fallback,
      selectedPaths:nextSelected
    };
    if(res.addedNote?.role==='root'){
      showToast(`已将「${res.addedNote.name}」记为常用主目录`);
    }else if(res.addedNote){
      showToast(`已将「${res.addedNote.name}」记入档案`);
    }
    busy=false;sync();
    renderClarify();
  }catch(err){
    busy=false;sync();
    let msg='无法识别该目录路径，请检查路径是否存在。';
    try{const parsed=err?.body&&JSON.parse(err.body);if(parsed?.error)msg=parsed.error;}catch{ /* ignore */ }
    warn(msg);
  }
}

function renderClarify(){
  const area=el('clarifyArea');
  area.replaceChildren();
  if(!pendingClarify){showHomeState();return;}
  const card=element('div',null,'clarify-card');

  if(pendingClarify.type==='folder'){
    const {text,matched=[],discovered=[],unresolved=[],fallback=[],selectedPaths=new Set()}=pendingClarify;
    const allItems=[...matched,...discovered,...fallback];
    const hasFound=matched.length+discovered.length>0;
    const title=unresolved.length
      ?(hasFound?t('clarify.folderUnresolvedSome'):t('clarify.folderUnresolvedAll'))
      :discovered.length
        ?t('clarify.folderDiscovered')
        :matched.length>1
          ?t('clarify.folderMulti')
          :t('clarify.folderPick');
    const subtitle=discovered.length
      ?t('clarify.subDiscovered')
      :unresolved.length
        ?t('clarify.subUnresolved')
        :t('clarify.subDefault');
    card.append(element('h3',title),element('p',subtitle));

    const makeTogglePill=item=>{
      const key=item.path.toLowerCase();
      const isSelected=selectedPaths.has(key);
      const pill=button('',()=>{
        if(busy)return;
        if(selectedPaths.has(key))selectedPaths.delete(key);
        else selectedPaths.add(key);
        renderClarify();
      },'folder-pill'+(isSelected?' selected':''));
      const head=element('div',null,'folder-pill-head');
      head.append(element('span','✓','folder-pill-check'),element('strong',item.name));
      if(item.repoName&&item.repoName.toLowerCase()!==item.name.toLowerCase()){
        head.append(element('span','git: '+item.repoName,'note-badge'));
      }
      pill.append(head,element('small',item.description||item.path));
      pill.title=item.path;
      return pill;
    };

    const bodyScroll=element('div',null,'clarify-scroll');
    if(matched.length){
      if(discovered.length||unresolved.length)bodyScroll.append(element('div',t('clarify.secArchive'),'clarify-section-label'));
      const row=element('div',null,'pill-row');
      for(const item of matched)row.append(makeTogglePill(item));
      bodyScroll.append(row);
    }
    if(discovered.length){
      bodyScroll.append(element('div',t('clarify.secDiscovered'),'clarify-section-label'));
      const row=element('div',null,'pill-row');
      for(const item of discovered)row.append(makeTogglePill(item));
      bodyScroll.append(row);
    }
    if(!hasFound&&fallback.length){
      const row=element('div',null,'pill-row');
      for(const item of fallback)row.append(makeTogglePill(item));
      bodyScroll.append(row);
    }
    if(unresolved.length){
      bodyScroll.append(element('div',t('clarify.secUnresolved'),'clarify-section-label'));
      const uRow=element('div',null,'unresolved-row');
      for(const tokenName of unresolved)uRow.append(element('span',tokenName,'unresolved-chip'));
      bodyScroll.append(uRow);
    }
    card.append(bodyScroll);

    if(unresolved.length||!hasFound){
      const pathRow=element('div',null,'clarify-path-row');
      const pathInput=document.createElement('input');
      pathInput.type='text';
      pathInput.placeholder=t('clarify.pathPlaceholder');
      pathInput.onkeydown=ev=>{
        if(ev.key==='Enter'){ev.preventDefault();addClarifyFolderPath(pathInput.value);}
      };
      pathRow.append(pathInput,button(t('clarify.detectPath'),()=>addClarifyFolderPath(pathInput.value),'btn-soft'));
      card.append(pathRow);
    }

    const foot=element('div',null,'editor-foot');
    const chosenItems=allItems.filter(item=>selectedPaths.has(item.path.toLowerCase()));
    if(chosenItems.length){
      const confirmLabel=unresolved.length
        ?t('clarify.startIgnoreUnresolved',{n:chosenItems.length})
        :(chosenItems.length===1?t('clarify.startOne',{name:chosenItems[0].name}):t('clarify.startMany',{n:chosenItems.length}));
      foot.append(button(confirmLabel,async()=>{
        if(busy)return;
        try{
          busy=true;sync();
          // Persist newly discovered folders (and learned aliases) directly via request()
          // (avoiding act()'s busy re-entrancy guard while busy=true).
          let latestSnap=null;
          for(const item of chosenItems){
            if(item.source==='discovered'){
              const learnedAliases=(item.matchedBy||[]).filter(q=>q&&!q.endsWith('*')&&!q.includes('/')&&!q.includes('\\'));
              latestSnap=await request({
                action:'notes',id:crypto.randomUUID(),op:'upsert',
                note:{
                  kind:'folder',name:item.name,target:item.path,
                  description:item.description||'',repoId:item.repoId||'',
                  repoName:item.repoName||'',aliases:learnedAliases,status:'confirmed'
                }
              });
            }
          }
          if(latestSnap)render(latestSnap);
          const primary=chosenItems[0];
          const extraDirs=chosenItems.slice(1).map(x=>x.path);
          const idx=await ensureWorkspaceForPath(primary.path,primary.description);
          busy=false;
          await proceedWithFolder(text,idx,primary.name,extraDirs);
        }catch{busy=false;warn('无法打开所选文件夹，请检查路径是否存在。');sync();}
      },'btn-primary'));
    }
    if(invoke){
      foot.append(button(t('clarify.addFolder'),async()=>{
        if(busy)return;
        try{
          const chosenPath=await invoke('choose_project_folder');
          if(!chosenPath)return;
          await addClarifyFolderPath(chosenPath);
        }catch{busy=false;warn('无法添加文件夹，请检查访问权限。');sync();}
      },'btn-soft'));
    }else{
      foot.append(button(t('clarify.goArchive'),()=>{pendingClarify=null;renderClarify();openArchiveModal('folder',true);},'btn-soft'));
    }
    if(homeDir||inboxIndex()>=0){
      foot.append(button(t('clarify.noFolderStart'),async()=>{
        if(busy)return;
        const q=text;pendingClarify=null;renderClarify();
        const idx=await ensureDefaultExecWorkspace();
        if(idx<0){warn('未找到可用工作目录。');return;}
        const perm='read';
        await dispatchSubmit({text:q,project:idx,permission:perm});
      },'btn-ghost'));
    }
    foot.append(button(t('clarify.cancel'),()=>{pendingClarify=null;renderClarify();prompt.focus();},'btn-ghost'));
    card.append(foot);
  }

  area.append(card);
  showHomeState();
}

async function proceedWithFolder(text,projectIdx,_folderName,extraDirs=[]){
  const dir=projects[projectIdx];
  if(!dir){warn('未找到目标工作区。');return;}
  if(dir.locked){warn('该文件夹存在未核对的中断任务，请先在历史中核对。');return;}
  pendingClarify=null;renderClarify();
  await dispatchSubmit({text,project:projectIdx,permission:turnMode(dir,text),extraDirs});
}

async function dispatchSubmit({text,project,permission,client,bound,handoffFrom,manualOverride=false,extraDirs=[],preserveDraft=false}){
  const dir=projects[project];
  if(!bound&&!handoffFrom&&parseRoutine(text)){
    if(attachedImages.length||extraDirs.length||parseRoutine(text).invalid){
      warn(t('routine.scope'));return false;
    }
    const ok=await act({action:'routine',op:'create',project,text,id:crypto.randomUUID()});
    if(ok){resetDraft();showToast(t('routine.saved'));el('routines').open=true;}
    return ok;
  }
  const reviewRevision=permission==='ask'&&!bound&&!handoffFrom&&category(text)==='code'?(dir?.card?.revision||''):'';
  return act({
    action:'submit',
    id:crypto.randomUUID(),
    client,
    manualOverride,
    kind:bound?jobs.find(j=>j.id===bound)?.kind||category(text):category(text),
    project,
    permission,
    text,
    parent:bound,
    handoffFrom,
    planning:false,
    briefing:true,
    reviewRevision,
    attachmentIds:preserveDraft?[]:attachedImages.map(a=>a.id),
    extraDirs,
    refs:[]
  },preserveDraft);
}

async function autoContinueConversation(group,text,extraMatchedPaths=[]){
  const latest=group?.last;
  if(!latest||latest.client==='craft'||directCraft())return false;
  const dir=projects[latest.project];
  if(!dir||dir.locked)return false;
  if(dir.inbox&&(extraMatchedPaths.length||writeIntent(text)))return false;
  // An overlap can suggest a related task, but cannot expand an explicit project selection.
  if(extraMatchedPaths.length&&(!extraMatchedPaths.includes(dir.path)||
      latest.extraDirs?.some(path=>!extraMatchedPaths.includes(path))))return false;
  const nextPerm=turnMode(dir,text);
  const primaryLower=(dir.path||'').toLowerCase();
  const mergedExtra=[];
  const seen=new Set(primaryLower?[primaryLower]:[]);
  for(const p of [...(latest.extraDirs||[]),...extraMatchedPaths]){
    if(!p)continue;
    const k=p.toLowerCase();
    if(seen.has(k))continue;
    seen.add(k);
    mergedExtra.push(p);
  }
  lastViewedWorkId=group.id;
  const shortTitle=group.title.length>24?group.title.slice(0,24)+'…':group.title;
  if(active(latest)){
    const ok=await act({
      action:'followup',
      id:crypto.randomUUID(),
      parent:latest.id,extraDirs:mergedExtra,
      permission:nextPerm,
      text,
      attachmentIds:attachedImages.map(a=>a.id)
    });
    if(ok){resetDraft();showToast(t('home.autoContinued',{title:shortTitle}));}
    // A cancelled or rejected follow-up is handled. Never resubmit it as a new task.
    return true;
  }
  const ok=await dispatchSubmit({
    text,project:latest.project,permission:nextPerm,client:latest.client,
    bound:latest.id,extraDirs:mergedExtra
  });
  if(ok)showToast(t('home.autoContinued',{title:shortTitle}));
  return true;
}

el('craftToggle').onclick=()=>{
  warn('');
  el('craftOptions').hidden=directCraft();
  if(directCraft()){
    craftProjects();
    checkCraft();
  }else{
    probeVersion++;el('craftSession').value='';sync();
  }
  prompt.focus();
};
el('craftRefresh').onclick=el('craftProject').onchange=checkCraft;
el('craftSession').oninput=sync;
el('craftFolder').onclick=async()=>{
  if(!invoke||busy)return;
  busy=true;sync();
  try{
    const path=await invoke('choose_project_folder');
    if(!path)return;
    craftProjects(await ensureWorkspaceForPath(path,'',{recordNote:false}));
    await checkCraft();
  }catch{warn(t('craft.directory'));}
  finally{busy=false;sync();}
};

function submitCraft(text,project,parent,sessionId){
  const expected=parent?jobs.find(j=>j.id===parent):craftHealth;
  return act({action:'submit',id:crypto.randomUUID(),client:'craft',permission:'read',
    kind:category(text),text,project,parent,sessionId,expectModel:expected.model,expectTarget:expected.target},!!parent);
}
el('composer').onsubmit=async e=>{
  e.preventDefault();
  if(el('send').disabled)return;
  const text=prompt.value.trim();
  if(!text)return;
  if(directCraft()){
    if(!syncCraft())return;
    const sessionId=el('craftSession').value.trim()||undefined;
    if(await submitCraft(text,el('craftProject').selectedIndex,undefined,sessionId))el('craftSession').value='';
    return;
  }
  if(local()){
    resetDraft();drafts.delete(selected);sync();
    openHistoryModal();
    return;
  }
  // Never turn a bare queue control into a new model request.
  if(stopOnly(text)||steerIntent(text)==='withdraw'){
    const rows=groups.filter(g=>stopOnly(text)?active(g.last):!!g.last.pendingFollowup);
    const bound=replyTargetId||selected;
    const row=bound?rows.find(g=>g.id===bound):rows.length===1?rows[0]:null;
    if(!row){
      if(rows.length)openHistoryModal();
      else warn(t('follow.none'));
      return;
    }
    const job=row.last;
    const ok=await act({action:'followup',id:crypto.randomUUID(),parent:job.id,text,permission:'read'});
    if(ok){resetDraft();showToast(followupNotice(text));}
    return;
  }
  if(handoffTarget){
    const h=handoffTarget;
    const dir=projects[h.project];
    const source=jobs.find(j=>j.id===h.fromId);
    if(source)await dispatchSubmit({text,project:h.project,permission:h.inspect?'read':turnMode(dir,text),client:h.client,handoffFrom:h.fromId,extraDirs:source.extraDirs||[]});
    return;
  }
  if(replyTargetId){
    const targetGroup=groups.find(g=>g.id===replyTargetId);
    if(targetGroup)await autoContinueConversation(targetGroup,text);
    return;
  }
  const prev=parent();
  if(prev){
    const dir=projects[prev.project];
    const nextPerm=turnMode(dir,text);
    if(active(prev)){
      const ok=await act({
        action:'followup',
        id:crypto.randomUUID(),
        parent:prev.id,extraDirs:prev.extraDirs||[],
        permission:nextPerm,
        text,
        attachmentIds:attachedImages.map(a=>a.id)
      });
      if(ok){resetDraft();showToast(followupNotice(text));}
      return;
    }
    await dispatchSubmit({text,project:prev.project,permission:nextPerm,client:prev.client,bound:prev.id,extraDirs:prev.extraDirs||[]});
    return;
  }

  let resolved={matched:[],discovered:[],unresolved:[]};
  try{
    resolved=await request({action:'resolveFolders',text});
  }catch{
    resolved={matched:matchFolderNotes(notes,projects,text),discovered:[],unresolved:[]};
  }
  const matched=[...(resolved.matched||[])];
  const discovered=[...(resolved.discovered||[])];
  const unresolved=[...(resolved.unresolved||[])];
  const attachedFolders=attachedImages.filter(a=>a.kind==='folder'&&a.path);
  for(const af of attachedFolders){
    const key=af.path.toLowerCase();
    if(!matched.some(m=>m.path.toLowerCase()===key)&&!discovered.some(d=>d.path.toLowerCase()===key)){
      matched.push({name:af.name,path:af.path,description:'附带文件夹',source:'archive'});
    }
  }

  // Case 1: All matched cleanly from archive/attachments, nothing newly discovered or unresolved.
  if(matched.length>=1&&!discovered.length&&!unresolved.length){
    const matchedPaths=matched.map(m=>m.path).filter(Boolean);
    const projectPaths=projects.map(p=>p.path||'');
    const relatedForMatched=related(groups,null,text,selected,{
      recentOnly:true,
      maxAgeMs:72*3600*1000,
      matchedPaths,
      projectPaths,
      preferId:lastViewedWorkId
    });
    if(!parseRoutine(text)&&relatedForMatched.length&&await autoContinueConversation(relatedForMatched[0],text,matchedPaths)){
      return;
    }
    try{
      busy=true;sync();
      const primary=matched[0];
      const extraDirs=matched.slice(1).map(m=>m.path);
      const idx=await ensureWorkspaceForPath(primary.path,primary.description);
      busy=false;
      await proceedWithFolder(text,idx,primary.name,extraDirs);
    }catch{busy=false;warn('无法访问匹配的文件夹，请检查档案中的路径。');sync();}
    return;
  }

  // Case 2: Newly discovered folders or unresolved repo mentions -> multi-select confirmation card.
  if(discovered.length||unresolved.length){
    const selectedPaths=new Set([...matched,...discovered].map(item=>item.path.toLowerCase()));
    pendingClarify={type:'folder',text,matched,discovered,unresolved,fallback:[],selectedPaths};
    renderClarify();
    return;
  }

  // Case 2.5: No explicit folder matched, but prompt strongly relates to a recent conversation -> auto-continue directly.
  const relatedCandidates=related(groups,null,text,selected,{
    recentOnly:true,
    maxAgeMs:72*3600*1000,
    preferId:lastViewedWorkId
  });
  if(!parseRoutine(text)&&relatedCandidates.length&&await autoContinueConversation(relatedCandidates[0],text)){
    return;
  }

  await submitAsNewWithoutRelated(text);
};

async function submitAsNewWithoutRelated(text){
  // Case 3: Nothing matched, but prompt explicitly mentions folder/repo intent.
  if(needsFolderIntent(text)){
    const available=projects.map((p,i)=>({p,i})).filter(({p})=>!p.inbox&&!p.locked&&p.path!==homeDir);
    if(available.length===1&&!notes.some(n=>n.kind==='folder'&&n.role!=='root'&&!n.missing&&n.target!==available[0].p.path)){
      return proceedWithFolder(text,available[0].i,available[0].p.name);
    }
    const allFolders=[
      ...notes.filter(n=>n.kind==='folder'&&n.role!=='root'&&!n.missing).map(n=>({name:n.name,path:n.target,description:n.description,repoName:n.repoName||'',source:'archive'})),
      ...projects.filter(p=>!p.inbox&&!notes.some(n=>n.kind==='folder'&&n.target?.toLowerCase()===p.path?.toLowerCase()))
        .map(p=>({name:p.name,path:p.path,description:p.card?.goal||'',source:'archive'}))
    ];
    pendingClarify={type:'folder',text,matched:[],discovered:[],unresolved:[],fallback:allFolders.slice(0,8),selectedPaths:new Set()};
    renderClarify();
    return;
  }
  const idx=await ensureDefaultExecWorkspace();
  if(idx<0||!projects[idx]){
    pendingClarify={type:'folder',text,matched:[],discovered:[],unresolved:[],fallback:[],selectedPaths:new Set()};
    renderClarify();
    return;
  }
  await dispatchSubmit({text,project:idx,permission:'read'});
}

/* ---------- Thread Rendering ---------- */
function statusLabel({kind,items}){
  if(kind==='decision')return items.length>1?t('status.multiDecision',{n:items.length}):labelFor(statusKey(items[0].last));
  if(kind==='active')return items.length>1?t('status.multiActive',{n:items.length}):labelFor(items[0].last.state);
  return {review:items[0].last.outcome==='result'?t('status.viewResult'):t('status.viewReply'),revise:t('status.revise'),failed:t('status.failed')}[items[0].last.state];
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
    action.title=(url?'浏览器打开':invoke?'打开或定位':'复制路径')+' · '+target;
    action.prepend(element('span',url?'↗':invoke?'打开':'复制'));
    area.append(action);
  }
}

function showChecks(j,article,brief){
  if(!brief?.checks)return;
  article.querySelector('.checks')?.remove();
  const area=element('div',null,'checks');
  area.append(element('small',t('files.scope')));
  for(const c of brief.checks){
    area.append(element('div',c.path+' · '+t('files.'+c.status,{n:c.size})));
  }
  if(!j.superseded&&j.state==='review'){
    area.append(button(t('files.recheck'),()=>act({action:'recheck',id:j.id})));
  }
  article.querySelector('.deliverables').before(area);
}

function scrollThreadToBottom(){
  const thread=el('historyThread');
  if(!thread||thread.dataset.pinBottom!=='1')return;
  const apply=()=>{
    if(thread.isConnected&&thread.dataset.pinBottom==='1'){
      thread.scrollTop=thread.scrollHeight;
    }
  };
  apply();
  requestAnimationFrame(()=>{
    apply();
    requestAnimationFrame(apply);
  });
}

function updateOutput(j,node){
  const version=String(rev);
  node.dataset.version=version;
  if(j.restored&&!node.textContent)node.textContent=t('history.loadingTranscript');
  request({action:'output',id:j.id}).then(({text,brief})=>{
    if(!node.isConnected||node.dataset.version!==version)return;
    const value=[reasonFor(j),text,j.clipped?t('history.clippedNotice'):''].filter(Boolean).join('\n');
    if(!value&&j.restored){
      node.textContent=t('history.noSavedBody')+(needsReply(j)&&j.resumable?t('history.canContinue'):'');
      scrollThreadToBottom();
      return;
    }
    if(value&&node.dataset.rendered!==value){
      node.dataset.rendered=value;
      if(active(j))node.textContent=value;
      else renderMarkdown(node,value);
    }
    showChecks(j,node.parentElement,brief);
    const article=node.parentElement;
    article.querySelector('.unblock-panel')?.remove();
    const curGroup=current();
    if(curGroup&&curGroup.last.id===j.id&&!j.superseded&&['blocked','choice'].includes(j.outcome)){
      const panel=element('section',null,'unblock-panel');
      const heading=j.outcome==='blocked'?t('unblock.title'):t('unblock.choiceTitle');
      panel.append(element('strong',heading));
      if(brief?.headline)panel.append(element('p',brief.headline,'unblock-desc'));
      if(brief?.next)panel.append(element('p',t('unblock.nextPrefix',{text:brief.next}),'unblock-next'));
      else if(brief?.suggestion)panel.append(element('p',t('unblock.suggestionPrefix',{text:brief.suggestion}),'unblock-next'));
      const bar=buildOutcomeActionButtons(curGroup,j,text||'',brief,{inModal:true});
      if(bar.children.length){
        panel.append(bar);
        article.querySelector('.deliverables').after(panel);
      }
    }
    if(!active(j)&&!['choice','blocked','unchecked'].includes(j.outcome)&&text){
      resultLinks(j,node.parentElement.querySelector('.deliverables'),text,16,brief);
    }
    scrollThreadToBottom();
  }).catch(()=>{if(node.dataset.version===version)node.textContent=t('history.readFailed');});
}

const effortMinutes=ms=>(ms/60000).toLocaleString(localeTag(),{maximumFractionDigits:2});
function effortEditor(j,previous){
  const panel=element('details',null,'effort');
  const recorded=j.humanMs!==null;
  const title=recorded?t('effort.recorded',{minutes:effortMinutes(j.humanMs)}):t('effort.add');
  const form=element('form',null,'effort-form');
  const label=element('label',t('effort.minutes'));
  const field=element('input',null,'effort-minutes');
  field.inputMode='decimal';field.autocomplete='off';
  field.value=recorded?String(j.humanMs/60000):'';
  const base=field.value,draft=previous?.querySelector('.effort-minutes');
  panel.dataset.base=base;
  if(previous?.open&&!draft.disabled){
    panel.open=true;
    if(draft.value!==previous.dataset.base&&draft.value!==base){
      panel.dataset.base=previous.dataset.base;field.value=draft.value;
    }
  }
  label.append(field);
  const error=element('span',null,'effort-error');
  error.setAttribute('role','alert');
  const save=button(t('archive.save'),null,'btn-soft');save.type='submit';
  const clear=button(t('effort.clear'),()=>store(null),'btn-ghost effort-clear');
  async function store(value){
    if(busy)return;
    save.disabled=clear.disabled=field.disabled=true;
    const ok=await act({action:'effort',id:j.id,key:j.humanMs,value});
    save.disabled=clear.disabled=field.disabled=false;
    if(ok){panel.open=false;error.textContent='';}
    else error.textContent=t('effort.conflict');
  }
  form.onsubmit=e=>{
    e.preventDefault();
    if(save.disabled)return;
    const value=field.value.trim();
    if(!/^\d{1,5}(?:\.\d{1,2})?$/.test(value)){
      error.textContent=t('effort.invalid');field.focus();return;
    }
    return store(Math.round(Number(value)*60000));
  };
  form.append(label,save);
  if(recorded)form.append(clear);
  form.append(error);
  if(panel.dataset.base!==base){
    save.disabled=clear.disabled=field.readOnly=true;
    error.textContent=t('effort.changed');
    const choices=element('div',null,'actions');
    const resolve=keep=>{
      if(!keep)field.value=base;
      panel.dataset.base=base;error.textContent='';choices.remove();
      save.disabled=clear.disabled=field.readOnly=false;field.focus();
    };
    choices.append(button(t('effort.keep'),()=>resolve(true),'effort-keep'),button(t('effort.reset'),()=>resolve(false),'effort-reset'));
    form.append(choices);
  }
  panel.append(element('summary',title,'effort-summary'),element('div',t('effort.hint')),form);
  return panel;
}

function drawThread(reset=false){
  const thread=el('historyThread');
  if(!thread)return;
  const group=current();
  const titleEl=el('historyDetailTitle');
  const subEl=el('historyDetailSub');
  if(reset){
    thread.dataset.pinBottom='1';
    thread.replaceChildren();
  }else if(!group){
    thread.dataset.pinBottom='';
    thread.replaceChildren();
  }
  const goal=el('workGoal');
  goal.hidden=!group||!(group.turns.length>1||group.last.constraints?.length);
  if(!goal.hidden){
    goal.querySelector('summary').textContent=t('work.goal');
    const last=group.last;
    goal.querySelector('div').replaceChildren(...[...new Set([last.goal||group.title,...last.constraints||[]].filter(Boolean))].map(s=>element('p',s)));
  }
  if(!group){
    if(titleEl)titleEl.textContent=t('history.detailTitle');
    if(subEl)subEl.textContent=groups.length?t('history.detailSubSelect'):t('history.detailSubEmpty');
    thread.append(element('div',groups.length?t('history.emptySelect'):t('history.emptyThread'),'empty-state'));
    syncHistoryComposer();
    return;
  }
  const latest=group.last;
  if(titleEl)titleEl.textContent=group.title||t('history.detailTitle');
  if(subEl){
    const projName=projects[latest.project]?.inbox?'':projects[latest.project]?.name;
    const folderSummary=projName&&(latest.extraDirs?.length)?t('home.moreDirs',{name:projName,n:latest.extraDirs.length}):projName;
    subEl.textContent=[labelFor(statusKey(latest)),names[latest.client],folderSummary].filter(Boolean).join(' · ');
  }
  const scroll=thread.scrollTop;
  const rows=new Map([...thread.children].filter(node=>node.dataset?.id).map(node=>[node.dataset.id,node]));
  for(const j of group.turns){
    let row=rows.get(j.id);
    rows.delete(j.id);
    const last=group.last===j&&!j.superseded;
    const targets=last&&j.canHandoff?availableActiveClients().filter(client=>client!==j.client):[];
    const signature=JSON.stringify([getLocale(),targets,j.sessionNumber,j.state,j.reason,j.resumeCommand,j.craftError,j.approval?.key,last,j.canEvaluate,j.resumable,j.filed,j.outcome,j.inspection,j.activity?.label,j.activity?.count,j.stepLabel,j.humanMs]);
    if(row?.dataset.signature!==signature){
      const next=element('article');
      next.dataset.id=j.id;next.dataset.signature=signature;
      const answer=element('div',j.state==='queued'?t('history.queued'):active(j)?t('history.running'):'',active(j)?'answer streaming':'answer md-body');
      const meta=element('div',null,'meta');
      const time=new Date(j.created).toLocaleString(localeTag(),{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
      const projName=projects[j.project]?.inbox?'':projects[j.project]?.name;
      const folderSummary=projName&&(j.extraDirs?.length)?t('home.moreDirs',{name:projName,n:j.extraDirs.length}):projName;
      const metaText=[labelFor(statusKey(j)),names[j.client],j.model,j.sessionNumber&&t('cap.session',{n:j.sessionNumber}),j.permission&&t('mode.'+j.permission),folderSummary,time].filter(Boolean).join(' · ');
      const metaSpan=element('span',metaText);
      if(j.extraDirs?.length){
        metaSpan.title=[projects[j.project]?.path,...j.extraDirs].filter(Boolean).join('\n');
      }
      meta.append(element('i',null,'dot '+statusKey(j)),metaSpan);
      const autoStep=['inspect','repair','fallback'].includes(j.attempt)?t('cap.'+j.attempt):'';
      if(j.stepLabel&&!autoStep)meta.append(element('span',j.stepLabel,'lead-badge'));
      if(j.renewed){
        const renewKey=j.rolloverReason?'history.renew.'+j.rolloverReason:'';
        const renewLabel=renewKey&&t(renewKey)!==renewKey?t(renewKey):t('history.renewDefault');
        meta.append(element('small',j.state==='queued'?t('history.renewQueued'):renewLabel));
      }
      const send=action=>act({action,id:j.id});
      if(active(j)&&j.state!=='stopping')meta.append(button(t('history.stop'),()=>send('stop')));
      next.append(element('div',autoStep||j.title,'question'),meta);
      if(j.activity&&j.activity.count>0){
        const strip=element('div',null,'activity-strip'+(active(j)?' live':''));
        strip.append(element('i',null,'activity-dot'));
        const stepLabel=active(j)
          ?t('history.stepLive',{label:j.activity.label,n:j.activity.count})
          :(['review','accepted'].includes(j.state)?t('history.stepDone',{n:j.activity.count}):t('history.stepRan',{n:j.activity.count}));
        strip.append(element('span',stepLabel));
        next.append(strip);
      }
      if(j.approval){
        const {key,label}=j.approval;
        const decide=allow=>act({id:j.id,action:'decide',key,allow});
        const panel=element('section',null,'decision');
        panel.append(
          element('strong',t('history.approvalTitle')),
          element('pre',label),
          button(t('history.deny'),()=>decide(false)),
          button(t('history.allowOnce'),()=>decide(true),'btn-primary')
        );
        next.append(panel);
      }
      next.append(answer,element('div',null,'deliverables'));
      if(last&&j.resumeCommand){
        const resume=element('div',null,'craft-command');
        const command=element('code',j.resumeCommand);
        const copy=button(t('craft.copy'),async()=>{
          try{
            await navigator.clipboard.writeText(j.resumeCommand);
            copy.textContent=t('craft.copied');
          }catch{
            window.getSelection()?.selectAllChildren(command);
            copy.textContent=t('craft.copyManually');
          }
        },'btn-soft');
        resume.append(element('small',t('craft.terminal',{path:projects[j.project]?.path})),command,copy);
        next.append(resume);
      }
      const actions=element('div',null,'actions');
      if(!active(j)&&['review','accepted','revise','failed'].includes(j.state)){
        const copyBtn=button('',async()=>{
          try{
            const {text}=await request({action:'output',id:j.id});
            if(!text){showToast(t('history.copyEmptyToast'));return;}
            await navigator.clipboard.writeText(text);
            copyBtn.classList.add('copied');
            copyBtn.replaceChildren(svgIcon('icon-check'));
            showToast(t('history.copiedToast'));
            setTimeout(()=>{
              if(copyBtn.isConnected){
                copyBtn.classList.remove('copied');
                copyBtn.replaceChildren(svgIcon('icon-copy'));
              }
            },1500);
          }catch{warn('复制失败，请手动选中复制。');}
        },'copy-icon-btn');
        copyBtn.setAttribute('aria-label',t('history.copyLabel'));
        copyBtn.title=t('history.copyLabel');
        copyBtn.append(svgIcon('icon-copy'));
        actions.append(copyBtn);
      }
      if(last&&j.canEvaluate){
        actions.append(
          button(t('cap.accept'),()=>act({action:'accept',id:j.id}),'btn-soft'),
          button(t('cap.revise'),async()=>{if(await act({action:'revise',id:j.id}))el('historyPrompt').focus();},'btn-ghost')
        );
      }
      for(const client of targets){
        const inspect=j.state==='failed';
        actions.append(button(t(inspect?'handoff.inspect':'handoff.sendTo',{name:names[client]}),()=>{
          if(busy)return;
          handoffTarget={client,project:j.project,fromId:j.id,inspect};
          syncHistoryComposer();
          el('historyPrompt').focus();
        },'btn-ghost'));
      }
      if(j.state==='unknown'){
        actions.append(button(t('history.reconcile'),async()=>{
          if(await confirmAction(t('history.reconcileTitle'),t('history.reconcileBody'))){
            await act({action:'reconcile',id:j.id,allow:true});
          }
        }));
      }
      if(actions.children.length)next.append(actions);
      if(j.humanMs!==undefined)next.append(effortEditor(j,row?.querySelector('.effort')));
      if(row)row.replaceWith(next);else thread.append(next);
      row=next;
      updateOutput(j,answer);
    }else if(active(j))updateOutput(j,row.querySelector('.answer'));
  }
  for(const node of rows.values())node.remove();
  if(reset||thread.dataset.pinBottom==='1'){
    scrollThreadToBottom();
  }else{
    thread.scrollTop=scroll;
  }
  syncHistoryComposer();
}

/* ---------- Wide Modal 1: History & Conversation (Master-Detail Split Modal) ---------- */
function openHistoryModal(focusId=''){
  trackUi('modal_open',{modal:'history',groups:groups.length,focusId:focusId||''});
  if(focusId){
    selected=focusId;
  }else if((!selected||!current())&&groups.length){
    selected=groups[0].id;
  }
  if(selected)lastViewedWorkId=selected;
  handoffTarget=null;
  if(!el('historyModal').open)el('historyModal').showModal();
  renderHistoryModal();
  drawThread(true);
  sync();
  requestAnimationFrame(()=>{
    if(focusId&&el('historyPrompt')&&!el('historyComposer').hidden)el('historyPrompt').focus();
    else el('historySearch').focus();
  });
  request({action:'summaries'}).then(({summaries})=>{
    if(summaries&&typeof summaries==='object'){
      historySummaries=summaries;
      if(el('historyModal').open)renderHistoryModal();
    }
  }).catch(()=>{});
}

function renderHistoryModal(){
  const box=el('historyContent');
  box.replaceChildren();
  const term=el('historySearch').value.trim().toLowerCase();
  const sections=[
    {title:t('history.secDecision'),items:groups.filter(g=>g.section==='decision')},
    {title:t('history.secActive'),items:groups.filter(g=>g.section==='current')},
    {title:t('history.secAll'),items:groups.filter(g=>g.section==='history')}
  ].map(sec=>({
    title:sec.title,
    items:sec.items.filter(g=>!term||g.turns.some(j=>{
      const proj=projects[j.project]?.inbox?'':(projects[j.project]?.name||'');
      return (g.title+' '+j.title+' '+proj).toLowerCase().includes(term);
    }))
  })).filter(sec=>sec.items.length);
  if(!sections.length){
    box.append(element('div',term?t('history.emptySearch'):t('history.emptyList'),'empty-state'));
    return;
  }
  const showGroupHead=sections.length>1;
  for(const sec of sections){
    if(showGroupHead)box.append(element('div',sec.title,'group-label'));
    for(const g of sec.items){
      const j=g.last;
      const key=statusKey(j);
      const chipStyle=attention(j)?'warn':active(j)?'run':key==='accepted'?'ok':'';
      const itemWrap=element('div',null,'history-item');
      const row=button('',()=>{
        openWork(g.id,true);
      },'history-row');
      row.dataset.workId=g.id;
      row.setAttribute('aria-current',String(g.id===selected));
      const dot=element('i',null,'dot '+key);
      const topRow=element('div',null,'history-row-top');
      topRow.append(dot,element('div',g.title,'history-title'),element('span',labelFor(key),'status-chip '+chipStyle));
      const main=element('div',null,'history-main');
      const sumText=historySummaries[j.id]||'';
      if(sumText&&sumText!==g.title)main.append(element('div',sumText,'history-summary'));
      const proj=projects[j.project]?.inbox?'':projects[j.project]?.name;
      const chainTools=[];
      for(const turn of g.turns){
        const lbl=names[turn.client];
        if(lbl&&chainTools.at(-1)!==lbl)chainTools.push(lbl);
      }
      const toolSummary=chainTools.join(' → ')+(g.turns.length>1?t('history.turnsCount',{n:g.turns.length}):'');
      const time=new Date(j.created).toLocaleString(localeTag(),{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
      main.append(element('div',[proj,toolSummary,time].filter(Boolean).join(' · '),'history-meta'));
      row.append(topRow,main);
      itemWrap.append(row);
      const canArchive=!g.turns.some(t=>active(t)||t.state==='unknown');
      if(canArchive){
        const archBtn=button('',async ev=>{
          ev.stopPropagation();
          if(busy)return;
          if(!await confirmAction(t('history.archiveConfirmTitle'),t('history.archiveConfirmBody')))return;
          try{
            busy=true;sync();
            let latestSnap=null;
            for(const turn of [...g.turns].reverse()){
              latestSnap=await request({action:'archive',id:turn.id});
            }
            busy=false;
            if(latestSnap)render(latestSnap);
            if(selected===g.id){
              selected=groups[0]?.id||'';
              drawThread(true);
            }
            if(el('historyModal').open)renderHistoryModal();
            showToast(t('history.archivedToast'));
            sync();
          }catch{
            busy=false;
            warn('归档未能完成，请稍后重试。');
            sync();
          }
        },'history-archive-btn');
        archBtn.setAttribute('aria-label',t('history.archiveLabel'));
        archBtn.title=t('history.archiveLabel');
        archBtn.append(svgIcon('icon-archive'));
        itemWrap.append(archBtn);
      }
      box.append(itemWrap);
    }
  }
}

/* ---------- Wide Modal 2: Archive (Craft Notes: 文件夹 / 常用网页 / 应用 / 设备) ---------- */
function archiveMeta(kind){
  const placeholders={
    folder:'/Users/...',
    web:'https://...',
    app:'ego-browser / obsidian',
    device:'local / ssh-dev-01'
  };
  return {
    title:t('archive.'+kind),
    sub:t('archive.'+kind+'.sub'),
    targetLabel:t('archive.'+kind+'.target'),
    placeholder:placeholders[kind]||''
  };
}

async function openArchiveModal(tab='folder',openEditor=false){
  trackUi('modal_open',{modal:'archive',tab});
  archiveTab=tab;
  hideNoteEditor();
  renderArchiveModal();
  if(openEditor)showNoteEditor();
  if(!el('archiveModal').open)el('archiveModal').showModal();
}

function showNoteEditor(item){
  editingNoteId=item?.id||'';
  const meta=archiveMeta(archiveTab);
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
  el('countWeb').textContent=String(byKind('web').length);
  if(el('countApp'))el('countApp').textContent=String(byKind('app').length);
  el('countDevice').textContent=String(byKind('device').length);
  for(const b of document.querySelectorAll('[data-archive-tab]')){
    b.classList.toggle('active',b.dataset.archiveTab===archiveTab);
  }
  const meta=archiveMeta(archiveTab);
  el('archiveSectionTitle').textContent=meta.title;
  el('archiveSectionSub').textContent=meta.sub;
  const allItems=byKind(archiveTab);
  const searchWrap=el('archiveSearchWrap');
  const searchInput=el('archiveSearch');
  if(searchWrap)searchWrap.hidden=allItems.length<=4;
  const term=allItems.length>4?(searchInput?.value||'').trim().toLowerCase():'';
  const items=term?allItems.filter(n=>(n.name+' '+n.target+' '+n.description).toLowerCase().includes(term)):allItems;
  const list=el('archiveList');
  list.replaceChildren();
  if(!items.length){
    const empty=element('div',null,'empty-state');
    empty.append(element('span',term
      ?t('archive.emptySearch')
      :archiveTab==='web'
        ?t('archive.emptyWeb')
        :t('archive.emptyKind',{kind:meta.title})));
    if(!term){
      empty.append(button(t('archive.addKind',{kind:meta.title}),()=>showNoteEditor(),'btn-soft'));
    }
    list.append(empty);
    return;
  }
  for(const item of items){
    const card=element('div',null,'note-card');
    const top=element('div',null,'note-top');
    const nameWrap=element('span',item.name,'note-name');
    if(item.kind==='folder'&&item.role==='root')nameWrap.append(element('span',t('archive.rootBadge'),'note-badge'));
    if(item.kind==='folder'&&item.repoName&&item.repoName.toLowerCase()!==item.name.toLowerCase())nameWrap.append(element('span','git: '+item.repoName,'note-badge'));
    if(item.kind==='folder'&&item.missing)nameWrap.append(element('span',t('archive.missingBadge'),'note-badge warn'));
    top.append(nameWrap);
    const actions=element('div',null,'note-actions');
    actions.append(
      button(t('archive.edit'),()=>showNoteEditor(item),'btn-ghost'),
      button(t('archive.delete'),async()=>{
        if(await confirmAction(`移除「${item.name}」？`,'只从档案移除说明，不会删除本机文件。')){
          await act({action:'notes',id:crypto.randomUUID(),op:'remove',note:{id:item.id}});
          renderArchiveModal();
        }
      },'btn-danger')
    );
    top.append(actions);
    card.append(top);
    if(item.target){
      if(item.kind==='web'){
        const link=button(item.target,async()=>{
          if(invoke)await invoke('open_external_url',{url:item.target}).catch(()=>{});
          else window.open(item.target,'_blank','noopener,noreferrer');
        },'note-link');
        link.title=item.target;
        card.append(link);
      }else if(item.kind==='folder'){
        const pathBtn=button(item.target,async()=>{
          try{
            await navigator.clipboard.writeText(item.target);
            showToast(t('archive.copiedPath'));
          }catch{ /* clipboard unavailable */ }
        },'note-path');
        pathBtn.title=item.target;
        pathBtn.style.textAlign='left';
        card.append(pathBtn);
      }else{
        card.append(element('div',item.target,'note-path'));
      }
    }
    if(item.description)card.append(element('p',item.description,'note-desc'));
    list.append(card);
  }
}

/* ---------- Wide Modal 3: Settings (AI 工具 / 任务分工 / 实验室) ---------- */
function buildCachedHostPreview(){
  return toolOrder().map(client=>({
    client,
    available:clients.includes(client),
    login:'unknown',
    quota:cachedQuotas[client]||null,
    modelCatalog:modelCatalogs.get(client)||[],
    cached:true
  }));
}

function quotaHasExpiredWindow(q){
  if(!q||typeof q!=='object')return false;
  const list=Array.isArray(q.windows)&&q.windows.length?q.windows:[q];
  const now=Date.now();
  for(const w of list){
    const raw=w?.resetsAt;
    if(raw==null||raw==='')continue;
    const ms=typeof raw==='number'?(raw>1e12?raw:raw*1000):Date.parse(raw);
    if(Number.isFinite(ms)&&ms<=now)return true;
  }
  return false;
}

async function refreshClientQuota(client,silent=false){
  if(isQuotaSpinning(client))return;
  manualRefreshing.add(client);
  if(el('settingsModal').open&&settingsTab==='tools')renderHostCards(health||buildCachedHostPreview(),lastInstall);
  try{
    const res=await request({action:'refreshQuota',client,force:true});
    if(res?.quota&&typeof res.quota.remainingPercent==='number'){
      cachedQuotas={...cachedQuotas,[client]:res.quota};
      const item=health?.find(h=>h.client===client);
      if(item){item.quota=res.quota;if(item.login==='unknown')item.login='ready';}
    }
    if(res?.refreshing){
      quotaRefreshing.add(client);
    }else{
      quotaRefreshing.delete(client);
      if(!silent&&res?.quota)showToast(`已刷新 ${names[client]} 额度`);
    }
  }catch{
    quotaRefreshing.delete(client);
    if(!silent)showToast(`刷新 ${names[client]} 额度失败`);
  }finally{
    manualRefreshing.delete(client);
  }
  if(el('settingsModal').open&&settingsTab==='tools')renderHostCards(health||buildCachedHostPreview(),lastInstall);
}

function makeQuotaRefreshBtn(client){
  const spinning=isQuotaSpinning(client);
  const btn=element('button',null,'quota-refresh'+(spinning?' spinning':''));
  btn.type='button';
  btn.disabled=spinning;
  btn.setAttribute('aria-label',spinning?t('tool.quotaRefreshing'):t('tool.quotaRefresh'));
  btn.dataset.tipTitle=spinning?t('tool.quotaRefreshing'):t('tool.quotaRefresh');
  btn.dataset.tipDesc=names[client];
  btn.append(svgIcon('icon-refresh'));
  btn.onclick=()=>refreshClientQuota(client);
  return btn;
}

async function refreshSystemPermissions(){
  if(!invoke)return;
  try{
    const next=await invoke('check_system_permissions');
    if(JSON.stringify(next)===JSON.stringify(systemPerms))return;
    systemPerms=next;
    renderSystemPermissions();
  }catch{ /* ignore when backend does not expose permission probe */ }
}

async function openSystemPermission(key,restartRequired){
  if(!invoke)return;
  trackUi('permission_open',{permissionId:key});
  try{
    await invoke('open_system_permission',{key});
    showToast(key==='accessibility'?t('perm.openedAccessibility'):restartRequired?t('perm.openedRestart'):t('perm.openedLive'));
  }catch{
    warn(t('perm.openFailed'));
  }
}

function renderSystemPermissions(){
  const banner=el('permBanner');
  const section=el('systemPermSection');
  if(banner){
    banner.hidden=!(settings?.labs.unrestrictedExec&&missingDiskAccess(systemPerms)&&!permBannerDismissed);
    banner.replaceChildren();
    if(!banner.hidden){
      const top=element('div',null,'perm-banner-top');
      const copy=element('div',null,'perm-banner-copy');
      copy.append(element('strong',t('perm.bannerTitle')),element('span',t('perm.bannerSub')));
      const actions=element('div',null,'perm-banner-actions');
      actions.append(
        button(t('perm.open'),()=>openSystemPermission('full_disk_access',true),'btn-primary'),
        button(t('perm.recheck'),()=>refreshSystemPermissions(),'btn-soft'),
        button(t('perm.dismiss'),()=>{permBannerDismissed=true;banner.hidden=true;},'btn-ghost')
      );
      top.append(copy,actions);
      banner.append(top);
    }
  }
  if(!section)return;
  if(!systemPerms||(!systemPerms.supported&&!systemPerms.note)){
    section.hidden=true;
    section.replaceChildren();
    return;
  }
  section.hidden=false;
  section.replaceChildren();
  const head=element('div',null,'perm-section-head');
  head.append(element('h3',t('perm.sectionTitle')));
  if(systemPerms.supported){
    head.append(button(t('perm.recheck'),()=>refreshSystemPermissions(),'btn-ghost'));
  }
  section.append(head);
  const noteText=systemPerms.platform==='macos'?t('perm.note.macos'):systemPerms.platform==='windows'?t('perm.note.windows'):systemPerms.note;
  if(noteText)section.append(element('p',noteText,'perm-section-note'));
  if(!systemPerms.items?.length)return;
  const list=element('div',null,'perm-list');
  const levelLabel={required:t('perm.level.required'),recommended:t('perm.level.recommended'),optional:t('perm.level.optional')};
  for(const item of systemPerms.items){
    const row=element('div',null,'perm-row');
    const info=element('div',null,'perm-row-info');
    const title=element('div',null,'perm-row-title');
    title.append(element('span',permName(item)));
    if(levelLabel[item.level])title.append(element('span',levelLabel[item.level],'note-badge'));
    info.append(title,element('div',permDesc(item),'perm-row-desc'));
    const actions=element('div',null,'perm-row-actions');
    const granted=item.granted===true;
    actions.append(element('span',granted?t('perm.granted'):item.granted===false?t('perm.missing'):t('perm.pending'),'perm-status '+(granted?'ok':'missing')));
    actions.append(button(granted?t('perm.view'):t('perm.open'),()=>openSystemPermission(item.id,item.restartRequired),granted?'btn-ghost':'btn-soft'));
    row.append(info,actions);
    list.append(row);
  }
  section.append(list);
}

function openSettingsModal(tab='tools'){
  trackUi('modal_open',{modal:'settings',tab});
  settingsTab=tab;
  openModelPicker='';
  hideRuleEditor();
  showSettingsError('');
  renderSettingsTabs();
  renderHostCards(health||buildCachedHostPreview(),lastInstall);
  renderSystemPermissions();
  renderRoutingPane();
  renderLabsPane();
  if(!el('settingsModal').open)el('settingsModal').showModal();
  diagnose(false);
  refreshSystemPermissions();
  for(const c of ['codex','agy']){
    if(clients.includes(c)&&quotaHasExpiredWindow(cachedQuotas[c])){
      refreshClientQuota(c,true);
    }
  }
}

function renderSettingsTabs(){
  for(const b of document.querySelectorAll('[data-settings-tab]')){
    b.classList.toggle('active',b.dataset.settingsTab===settingsTab);
  }
  const isTools=settingsTab==='tools';
  const isRouting=settingsTab==='routing';
  const isLabs=settingsTab==='labs';
  const capabilities=settingsTab==='capabilities';
  el('settingsCapabilitiesPane').hidden=!capabilities;
  if(capabilities)renderCapabilities(health||[]);
  el('settingsToolsPane').hidden=!isTools;
  el('settingsRoutingPane').hidden=!isRouting;
  el('settingsLabsPane').hidden=!isLabs;
  el('refreshHosts').hidden=!isTools&&!capabilities;
  el('addRuleBtn').hidden=!isRouting;
  el('settingsSectionTitle').textContent=t('settings.'+settingsTab);
  el('settingsSectionSub').textContent=t('settings.'+settingsTab+'Sub');
  const cfgHint=el('configPathHint');
  if(cfgHint){
    cfgHint.hidden=!configPath;
    if(configPath)cfgHint.textContent=configPath.replace(/^\/Users\/[^/]+/,'~');
  }
}

function renderLabsPane(){
  const labs=settings?.labs||{multiStep:true};
  el('labMultiStep').checked=labs.multiStep!==false;
  el('labAutoEvolve').checked=labs.learnPreferences===true;
  el('labFastExec').checked=labs.unrestrictedExec===true;
}

function showSettingsError(msg){
  const node=el('settingsError');
  if(!node)return;
  node.textContent=msg||'';
  node.hidden=!msg;
}

function formatReset(resetsAt){
  if(!resetsAt)return '';
  const ts=typeof resetsAt==='number'?(resetsAt<1e12?resetsAt*1000:resetsAt):Date.parse(resetsAt);
  if(!Number.isFinite(ts)||ts<=Date.now())return '';
  const d=new Date(ts),now=new Date();
  const sameDay=d.getFullYear()===now.getFullYear()&&d.getMonth()===now.getMonth()&&d.getDate()===now.getDate();
  const hm=d.toLocaleTimeString(localeTag(),{hour:'2-digit',minute:'2-digit',hour12:false});
  return sameDay?t('tool.resetToday',{hm}):t('tool.resetDate',{date:`${d.getMonth()+1}/${d.getDate()}`,hm});
}

function quotaWindowLabel(w){
  if(w?.window==='5h')return t('tool.quota5h');
  if(w?.window==='weekly')return t('tool.quotaWeekly');
  return w?.label||t('tool.quotaRemaining');
}

async function saveToolConfig(client,patch){
  if(!settings?.tools)return false;
  showSettingsError('');
  const nextTools={...settings.tools,[client]:{...settings.tools[client],...patch}};
  const ok=await act({action:'settings',id:crypto.randomUUID(),value:{tools:nextTools}});
  if(!ok){
    showSettingsError('保存工具配置失败，请检查模型选项或稍后重试。');
    if(health&&el('settingsModal').open)renderHostCards(health,lastInstall);
  }else if(health&&el('settingsModal').open){
    renderHostCards(health,lastInstall);
  }
  return ok;
}

async function moveToolOrder(client,delta){
  const list=[...toolOrder()];
  const idx=list.indexOf(client);
  const nextIdx=idx+delta;
  if(idx<0||nextIdx<0||nextIdx>=list.length)return;
  [list[idx],list[nextIdx]]=[list[nextIdx],list[idx]];
  const ok=await act({action:'settings',id:crypto.randomUUID(),value:{order:list}});
  if(ok&&health&&el('settingsModal').open)renderHostCards(health,lastInstall);
}

async function promoteToolFirst(client){
  const list=toolOrder().filter(c=>c!==client);
  list.unshift(client);
  const ok=await act({action:'settings',id:crypto.randomUUID(),value:{order:list}});
  if(ok){
    showToast(`已将 ${names[client]} 设为默认首选`);
    if(health&&el('settingsModal').open)renderHostCards(health,lastInstall);
  }
}

function hydrateCatalogs(hostsData){
  if(!Array.isArray(hostsData))return;
  for(const h of hostsData){
    if(Array.isArray(h?.modelCatalog)&&h.modelCatalog.length){
      modelCatalogs.set(h.client,h.modelCatalog);
    }
  }
}

async function ensureCatalogLoaded(client){
  if(modelCatalogs.has(client)||loadingModels.has(client))return;
  loadingModels.add(client);
  try{
    const res=await request({action:'models',client});
    const catalog=Array.isArray(res?.catalog)&&res.catalog.length
      ? res.catalog
      : (Array.isArray(res?.models)?res.models.map(id=>({id,label:id,sublabel:'',efforts:['low','medium','high','xhigh']})):[]);
    modelCatalogs.set(client,catalog);
    if(health&&el('settingsModal').open)renderHostCards(health,lastInstall);
  }catch{ /* keep current view */ }
  finally{loadingModels.delete(client);}
}

function resolveActiveModel(client,currentModelId){
  const catalog=modelCatalogs.get(client)||[];
  if(currentModelId){
    const hit=catalog.find(m=>m.id===currentModelId);
    if(hit)return hit;
    return {id:currentModelId,label:currentModelId,sublabel:'',efforts:['low','medium','high','xhigh']};
  }
  return catalog.find(m=>m.isDefault)||catalog[0]||null;
}

let recentStats;
function renderCapabilities(hostsData){
  const map=el('capabilityMap');
  const hosts=toolOrder().map(client=>hostsData.find(h=>h.client===client));
  const header=element('div',null,'cap-row cap-head');
  header.append(element('strong',t('cap.purpose')));
  toolOrder().forEach((client,i)=>{
    const host=hosts[i];
    const title=element('div',names[client]);
    title.append(element('small',t(!host||host.cached?'cap.unknown':!host.available?'cap.absent':
      settings?.tools?.[client]?.paused?'tool.paused':host.login==='missing'?'tool.needLogin':
      host.login==='ready'?'cap.logged':'cap.unknown')));
    header.append(title);
  });
  map.replaceChildren(header);
  for(const name of capabilityPlugins){
    const row=element('div',null,'cap-row');
    const description=element('div',t('cap.'+name));
    description.append(element('small',name));
    row.append(description);
    for(const host of hosts){
      const state=inventoryState(host,name);
      const cell=element('span',t('cap.'+state),'cap-'+state);
      const version=host?.plugins?.versions?.[name];
      if(version)cell.title=version;
      row.append(cell);
    }
    map.append(row);
  }
  const hooks=hosts.find(h=>h?.client==='codex')?.hooks;
  map.append(element('p',!hooks?t('cap.hooksUnknown'):hooks.untrustedCount?t('cap.hooks',{n:hooks.untrustedCount}):t('cap.hooksChecked'),'sub'));
  const runs=recentStats?.execution;
  const usage=runs?.measured&&Object.fromEntries(Object.entries(runs).map(([key,n])=>[key,n?.toLocaleString(localeTag())]));
  if(usage)usage.cache=t(!runs.cacheMeasured?'cap.cacheUnknown':runs.cacheMeasured<runs.runs?'cap.cachePartial':'cap.cache',usage);
  el('executionStats').textContent=runs?.runs||runs?.finished||runs?.interruptions?[
    (runs.runs||runs.interruptions)&&t('cap.runs',{...runs,decisions:recentStats.decisions}),
    runs.finished&&t('cap.tasks',{...runs,s:Math.ceil(runs.taskP90/1000)}),
    runs.p90!=null&&t('cap.latency',{s:Math.ceil(runs.p90/1000)}),
    runs.runs&&(usage?t('cap.usage',usage):t('cap.unmeasured'))
  ].filter(Boolean).join(' · '):t('cap.none');
  const effort=recentStats?.effort,report=el('effortStats');
  report.hidden=!effort?.turns;
  report.textContent=report.hidden?'':effort.knownMs===null?t('effort.missing',effort):
    t(effort.humanMs===null?'effort.partial':'effort.total',{...effort,minutes:effortMinutes(effort.knownMs)});
  el('acceptanceStats').textContent=recentStats?.tasks?t('cap.stats',recentStats):t('cap.empty');
}
function renderHostCards(hostsData,install){
  if(settingsTab==='capabilities')renderCapabilities(hostsData);
  hydrateCatalogs(hostsData);
  const container=el('hostCards');
  container.replaceChildren();
  const installing=install?.state==='busy';
  const order=toolOrder();
  const byClient=new Map(hostsData.map(h=>[h.client,h]));
  const orderedItems=order.map(c=>byClient.get(c)||{client:c,available:false,quota:null});

  orderedItems.forEach((item,index)=>{
    const {client,available,login,plugins,error,quota,hooks}=item;
    const cfg=settings?.tools?.[client]||{paused:false,model:'',effort:''};
    const cooldownUntil=settings?.cooldowns?.[client]||0;
    const inCooldown=cooldownUntil>Date.now();
    const card=element('div',null,'tool-card'+(cfg.paused?' paused':''));

    const top=element('div',null,'tool-top');
    top.append(element('span',names[client],'tool-name'));
    const statusText=!available?t('tool.notInstalled'):cfg.paused?t('tool.paused'):login==='missing'?t('tool.needLogin'):inCooldown?t('tool.cooldown'):login==='ready'?t('cap.logged'):t('cap.unknown');
    const chipCls=!available||cfg.paused?'':(login!=='ready'||inCooldown)?'warn':'ok';
    top.append(element('span',statusText,'status-chip '+chipCls));
    if(available&&!cfg.paused&&defaultPilot===client){
      top.append(element('span',t('tool.leadBadge'),'lead-badge'));
    }else if(available&&!cfg.paused&&login!=='missing'&&index>0){
      top.append(button(t('tool.setLead'),()=>promoteToolFirst(client),'promote-btn'));
    }

    const right=element('div',null,'tool-right');
    const orderBox=element('div',null,'order-btns');
    const upBtn=button('',()=>moveToolOrder(client,-1),'order-btn');
    upBtn.append(svgIcon('icon-up'));
    upBtn.title=t('tool.moveUp');upBtn.disabled=index===0;
    const downBtn=button('',()=>moveToolOrder(client,1),'order-btn');
    downBtn.append(svgIcon('icon-down'));
    downBtn.title=t('tool.moveDown');downBtn.disabled=index===orderedItems.length-1;
    orderBox.append(upBtn,downBtn);
    right.append(orderBox);

    if(available){
      const toggleLabel=element('label',null,'switch');
      toggleLabel.title=cfg.paused?t('tool.resume'):t('tool.pause');
      const input=document.createElement('input');
      input.type='checkbox';
      input.checked=!cfg.paused;
      input.onchange=async()=>{
        await saveToolConfig(client,{paused:!input.checked});
      };
      toggleLabel.append(input,element('i'));
      right.append(toggleLabel);
    }
    top.append(right);
    card.append(top);

    // 24-hour automatic cooldown banner with manual override.
    if(available&&inCooldown){
      const cd=element('div',null,'cooldown-bar');
      const until=new Date(cooldownUntil).toLocaleString(localeTag(),{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
      cd.append(
        element('span',t('tool.cooldownBanner',{until})),
        button(t('tool.recoverNow'),()=>act({action:'settings',id:crypto.randomUUID(),value:{clearCooldown:client}}),'btn-soft')
      );
      card.append(cd);
    }

    // Remaining quota windows (supports 5-hour + weekly windows for Codex Plus/Pro & Antigravity).
    if(available&&quota&&typeof quota.remainingPercent==='number'){
      const box=element('div',null,'quota-box');
      const content=element('div',null,'quota-content');
      const winList=Array.isArray(quota.windows)&&quota.windows.length
        ? quota.windows
        : [{label:t('tool.quotaRemaining'),remainingPercent:quota.remainingPercent,resetsAt:quota.resetsAt}];
      for(const w of winList){
        const qRow=element('div',null,'quota-row');
        const pct=w.remainingPercent;
        const bar=element('div',null,'quota-bar');
        const fill=element('div',null,'quota-fill'+(pct<=15?' low':pct<=40?' mid':''));
        fill.style.width=pct+'%';
        bar.append(fill);
        qRow.append(
          element('span',quotaWindowLabel(w),'quota-label'),
          bar,
          element('span',pct+'%','quota-text')
        );
        const resetText=formatReset(w.resetsAt);
        if(resetText)qRow.append(element('span',resetText,'quota-reset'));
        content.append(qRow);
      }
      if(Array.isArray(quota.extraGroups)&&quota.extraGroups.length){
        const extra=element('div',null,'quota-extra');
        for(const g of quota.extraGroups){
          const item=element('span');
          const summary=g.windows.map(w=>{
            const shortLbl=w.window==='5h'?'5h':w.window==='weekly'?'7d':w.label;
            const rt=w.remainingPercent<100?formatReset(w.resetsAt):'';
            return `${shortLbl} ${w.remainingPercent}%${rt?' ('+rt+')':''}`;
          }).join(' · ');
          item.append(element('strong',g.name+': '),document.createTextNode(summary));
          extra.append(item);
        }
        content.append(extra);
      }
      box.append(content);
      if(client==='codex'||client==='agy')box.append(makeQuotaRefreshBtn(client));
      card.append(box);
    }else if(available&&(client==='agy'||client==='codex')&&login!=='missing'){
      const qSync=element('div',null,'quota-row syncing');
      qSync.append(
        element('span',isQuotaSpinning(client)?t('tool.quotaSyncing'):t('tool.quotaUnavailable')),
        makeQuotaRefreshBtn(client)
      );
      card.append(qSync);
    }

    // Uninstalled -> One-click install; Installed but logged out -> One-click browser login.
    if(!available){
      const actBar=element('div',null,'tool-action-bar');
      if(invoke&&(client==='codex'||client==='claude')){
        const installBtn=button(t('tool.installOneClick',{name:names[client]}),async()=>{
          installBtn.disabled=true;installBtn.textContent=t('tool.installing');
          showSettingsError('');
          try{
            const res=await invoke('install_cli',{provider:client});
            if(res?.ok){
              showToast(`${names[client]} OK`);
              await diagnose(true);
            }else{
              showSettingsError(`${names[client]}: ${(res?.output||'check network / npm').slice(0,120)}`);
            }
          }catch(err){
            showSettingsError(typeof err==='string'?err:`Failed: ${names[client]}`);
          }finally{installBtn.disabled=false;installBtn.textContent=t('tool.installOneClick',{name:names[client]});}
        },'btn-primary');
        actBar.append(installBtn);
      }else{
        actBar.append(element('span',client==='agy'?'请先通过官方客户端安装 Antigravity CLI，完成后点「重新检测」。':`请先在本机安装 ${names[client]} CLI，完成后点「重新检测」。`,'sub'));
      }
      card.append(actBar);
      container.append(card);
      return;
    }

    if(login==='missing'){
      const loginBar=element('div',null,'tool-action-bar');
      const loginBtn=button(t('tool.loginBrowser',{name:names[client]}),async()=>{
        loginBtn.disabled=true;loginBtn.textContent=t('tool.openingBrowser');
        try{
          await request({action:'login',client});
          showToast(`${names[client]} login opened`);
          setTimeout(()=>diagnose(true),6000);
        }catch{
          showSettingsError(`无法启动 ${names[client]} 登录命令，请在终端手动登录。`);
        }finally{loginBtn.disabled=false;loginBtn.textContent=t('tool.loginBrowser',{name:names[client]});}
      },'btn-primary');
      loginBar.append(loginBtn);
      card.append(loginBar);
    }

    // Model & Model-Aware Reasoning Effort Controls (supported across Codex, Antigravity, and Claude)
    if(login!=='missing'){
      const catalog=modelCatalogs.get(client)||[];
      const activeModel=resolveActiveModel(client,cfg.model||'');
      const defaultModel=catalog.find(m=>m.isDefault)||catalog[0]||null;
      const isOpen=openModelPicker===client;

      const stack=element('div',null,'tool-config-stack');

      // Row 1: Sleek Custom Model Picker
      const modelRow=element('div',null,'config-row');
      modelRow.append(element('span',t('tool.defaultModel'),'config-label'));
      const picker=element('div',null,'model-picker'+(isOpen?' open':'')+(index===orderedItems.length-1?' upward':''));
      picker.dataset.pickerClient=client;

      const trigger=button('',e=>{
        e.stopPropagation();
        if(openModelPicker===client){
          openModelPicker='';
          renderHostCards(health,lastInstall);
          return;
        }
        openModelPicker=client;
        renderHostCards(health,lastInstall);
        if(!modelCatalogs.has(client))ensureCatalogLoaded(client);
      },'model-trigger');
      trigger.setAttribute('aria-expanded',String(isOpen));
      trigger.setAttribute('aria-haspopup','listbox');

      if(cfg.model){
        const chosen=catalog.find(m=>m.id===cfg.model);
        trigger.append(element('span',chosen?.label||cfg.model,'model-trigger-name'));
        if(chosen?.sublabel)trigger.append(element('span',chosen.sublabel,'model-trigger-tag'));
      }else if(defaultModel){
        trigger.append(element('span',defaultModel.label,'model-trigger-name'));
        const defTag=defaultModel.sublabel&&defaultModel.sublabel!=='默认'
          ? `${t('tool.defaultTag')} · ${defaultModel.sublabel}`
          : t('tool.defaultTag');
        trigger.append(element('span',defTag,'model-trigger-tag'));
      }else{
        trigger.append(element('span',t('tool.defaultModel'),'model-trigger-name'));
        if(client==='agy')trigger.append(element('span',t('tool.syncing'),'model-trigger-tag'));
      }
      const chev=svgIcon('icon-chevron');
      chev.classList.add('model-trigger-chevron');
      trigger.append(chev);
      picker.append(trigger);

      if(isOpen){
        const pop=element('div',null,'model-popover');
        pop.setAttribute('role','listbox');
        pop.onclick=e=>e.stopPropagation();

        const pickModel=async(nextModelId)=>{
          openModelPicker='';
          // Picking the CLI's default model stores '' so it stays cleanly aligned with the default.
          const storedId=defaultModel&&nextModelId===defaultModel.id?'':nextModelId;
          const nextModel=resolveActiveModel(client,storedId);
          const nextEfforts=Array.isArray(nextModel?.efforts)?nextModel.efforts:[];
          const patch={model:storedId};
          if(cfg.effort&&!nextEfforts.includes(cfg.effort))patch.effort='';
          await saveToolConfig(client,patch);
        };

        if(!catalog.length){
          pop.append(element('div',loadingModels.has(client)||client==='agy'?t('tool.syncing'):'—','model-opt-sub'));
        }else{
          for(const m of catalog){
            const isSelected=cfg.model?cfg.model===m.id:(defaultModel?.id===m.id);
            const opt=button('',()=>pickModel(m.id),'model-opt'+(isSelected?' selected':''));
            opt.setAttribute('role','option');
            const main=element('div',null,'model-opt-main');
            const topLine=element('div',null,'model-opt-top');
            topLine.append(element('span',m.label||m.id,'model-opt-title'));
            const tagText=m.isDefault&&m.sublabel&&m.sublabel!=='默认'
              ? `${t('tool.defaultTag')} · ${m.sublabel}`
              : (m.sublabel||(m.isDefault?t('tool.defaultTag'):''));
            if(tagText)topLine.append(element('span',tagText,'model-opt-tag'));
            main.append(topLine);
            const subParts=[];
            if(m.description)subParts.push(m.description);
            else if(Array.isArray(m.efforts)&&m.efforts.length){
              subParts.push(t('tool.effort')+': '+m.efforts.map(e=>effortLabel(e)).join(' / '));
            }
            if(subParts.length)main.append(element('span',subParts.join(' · '),'model-opt-sub'));
            const chk=svgIcon('icon-check');chk.classList.add('model-check');
            opt.append(main,chk);
            pop.append(opt);
          }
        }
        picker.append(pop);
        requestAnimationFrame(()=>{if(pop.isConnected)pop.scrollIntoView({block:'nearest'});});
      }
      modelRow.append(picker);
      stack.append(modelRow);

      // Row 2: Model-Aware Segmented Reasoning Effort Control
      const efforts=Array.isArray(activeModel?.efforts)?activeModel.efforts:[];
      const effortRow=element('div',null,'config-row');
      effortRow.append(element('span',t('tool.effort'),'config-label'));
      if(efforts.length){
        const seg=element('div',null,'effort-seg');
        const activeEff=efforts.includes(cfg.effort)?cfg.effort:'';
        const defLabel=activeModel?.defaultEffort?t('tool.effortDefaultVal',{val:effortLabel(activeModel.defaultEffort)}):t('tool.effortDefault');
        seg.append(button(defLabel,()=>saveToolConfig(client,{effort:''}),'effort-pill'+(!activeEff?' active':'')));
        for(const lvl of efforts){
          seg.append(button(effortLabel(lvl),()=>saveToolConfig(client,{effort:lvl}),'effort-pill'+(activeEff===lvl?' active':'')));
        }
        effortRow.append(seg);
      }else if(!catalog.length&&client==='agy'){
        effortRow.append(element('span',t('tool.effortSyncing'),'effort-note'));
      }else{
        effortRow.append(element('span',activeModel?.effortNote||t('tool.effortUnsupported'),'effort-note'));
      }
      stack.append(effortRow);
      card.append(stack);
    }

    // Collapsible Craft plugins status
    const details=element('details',null,'plugin-box');
    const summaryLine=element('summary');
    const pluginStatus=error?t('tool.pluginsFailed'):plugins?.enabled?t('tool.pluginsEnabled',{n:plugins.enabled.length}):t('tool.pluginsUnknown');
    summaryLine.append(element('span',pluginStatus));
    const sumRight=element('span',null,'plugin-summary-right');
    if(plugins?.missing?.length)sumRight.append(element('span',t('tool.pluginsMissing',{n:plugins.missing.length}),'status-chip warn'));
    else if(plugins?.enabled?.length===6)sumRight.append(element('span',t('tool.pluginsComplete'),'status-chip ok'));
    const pChev=svgIcon('icon-chevron');pChev.classList.add('plugin-chevron');
    sumRight.append(pChev);
    summaryLine.append(sumRight);
    details.append(summaryLine);
    if(plugins){
      const grid=element('div',null,'plugin-list');
      for(const [name,ver] of Object.entries(plugins.versions||{})){
        grid.append(element('div',`${name} · ${ver}${plugins.disabled?.includes(name)?' ('+t('routing.disabled')+')':''}`,'plugin-item'));
      }
      for(const miss of plugins.missing||[]){
        grid.append(element('div',`${miss} · ${t('tool.notInstalled')}`,'plugin-item'));
      }
      details.append(grid);
      const foot=element('div',null,'plugin-foot');
      if(client==='codex'&&hooks?.untrustedCount){
        foot.append(element('small',t('cap.hooks',{n:hooks.untrustedCount})));
      }else foot.append(element('span'));
      if(plugins.missing?.length&&!installing){
        foot.append(button(t('tool.pluginsInstall',{n:plugins.missing.length}),async()=>{
          if(!await confirmAction(`${names[client]}`,plugins.missing.join(', ')))return;
          try{await request({action:'install',client,names:plugins.missing,confirm:true});await diagnose(true);}
          catch{showSettingsError('插件安装未确认，请检查网络与客户端。');}
        },'btn-soft'));
      }
      details.append(foot);
    }
    if(install?.client===client){
      details.open=true;
      details.append(element('p',installing?'正在安装插件…':install.state==='ready'?'已安装完成。':'安装未确认，请重试。','sub'));
    }
    card.append(details);
    container.append(card);
  });
}

function renderScenePresets(){
  const strip=el('scenePresets');
  if(!strip)return;
  strip.replaceChildren();
  const cur=el('ruleScenario').value.trim();
  for(const label of SCENE_PRESETS){
    strip.append(button(label,()=>{
      el('ruleScenario').value=label;
      renderScenePresets();
      el('ruleScenario').focus();
    },'quick-chip'+(cur===label?' active':'')));
  }
}

function modelLabelFor(client,modelId){
  if(!modelId)return '';
  const hit=(modelCatalogs.get(client)||[]).find(m=>m.id===modelId);
  return hit?.label||modelId;
}

function renderStepEditor(){
  const box=el('ruleSteps');
  box.replaceChildren();
  const multiAllowed=settings?.labs?.multiStep!==false;
  el('addStepBtn').hidden=!multiAllowed||draftSteps.length>=3;
  const ordered=toolOrder();

  draftSteps.forEach((step,idx)=>{
    if(idx>0){
      box.append(element('div',t('routing.stepConnector'),'step-connector'));
    }
    const card=element('div',null,'step-card');
    const head=element('div',null,'step-card-head');
    head.append(element('span',t('routing.stepBadge',{n:idx+1}),'step-badge'));
    head.append(toolPillGroup(ordered,step.client,c=>{
      if(draftSteps[idx].client===c)return;
      draftSteps[idx].client=c;
      draftSteps[idx].model='';
      draftSteps[idx].effort='';
      openStepPicker=-1;
      if(!modelCatalogs.has(c))ensureCatalogLoaded(c);
      renderStepEditor();
    }));
    if(draftSteps.length>1){
      head.append(button(t('routing.removeStep'),()=>{
        draftSteps.splice(idx,1);
        openStepPicker=-1;
        renderStepEditor();
      },'step-remove'));
    }
    card.append(head);

    const actionInput=document.createElement('input');
    actionInput.maxLength=80;
    actionInput.placeholder=idx===0?'这一步做什么（可选，如：起草方案、编写代码）':'接力做什么（如：评审并修改、补充单测）';
    actionInput.value=step.action||'';
    actionInput.oninput=()=>{draftSteps[idx].action=actionInput.value;};
    card.append(actionInput);

    const chips=element('div',null,'chip-strip');
    for(const actLabel of ACTION_PRESETS){
      chips.append(button(actLabel,()=>{
        draftSteps[idx].action=actLabel;
        actionInput.value=actLabel;
      },'quick-chip'));
    }
    card.append(chips);

    // Per-step optional Model & Model-Aware Thinking Effort override
    const client=step.client;
    const catalog=modelCatalogs.get(client)||[];
    const toolDefaultId=settings?.tools?.[client]?.model||'';
    const inheritedModel=resolveActiveModel(client,toolDefaultId);
    const activeModel=step.model?resolveActiveModel(client,step.model):inheritedModel;
    const isOpen=openStepPicker===idx;

    const cfgBox=element('div',null,'step-config');
    const mRow=element('div',null,'config-row');
    mRow.append(element('span',t('routing.modelLabel'),'config-label'));
    const picker=element('div',null,'model-picker'+(isOpen?' open':''));
    const trigger=button('',e=>{
      e.stopPropagation();
      openStepPicker=openStepPicker===idx?-1:idx;
      renderStepEditor();
      if(openStepPicker===idx&&!modelCatalogs.has(client))ensureCatalogLoaded(client);
    },'model-trigger');
    if(step.model){
      const chosen=catalog.find(m=>m.id===step.model);
      trigger.append(element('span',chosen?.label||step.model,'model-trigger-name'));
      if(chosen?.sublabel)trigger.append(element('span',chosen.sublabel,'model-trigger-tag'));
    }else{
      trigger.append(element('span',inheritedModel?inheritedModel.label:t('routing.followTool'),'model-trigger-name'));
      trigger.append(element('span',t('routing.followTool'),'model-trigger-tag'));
    }
    const chev=svgIcon('icon-chevron');
    chev.classList.add('model-trigger-chevron');
    trigger.append(chev);
    picker.append(trigger);

    if(isOpen){
      const pop=element('div',null,'model-popover');
      pop.setAttribute('role','listbox');
      pop.onclick=e=>e.stopPropagation();
      const choose=nextId=>{
        draftSteps[idx].model=nextId;
        const nextModel=nextId?resolveActiveModel(client,nextId):inheritedModel;
        const nextEffs=Array.isArray(nextModel?.efforts)?nextModel.efforts:[];
        if(draftSteps[idx].effort&&!nextEffs.includes(draftSteps[idx].effort))draftSteps[idx].effort='';
        openStepPicker=-1;
        renderStepEditor();
      };
      const inheritOpt=button('',()=>choose(''),'model-opt'+(!step.model?' selected':''));
      const iMain=element('div',null,'model-opt-main');
      const iTop=element('div',null,'model-opt-top');
      iTop.append(element('span','跟随工具配置','model-opt-title'));
      if(inheritedModel)iTop.append(element('span',inheritedModel.label,'model-opt-tag'));
      iMain.append(iTop,element('span',`使用「AI 工具」里为 ${names[client]} 设定的默认模型`,'model-opt-sub'));
      const iChk=svgIcon('icon-check');iChk.classList.add('model-check');
      inheritOpt.append(iMain,iChk);
      pop.append(inheritOpt);

      for(const m of catalog){
        const opt=button('',()=>choose(m.id),'model-opt'+(step.model===m.id?' selected':''));
        const main=element('div',null,'model-opt-main');
        const topLine=element('div',null,'model-opt-top');
        topLine.append(element('span',m.label||m.id,'model-opt-title'));
        if(m.sublabel)topLine.append(element('span',m.sublabel,'model-opt-tag'));
        main.append(topLine);
        if(m.description)main.append(element('span',m.description,'model-opt-sub'));
        const chk=svgIcon('icon-check');chk.classList.add('model-check');
        opt.append(main,chk);
        pop.append(opt);
      }
      picker.append(pop);
      requestAnimationFrame(()=>{if(pop.isConnected)pop.scrollIntoView({block:'nearest'});});
    }
    mRow.append(picker);
    cfgBox.append(mRow);

    const efforts=Array.isArray(activeModel?.efforts)?activeModel.efforts:[];
    const eRow=element('div',null,'config-row');
    eRow.append(element('span',t('tool.effort'),'config-label'));
    if(efforts.length){
      const seg=element('div',null,'effort-seg');
      const activeEff=efforts.includes(step.effort)?step.effort:'';
      seg.append(button(t('tool.effortFollow'),()=>{draftSteps[idx].effort='';renderStepEditor();},'effort-pill'+(!activeEff?' active':'')));
      for(const lvl of efforts){
        seg.append(button(effortLabel(lvl),()=>{draftSteps[idx].effort=lvl;renderStepEditor();},'effort-pill'+(activeEff===lvl?' active':'')));
      }
      eRow.append(seg);
    }else if(!catalog.length&&client==='agy'){
      eRow.append(element('span',t('tool.effortSyncing'),'effort-note'));
    }else{
      eRow.append(element('span',activeModel?.effortNote||t('tool.effortUnsupported'),'effort-note'));
    }
    cfgBox.append(eRow);
    card.append(cfgBox);
    box.append(card);
  });
}

function showRuleEditor(rule){
  editingRuleId=rule?.id||'';
  openStepPicker=-1;
  el('ruleEditorTitle').textContent=rule?t('routing.editorEdit'):t('routing.editorNew');
  el('ruleScenario').value=rule?.scenario||'';
  el('ruleNote').value=rule?.note||'';
  draftSteps=rule?.steps?.length
    ? rule.steps.map(s=>({client:s.client,action:s.action||'',model:s.model||'',effort:s.effort||''}))
    : [{client:rule?.client||defaultPilot||toolOrder()[0]||'codex',action:'',model:'',effort:''}];
  renderScenePresets();
  renderStepEditor();
  el('ruleError').textContent='';
  el('ruleEditor').hidden=false;
  el('ruleScenario').focus();
}
function hideRuleEditor(){
  editingRuleId='';
  openStepPicker=-1;
  draftSteps=[];
  el('ruleEditor').hidden=true;
  el('ruleError').textContent='';
}

async function moveRoutingOrder(ruleId,delta){
  const ids=routingRules.map(r=>r.id);
  const idx=ids.indexOf(ruleId);
  const nextIdx=idx+delta;
  if(idx<0||nextIdx<0||nextIdx>=ids.length)return;
  [ids[idx],ids[nextIdx]]=[ids[nextIdx],ids[idx]];
  await act({action:'routing',id:crypto.randomUUID(),op:'reorder',rule:{ids}});
}

function buildRecommendedPresets(){
  const avail=availableActiveClients();
  const pick=(preferred,fallback)=>avail.includes(preferred)?preferred:(avail[fallback]||avail[0]||'codex');
  const multi=settings?.labs?.multiStep!==false&&avail.length>=2;
  const presets=[
    {
      scenario:'写方案',
      desc:multi?'先用 Antigravity 发散起草，再用 Codex 挑刺评审并直接改好。':'优先交给最擅长的工具起草结构化方案。',
      steps:multi
        ? [{client:pick('agy',0),action:'起草方案'},{client:pick('codex',1),action:'评审并修改'}]
        : [{client:pick('agy',0),action:'起草方案'}]
    },
    {
      scenario:'代码开发',
      desc:'改代码、跑测试、修编译错误统一交给主编码工具。',
      steps:[{client:pick('codex',0),action:'编写并验证'}]
    },
    {
      scenario:'代码评审',
      desc:'换一个不同视角的工具只读审查风险、边界和遗漏。',
      steps:[{client:pick('claude',avail.length-1),action:'深度审查'}]
    }
  ];
  const existing=new Set(routingRules.map(r=>r.scenario.trim().toLowerCase()));
  return presets.filter(p=>!existing.has(p.scenario.toLowerCase()));
}

function renderFlowTrack(steps){
  const track=element('div',null,'flow-track');
  steps.forEach((s,idx)=>{
    if(idx>0){
      const arr=svgIcon('icon-arrow');
      arr.classList.add('flow-arrow');
      track.append(arr);
    }
    const node=element('div',null,'flow-node');
    if(steps.length>1)node.append(element('span',String(idx+1),'flow-num'));
    node.append(element('strong',names[s.client]||'自动'));
    const specParts=[modelLabelFor(s.client,s.model),s.effort?effortLabel(s.effort):''].filter(Boolean);
    if(specParts.length)node.append(element('span',specParts.join(' · '),'flow-meta'));
    if(s.action)node.append(element('span',s.action));
    track.append(node);
  });
  return track;
}

function renderRoutingPane(){
  if(!settings)return;
  const list=el('ruleList');
  list.replaceChildren();
  if(!routingRules.length){
    const empty=element('div',null,'empty-state');
    empty.append(
      element('span',t('routing.empty1')),
      element('span',t('routing.empty2'))
    );
    list.append(empty);
  }else{
    routingRules.forEach((rule,index)=>{
      const card=element('div',null,'rule-card'+(rule.active?'':' inactive'));
      const head=element('div',null,'rule-head');
      head.append(element('span',rule.scenario,'rule-title'));
      if(!rule.active)head.append(element('span',t('routing.disabled'),'status-chip'));
      const actions=element('div',null,'rule-actions');
      if(routingRules.length>1){
        const orderBox=element('div',null,'order-btns');
        const upBtn=button('',()=>moveRoutingOrder(rule.id,-1),'order-btn');
        upBtn.append(svgIcon('icon-up'));
        upBtn.title=t('tool.moveUp');upBtn.disabled=index===0;
        const downBtn=button('',()=>moveRoutingOrder(rule.id,1),'order-btn');
        downBtn.append(svgIcon('icon-down'));
        downBtn.title=t('tool.moveDown');downBtn.disabled=index===routingRules.length-1;
        orderBox.append(upBtn,downBtn);
        actions.append(orderBox);
      }
      const toggleLabel=element('label',null,'switch');
      toggleLabel.title=rule.active?t('tool.pause'):t('tool.resume');
      const chk=document.createElement('input');
      chk.type='checkbox';chk.checked=!!rule.active;
      chk.onchange=()=>act({action:'routing',id:crypto.randomUUID(),op:'toggle',rule:{id:rule.id}});
      toggleLabel.append(chk,element('i'));
      actions.append(
        button(t('archive.edit'),()=>showRuleEditor(rule),'btn-ghost'),
        button(t('archive.delete'),async()=>{
          if(await confirmAction(`删除「${rule.scenario}」分工？`,'删除后该场景恢复按「AI 工具」顺序自动分配。')){
            await act({action:'routing',id:crypto.randomUUID(),op:'remove',rule:{id:rule.id}});
            showToast(`已删除「${rule.scenario}」分工`);
          }
        },'btn-danger'),
        toggleLabel
      );
      head.append(actions);
      card.append(head);

      const steps=rule.steps?.length?rule.steps:[{client:rule.client,action:''}];
      card.append(renderFlowTrack(steps));
      if(rule.note)card.append(element('p',rule.note,'rule-note'));
      list.append(card);
    });
  }

  const presetWrap=el('routingPresets');
  presetWrap.replaceChildren();
  const presets=buildRecommendedPresets();
  if(!presets.length)return;
  const pHead=element('div',null,'preset-head');
  pHead.append(element('h3',t('routing.presetsTitle')),element('span',t('routing.presetsSub')));
  const grid=element('div',null,'preset-grid');
  for(const preset of presets){
    const card=button('',async()=>{
      const ok=await act({
        action:'routing',id:crypto.randomUUID(),op:'upsert',
        rule:{scenario:preset.scenario,client:preset.steps[0].client,steps:preset.steps,note:'',active:true}
      });
      if(ok){
        showToast(preset.scenario);
        renderRoutingPane();
      }
    },'preset-card');
    const top=element('div',null,'preset-card-top');
    top.append(element('strong',preset.scenario),element('span',t('routing.enablePreset'),'preset-add'));
    card.append(top,renderFlowTrack(preset.steps),element('p',preset.desc,'preset-desc'));
    grid.append(card);
  }
  presetWrap.append(pHead,grid);
}

/* ---------- Network / Polling / Background Notifications ---------- */
async function diagnose(force=false){
  if(diagnosing)return;
  diagnosing=true;el('refreshHosts').disabled=true;
  try{
    const {hosts:hostsData,install}=await request({action:'hosts',force});
    lastQuotaAutoRefresh=Date.now();
    health=hostsData;lastInstall=install;
    hydrateCatalogs(hostsData);
    if(el('settingsModal').open)renderHostCards(hostsData,install);
    if(install?.state==='busy')setTimeout(()=>diagnose(true),2500);
    updateHealth();
  }catch{
    health=null;renderCapabilities([]);
    if(el('settingsModal').open)el('hostCards').textContent='检测失败，请点击「重新检测」。';
  }finally{diagnosing=false;el('refreshHosts').disabled=false;}
}

function updateHealth(){
  const issue=!online||!clients.length||health?.some(h=>h.available&&(h.error||h.login!=='ready'||h.hooks?.untrustedCount));
  el('healthDot').hidden=!issue;
}

function maybeNotify(nextJobs){
  if(!invoke)return;
  const inBackground=document.hidden||!document.hasFocus();
  for(const j of nextJobs){
    if(j.restored||j.superseded||j.quiet)continue;
    const key=statusKey(j);
    const prevKey=notifiedStates.get(j.id);
    if(prevKey===key)continue;
    notifiedStates.set(j.id,key);
    if(!inBackground||!prevKey&&!attention(j))continue;
    if(attention(j))invoke('notify',{title:'Craft · '+labelFor(key),body:j.title}).catch(()=>{});
    else if(j.state==='failed'||j.pendingFollowup&&!active(j))invoke('notify',{title:t('work.stalled'),body:j.title}).catch(()=>{});
  }
}

function renderRoutines(items){
  const box=el('routines');
  box.hidden=!items.length;
  if(box.hidden)return;
  box.querySelector('summary').textContent=t('routine.count',{n:items.length});
  const list=box.querySelector('div');
  list.replaceChildren();
  for(const item of items){
    const row=element('div',null,'routine-row');
    const desc=element('div',item.text);
    const status=item.running?t('routine.running'):item.paused?t('routine.paused'):
      item.next?new Date(item.next).toLocaleString(localeTag()):t('routine.commit');
    const where=projects.find(p=>p.path===item.root)?.name||item.root;
    desc.append(element('small',[where,t('mode.'+item.permission),status,item.reason].filter(Boolean).join(' · ')));
    row.append(desc);
    const control=op=>button(t('routine.'+op),()=>act({action:'routine',id:crypto.randomUUID(),op,key:item.id}));
    if(!item.running)row.append(control('run'));
    row.append(control(item.paused?'resume':'pause'),control('remove'));
    list.append(row);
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
  const previous=projects;
  projects=data.projects||[];
  if(directCraft()&&(previous.length!==projects.length||projects.some((p,i)=>p.locked!==previous[i].locked||p.path!==previous[i].path))){
    const index=el('craftProject').selectedIndex;
    const sameFolder=projects[index]?.path===previous[index]?.path;
    craftProjects(sameFolder?index:-1);
    if(!sameFolder||projects[index]?.locked){
      probeVersion++;
      craftHealth={ready:false,reason:'directory'};
    }
  }
  renderRoutines(data.routines||[]);
  const labsChanged=settings?.labs.unrestrictedExec!==data.settings.labs.unrestrictedExec;
  settings=data.settings;
  if(labsChanged){
    permBannerDismissed=false;
    renderSystemPermissions();
  }
  clients=data.clients||[];
  defaultPilot=data.defaultPilot||'';
  if(typeof data.homeDir==='string')homeDir=data.homeDir;
  if(typeof data.configPath==='string')configPath=data.configPath;
  notes=data.notes||[];
  recentStats=data.stats;
  routingRules=data.routing?.rules||[];
  if(Array.isArray(data.quotaRefreshing)){
    quotaRefreshing=new Set(data.quotaRefreshing);
  }
  if(data.quotas&&typeof data.quotas==='object'){
    cachedQuotas={...cachedQuotas,...data.quotas};
    if(Array.isArray(health)){
      for(const h of health){
        const q=data.quotas[h.client];
        if(q&&typeof q.remainingPercent==='number'){
          h.quota=q;

        }
      }
    }
  }
  if(data.modelCatalogs&&typeof data.modelCatalogs==='object'){
    for(const [client,cat] of Object.entries(data.modelCatalogs)){
      if(Array.isArray(cat)&&cat.length){
        modelCatalogs.set(client,cat);
        const h=health?.find(x=>x.client===client);
        if(h)h.modelCatalog=cat;
      }
    }
  }

  for(const [key,submission] of uncertain){
    if(!jobs.some(j=>j.id===submission.id))continue;
    uncertain.delete(key);
    if(submission.history){
      const field=el('historyPrompt');
      if(field.dataset.taskId===key&&field.value.trim()===submission.text)field.value='';
      if(historyDrafts.get(key)?.trim()===submission.text)historyDrafts.delete(key);
      if(key===selected)showToast('已确认接收，无需重发。');
      continue;
    }
    drafts.delete(key);
    if(key===selected&&prompt.value.trim()===submission.text){
      if(submission.sessionId===el('craftSession').value.trim())el('craftSession').value='';
      resetDraft();warn('已确认接收，无需重发。');
    }
  }
  let threadSwitched=false;
  if(selected&&!current()&&!prompt.value&&!busy){
    if(el('historyModal')?.open){
      selected=groups[0]?.id||'';
      threadSwitched=true;
    }else{
      openWork('',false);
    }
  }
  drawThread(threadSwitched);
  sync();
  if(el('historyModal').open)renderHistoryModal();
  if(el('archiveModal').open)renderArchiveModal();
  if(el('settingsModal').open){
    if(health)renderHostCards(health,lastInstall);
    renderRoutingPane();
    if(!el('ruleEditor').hidden&&openStepPicker===-1)renderStepEditor();
    renderLabsPane();
  }
}

async function act(body,preserveDraft=false){
  if(busy)return false;
  const draftKey=selected;
  busy=true;sync();
  try{
    if((body.action==='submit'||body.action==='followup')&&body.client!=='craft'){
      body.automatic=true;
      body.allow=settings.labs.unrestrictedExec;
      const source=jobs.find(j=>j.id===(body.parent||body.handoffFrom));
      if(body.permission==='ask'&&consequential(body.text,source?.riskOrigin)){
        const dir=projects[body.project??source?.project];
        if(!await confirmAction(t('mode.risk'),[jobs.find(j=>j.id===source?.riskOrigin)?.title,body.text,dir?.path,...body.extraDirs||[]].filter(Boolean).join('\n')))return false;
        body.confirmedRisk=true;
      }
    }
    const data=await request(body);
    render(data);warn('');
    if(body.action==='submit'){
      if(!preserveDraft)drafts.delete(selected);
      const createdJob=jobs.find(j=>j.id===body.id);
      if(selected)selected=createdJob?.task||body.id;
      else if(createdJob){
        const proj=projects[createdJob.project];
        const extraCount=createdJob.extraDirs?.length||0;
        const where=proj&&!proj.inbox
          ?(extraCount?`在「${proj.name}」等 ${extraCount+1} 个目录中`:`在「${proj.name}」中`)
          :'';
        showToast(createdJob.client==='craft'?t('craft.sent'):`已交给 ${names[createdJob.client]||'AI'} ${where}处理`);
      }
      if(!preserveDraft){resetDraft();showHomeState();prompt.focus();}
      drawThread(true);
    }
    return true;
  }catch(error){
    if(body.action==='effort')return false; // The editor keeps the value and shows the error in place.
    if(body.action==='settings'&&body.value.labs){
      showToast(t('settings.saveAccessFailed'));
      return false;
    }
    if(body.action==='routine'){
      warn(body.op==='create'?t('routine.scope'):t('work.stalled'));
      return false;
    }
    if(error.status===409){
      if(body.client==='craft'&&body.parent)el('craftHistoryError').dataset.turn=body.parent;
      else if(body.client==='craft'){
        let owned=false;
        try{owned=JSON.parse(error.body).errorCode==='craft_owned';}catch{ /* No structured response. */ }
        warn(t(owned?'craft.owned':'craft.rejected'));
      }else warn('未能完成操作，请核对工作目录、权限和任务状态。');
      return false;
    }
    if(body.action==='submit'){
      if(jobs.some(j=>j.id===body.id)){
        if(!preserveDraft){drafts.delete(selected);resetDraft();}
        warn('已确认接收，无需重发。');return true;
      }
      uncertain.set(draftKey,{...body,history:preserveDraft});
    }
    warn('操作未确认，请先在历史中核对。不会自动重发。');
    return false;
  }finally{
    busy=false;
    if(selected&&!current()&&!prompt.value){
      if(el('historyModal')?.open){
        selected=groups[0]?.id||'';
        drawThread(true);
      }else{
        openWork('',false);
      }
    }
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
    choice='';anchor=null;
    if(selected&&!current()){openWork('');return;}
  }else if(!anchor)bindDraft();
  sync();
};
prompt.onkeydown=e=>{
  if(e.key==='Enter'&&(e.metaKey||e.ctrlKey)&&!e.isComposing){e.preventDefault();el('composer').requestSubmit();}
};

el('home').onclick=el('quick').onclick=quick;
if(el('configPathHint')){
  el('configPathHint').onclick=async()=>{
    if(!configPath)return;
    try{await navigator.clipboard.writeText(configPath);showToast('已复制配置文件路径');}catch{ /* ignore */ }
  };
}
if(invoke){
  const isMac=/mac/i.test(navigator.platform);
  const controls=el(isMac?'winControlsMac':'winControlsWin');
  if(controls)controls.hidden=false;
  for(const btn of document.querySelectorAll('[data-win]')){
    btn.onclick=e=>{
      const kind=btn.dataset.win;
      if(kind==='max'){
        const cmd=isMac&&!e.altKey?'window_toggle_fullscreen':'window_toggle_maximize';
        invoke(cmd).catch(()=>{});
        return;
      }
      const actMap={min:'window_minimize',close:'window_close'};
      if(actMap[kind])invoke(actMap[kind]).catch(()=>{});
    };
  }
  const bar=el('titlebar');
  if(bar){
    bar.addEventListener('mousedown',e=>{
      if(e.button!==0||e.target.closest('button,a,input,select'))return;
      invoke('window_start_dragging').catch(()=>{});
    });
    bar.addEventListener('dblclick',e=>{
      if(e.target.closest('button,a,input,select'))return;
      invoke('window_toggle_maximize').catch(()=>{});
    });
  }
}

el('openCraft').onclick=()=>{
  el('settingsModal').close();
  if(!directCraft())el('craftToggle').click();
  prompt.focus();
};
el('historyBtn').onclick=()=>openHistoryModal();
el('archiveBtn').onclick=()=>openArchiveModal('folder');
el('settingsBtn').onclick=()=>openSettingsModal('tools');

for(const btn of document.querySelectorAll('[data-close]')){
  btn.onclick=()=>el(btn.dataset.close).close();
}
for(const dialog of document.querySelectorAll('dialog.wide-modal')){
  dialog.addEventListener('click',e=>{if(e.target===dialog)dialog.close();});
}
el('historySearch').oninput=renderHistoryModal;
el('historySearch').onkeydown=e=>{
  if(e.key==='Enter'){
    const first=el('historyContent').querySelector('.history-row');
    if(first){e.preventDefault();first.click();}
  }
};
el('historyModal').addEventListener('close',()=>{
  selected='';
  handoffTarget=null;
  sync();
});
if(el('historyManageBtn'))el('historyManageBtn').onclick=()=>el('manage').onclick();
if(el('historyThread')){
  const releasePin=()=>{el('historyThread').dataset.pinBottom='';};
  el('historyThread').addEventListener('wheel',releasePin,{passive:true});
  el('historyThread').addEventListener('pointerdown',releasePin,{passive:true});
  el('historyThread').addEventListener('touchstart',releasePin,{passive:true});
}
if(el('historyPrompt')){
  const hp=el('historyPrompt');
  hp.oninput=()=>{delete el('craftHistoryError').dataset.turn;syncHistoryComposer();};
  hp.onkeydown=e=>{
    if(e.key==='Enter'&&(e.metaKey||e.ctrlKey)&&!e.isComposing){
      e.preventDefault();
      el('historyComposer').requestSubmit();
    }
  };
}
if(el('historyComposer')){
  el('historyComposer').onsubmit=async e=>{
    e.preventDefault();
    const hp=el('historyPrompt');
    const text=hp?.value.trim()||'';
    if(!text||busy)return;
    const prev=current()?.last;
    if(!prev)return;
    if(prev.client==='craft'){
      if(!prev.resumable||el('historySend').disabled||craftUnsupported(text,true))return;
      if(await submitCraft(text,prev.project,prev.id)){hp.value='';syncHistoryComposer();}
      return;
    }
    if(handoffTarget){
      const h=handoffTarget;
      const dir=projects[h.project];
      const ok=await dispatchSubmit({text,project:h.project,preserveDraft:true,permission:h.inspect?'read':turnMode(dir,text),client:h.client,handoffFrom:h.fromId,extraDirs:prev.extraDirs||[]});
      if(ok){handoffTarget=null;hp.value='';syncHistoryComposer();}
      return;
    }
    const dir=projects[prev.project];
    const nextPerm=turnMode(dir,text);
    if(active(prev)){
      const ok=await act({
        action:'followup',
        id:crypto.randomUUID(),
        parent:prev.id,extraDirs:prev.extraDirs||[],
        permission:nextPerm,
        text,
        attachmentIds:[]
      });
      if(ok){hp.value='';syncHistoryComposer();showToast(followupNotice(text));}
      return;
    }
    const ok=await dispatchSubmit({text,project:prev.project,preserveDraft:true,permission:nextPerm,client:prev.client,bound:prev.id,extraDirs:prev.extraDirs||[]});
    if(ok){hp.value='';syncHistoryComposer();}
  };
}
if(el('archiveSearch'))el('archiveSearch').oninput=renderArchiveModal;

for(const btn of document.querySelectorAll('[data-archive-tab]')){
  btn.onclick=()=>{archiveTab=btn.dataset.archiveTab;if(el('archiveSearch'))el('archiveSearch').value='';hideNoteEditor();renderArchiveModal();};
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
  if((archiveTab==='folder'||archiveTab==='web')&&!target){
    el('noteError').textContent=archiveTab==='web'?'请填写完整网址。':'请填写文件夹路径。';
    return;
  }
  const ok=await act({
    action:'notes',id:crypto.randomUUID(),op:'upsert',
    note:{id:editingNoteId||undefined,kind:archiveTab,name,target,description,status:'confirmed'}
  });
  if(ok){hideNoteEditor();renderArchiveModal();}
  else el('noteError').textContent='保存失败，请检查路径/网址格式（worktree 与含凭据文本会被自动跳过）。';
};
el('discoverNotes').onclick=async()=>{
  if(!await confirmAction(t('archive.discover'),t('archive.importDetail')))return;
  await act({action:'notes',id:crypto.randomUUID(),op:'discover'});
  renderArchiveModal();
};

prompt.addEventListener('paste',e=>{
  const dt=e.clipboardData;
  if(!dt)return;
  const rawFiles=[...(dt.files||[])];
  const types=[...(dt.types||[])];
  const plain=dt.getData('text/plain')||'';
  const hasFileData=rawFiles.length>0||types.includes('Files');
  if(directCraft()){
    if(hasFileData){e.preventDefault();warn(t('craft.unsupported'));}
    return;
  }
  if(hasFileData){
    e.preventDefault();
    (async()=>{
      if(invoke){
        const paths=await invoke('read_clipboard_paths').catch(()=>[]);
        if(Array.isArray(paths)&&paths.length){
          let attached=0;
          for(const p of paths){
            const base=p.split(/[\\/]/).filter(Boolean).at(-1)||'';
            const matchedImg=rawFiles.find(f=>f.type.startsWith('image/')&&(!base||f.name===base));
            const preview=matchedImg?await readFilePreview(matchedImg):'';
            if(await attachLocalPath(p,preview))attached++;
          }
          if(attached>0)return;
        }
      }
      const images=rawFiles.filter(f=>f.type.startsWith('image/'));
      if(images.length){
        for(const f of images)await attachImageFile(f);
        return;
      }
      if(plain)insertTextAtCursor(prompt,plain);
    })();
    return;
  }
  const candidatePaths=extractCandidatePaths(plain);
  if(candidatePaths.length){
    e.preventDefault();
    (async()=>{
      const failed=[];
      for(const p of candidatePaths){
        const ok=await attachLocalPath(p);
        if(!ok)failed.push(p);
      }
      if(failed.length)insertTextAtCursor(prompt,failed.join('\n'));
    })();
  }
});
const composerEl=el('composer');
composerEl.addEventListener('dragover',e=>{e.preventDefault();composerEl.classList.add('drag-over');});
composerEl.addEventListener('dragleave',()=>composerEl.classList.remove('drag-over'));
composerEl.addEventListener('drop',e=>{
  e.preventDefault();composerEl.classList.remove('drag-over');
  if(invoke)return; // Desktop native DragDrop event provides full paths via craft-files-dropped.
  const uriList=(e.dataTransfer?.getData('text/uri-list')||'').split(/\r?\n/).filter(s=>s&&!s.startsWith('#'));
  if(uriList.length){
    for(const u of uriList)attachLocalPath(u);
    return;
  }
  const files=[...(e.dataTransfer?.files||[])];
  for(const f of files){
    if(f.type.startsWith('image/'))attachImageFile(f);
  }
});
window.addEventListener('focus',()=>{
  if(!selected)showHomeState();
  refreshSystemPermissions();
  if(el('settingsModal').open&&settingsTab==='tools'&&Date.now()-lastQuotaAutoRefresh>180000){
    lastQuotaAutoRefresh=Date.now();
    diagnose(false);
  }
});

for(const btn of document.querySelectorAll('[data-lang]')){
  btn.onclick=()=>{
    setLocale(btn.dataset.lang,storage);
    applyI18n();
    if(directCraft())craftProjects(el('craftProject').selectedIndex);
    el('shortcut').textContent=t('composer.shortcut',{mod});
    for(const id of ['starters','agenda','matches']){
      const node=el(id);
      if(node)node.dataset.signature='';
    }
    showHomeState();
    renderClarify();
    renderHandoffBar();
    renderSystemPermissions();
    renderSettingsTabs();
    renderHostCards(health||buildCachedHostPreview(),lastInstall);
    renderRoutingPane();
    if(!el('ruleEditor').hidden)renderStepEditor();
    if(el('historyModal').open){renderHistoryModal();drawThread(true);}
    if(el('archiveModal').open)renderArchiveModal();
    sync();
    trackUi('locale_change',{locale:getLocale()});
  };
}

for(const btn of document.querySelectorAll('[data-settings-tab]')){
  btn.onclick=()=>{
    settingsTab=btn.dataset.settingsTab;
    openModelPicker='';
    hideRuleEditor();
    renderSettingsTabs();
    if(settingsTab==='tools'&&health)renderHostCards(health,lastInstall);
    if(settingsTab==='routing')renderRoutingPane();
    if(settingsTab==='labs')renderLabsPane();
  };
}
el('settingsModal').addEventListener('click',()=>{
  if(openModelPicker){openModelPicker='';if(health)renderHostCards(health,lastInstall);}
  if(openStepPicker!==-1){openStepPicker=-1;renderStepEditor();}
});
document.addEventListener('keydown',e=>{
  if(e.key!=='Escape')return;
  if(el('settingsModal').open){
    e.preventDefault();e.stopPropagation();
    if(openModelPicker){
      openModelPicker='';if(health)renderHostCards(health,lastInstall);
    }else if(openStepPicker!==-1){
      openStepPicker=-1;renderStepEditor();
    }else if(!el('ruleEditor').hidden){
      hideRuleEditor();
    }else{
      el('settingsModal').close();
    }
    return;
  }
  if(el('archiveModal').open){
    e.preventDefault();e.stopPropagation();
    if(!el('noteEditor').hidden)hideNoteEditor();
    else el('archiveModal').close();
    return;
  }
  const openDialog=document.querySelector('dialog[open]');
  if(openDialog){
    e.preventDefault();e.stopPropagation();
    openDialog.close();
    return;
  }
  if(pendingClarify){
    e.preventDefault();e.stopPropagation();
    pendingClarify=null;renderClarify();prompt.focus();
    return;
  }
  // Never let Escape exit macOS native fullscreen or resize/minimize the desktop app window.
  if(invoke)e.preventDefault();
},true);
el('ruleScenario').oninput=renderScenePresets;
el('refreshHosts').onclick=()=>diagnose(true);
el('addRuleBtn').onclick=()=>{if(!el('ruleEditor').hidden&&!editingRuleId)hideRuleEditor();else showRuleEditor();};
el('addStepBtn').onclick=()=>{
  if(draftSteps.length>=3)return;
  const used=draftSteps.at(-1)?.client;
  const nextClient=toolOrder().find(c=>c!==used)||toolOrder()[0];
  draftSteps.push({client:nextClient,action:'评审并修改',model:'',effort:''});
  renderStepEditor();
};
el('cancelRuleBtn').onclick=hideRuleEditor;
el('saveRuleBtn').onclick=async()=>{
  const scenario=el('ruleScenario').value.trim();
  const note=el('ruleNote').value.trim();
  if(!scenario){el('ruleError').textContent='请填写场景或关键词。';return;}
  const steps=draftSteps.map(s=>({
    client:s.client,
    action:s.action.trim(),
    ...(s.model?{model:s.model}:{}),
    ...(s.effort?{effort:s.effort}:{})
  })).filter(s=>s.client);
  if(!steps.length){el('ruleError').textContent='请至少选择一个执行工具。';return;}
  const existingRule=editingRuleId?routingRules.find(r=>r.id===editingRuleId):null;
  const ok=await act({
    action:'routing',id:crypto.randomUUID(),op:'upsert',
    rule:{id:editingRuleId||undefined,scenario,client:steps[0].client,steps,note,active:existingRule?existingRule.active:true}
  });
  if(ok){hideRuleEditor();renderRoutingPane();}
  else el('ruleError').textContent='保存失败，请检查输入。';
};
async function saveLabs(){
  await act({action:'settings',id:crypto.randomUUID(),value:{labs:{
    multiStep:el('labMultiStep').checked,
    learnPreferences:el('labAutoEvolve').checked,
    unrestrictedExec:el('labFastExec').checked
  }}});
}
el('labMultiStep').onchange=saveLabs;
el('labAutoEvolve').onchange=saveLabs;
el('labFastExec').onchange=async()=>{
  if(el('labFastExec').checked&&!await confirmAction(t('settings.labFastExec'),t('settings.labFastExecSub'))){
    renderLabsPane();return;
  }
  await saveLabs();
  renderLabsPane();
  await refreshSystemPermissions();
};

el('dismissWork').onclick=()=>el('workOptions').close();
el('manage').onclick=()=>{
  const job=current()?.last;
  if(!job)return;
  const dialog=el('workOptions');
  el('nickname').value=job.nickname||'';
  const area=el('priorities');
  area.replaceChildren();
  for(const [action,on,off,enabled] of [
    ['pin',t('priority.pin'),t('priority.unpin'),job.pinned],
    ['later',t('priority.later'),t('priority.unlater'),job.deferUntil>Date.now()]
  ]){
    if(!job.filed&&!needsReply(job)&&['review','failed','revise'].includes(job.state)){
      area.append(button(enabled?off:on,()=>{dialog.close();act({action,id:job.id,allow:!enabled});},'btn-soft'));
    }
  }
  dialog.returnValue='';
  dialog.onclose=()=>{if(dialog.returnValue==='save')act({action:'rename',id:job.id,nickname:el('nickname').value});};
  dialog.showModal();
};

el('quitCancel').onclick=()=>el('quitModal').close();
el('quitHide').onclick=()=>{
  el('quitModal').close();
  if(invoke)invoke('hide_main_window').catch(()=>{});
};
el('quitForce').onclick=()=>{
  el('quitModal').close();
  if(invoke)invoke('confirm_app_exit').catch(()=>{});
};

document.addEventListener('keydown',event=>{
  if(event.isComposing)return;
  if(invoke){
    const isMac=/mac/i.test(navigator.platform);
    if((isMac&&event.ctrlKey&&event.metaKey&&event.key.toLowerCase()==='f')||(!isMac&&event.key==='F11')){
      event.preventDefault();
      invoke('window_toggle_fullscreen').catch(()=>{});
      return;
    }
  }
  if(event.key==='Escape'&&pendingClarify&&!modal()){
    pendingClarify=null;renderClarify();prompt.focus();return;
  }
  if(modal())return;
  if(!event.metaKey&&!event.ctrlKey)return;
  const key=event.key.toLowerCase();
  const map={
    l:()=>prompt.focus(),
    j:quick,
    b:()=>openHistoryModal(),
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
  if(online&&el('settingsModal').open&&settingsTab==='tools'&&!diagnosing){
    const now=Date.now();
    const expired=['codex','agy'].filter(c=>clients.includes(c)&&!isQuotaSpinning(c)&&quotaHasExpiredWindow(cachedQuotas[c]));
    if(expired.length&&now-lastQuotaAutoRefresh>15000){
      lastQuotaAutoRefresh=now;
      for(const c of expired)refreshClientQuota(c,true);
    }else if(now-lastQuotaAutoRefresh>300000){
      lastQuotaAutoRefresh=now;
      diagnose(false);
    }
  }
  updateHealth();sync();
  setTimeout(poll,document.hidden?6000:1100);
}

async function boot(){
  if(invoke){
    const error=await invoke('workbench_startup_error');
    if(error){warn(error);return;}
    window.__TAURI__.event?.listen('craft-entry-open',quick).catch(()=>{});
    window.__TAURI__.event?.listen('craft-drag-hover',event=>{
      el('composer')?.classList.toggle('drag-over',!!event?.payload);
    }).catch(()=>{});
    window.__TAURI__.event?.listen('craft-files-dropped',event=>{
      const list=Array.isArray(event?.payload)?event.payload:[];
      for(const p of list)attachLocalPath(p);
    }).catch(()=>{});
    window.__TAURI__.event?.listen('craft-quit-requested',event=>{
      const count=Number(event?.payload)||1;
      el('quitTitle').textContent=t('quit.titleCount',{n:count});
      if(!el('quitModal').open)el('quitModal').showModal();
    }).catch(()=>{});
  }
  applyI18n();
  el('shortcut').textContent=t('composer.shortcut',{mod});
  resizePrompt();
  await poll();
  diagnose(false);
  refreshSystemPermissions();
}
boot().catch(()=>warn('无法连接本机工作台，请重启应用。'));
