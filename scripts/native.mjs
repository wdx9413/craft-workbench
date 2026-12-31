import {randomUUID} from 'node:crypto';
import {readdirSync,readFileSync,statSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

export const EFFORT_LEVELS=['low','medium','high','xhigh','max','ultra','persistent'];
const SAFE_MODEL=/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,79}$/;

function modelArg(client,model){
  if(!model||typeof model!=='string'||!SAFE_MODEL.test(model))return [];
  if(client==='codex')return ['-m',model];
  if(client==='claude')return ['--model',model];
  return [];
}

function effortArg(client,effort){
  if(!effort||!EFFORT_LEVELS.includes(effort))return [];
  if(client==='codex')return ['-c',`model_reasoning_effort="${effort}"`];
  if(client==='claude')return ['--effort',effort];
  return [];
}

function imageArgs(client,images){
  if(client!=='codex'||!Array.isArray(images)||!images.length)return [];
  const out=[];
  for(const p of images.slice(0,4)){
    if(typeof p==='string'&&p.trim())out.push('-i',p);
  }
  return out;
}

function extraDirArgs(client,permission,extraDirs){
  if(!Array.isArray(extraDirs)||!extraDirs.length)return [];
  // For Codex, `--add-dir` expands writable roots, so only pass it on write-authorized turns.
  // Claude and Antigravity accept `--add-dir` safely in both read-only and write modes.
  if(client==='codex'&&permission!=='ask')return [];
  const out=[];
  const seen=new Set();
  for(const dir of extraDirs){
    if(typeof dir!=='string')continue;
    const trimmed=dir.trim();
    if(!trimmed||seen.has(trimmed.toLowerCase()))continue;
    seen.add(trimmed.toLowerCase());
    out.push('--add-dir',trimmed);
    if(seen.size>=12)break;
  }
  return out;
}

export function argumentsFor({client, permission, session, model, effort, fastExec=true, unrestrictedExec=fastExec, bypassHookTrust=unrestrictedExec, images=[], extraDirs=[]}) {
  const m=modelArg(client,model);
  const e=effortArg(client,effort);
  const imgs=imageArgs(client,images);
  const dirs=extraDirArgs(client,permission,extraDirs);
  if (client==='codex') {
    const hookFlag=bypassHookTrust?['--dangerously-bypass-hook-trust']:[];
    if(permission==='ask'){
      if(unrestrictedExec){
        return ['exec','--json','--skip-git-repo-check',
          '--dangerously-bypass-approvals-and-sandbox',
          ...hookFlag,...m,...e,...imgs,...dirs,...(session?['resume',session]:[]),'-'];
      }
      return ['exec','--json','--skip-git-repo-check',
        '--sandbox','workspace-write',
        '-c','approval_policy="never"','-c','sandbox_workspace_write.network_access=false',
        '-c','sandbox_workspace_write.writable_roots=[]',
        ...hookFlag,...m,...e,...imgs,...dirs,...(session?['resume',session]:[]),'-'];
    }
    return ['exec','--json','--skip-git-repo-check',
      '--sandbox','read-only',
      '-c','approval_policy="never"','-c','sandbox_workspace_write.network_access=false',
      '-c','sandbox_workspace_write.writable_roots=[]',
      ...hookFlag,...m,...e,...imgs,...(session?['resume',session]:[]),'-'];
  }
  if (client==='agy') {
    return permission==='ask'&&unrestrictedExec
      ? ['acp','--dangerously-skip-permissions',...dirs]
      : ['acp','--sandbox',...dirs];
  }
  if (permission==='ask') {
    if(unrestrictedExec){
      return ['-p','--verbose','--input-format','stream-json','--output-format','stream-json',
        '--include-partial-messages','--dangerously-skip-permissions',
        ...m,...e,...dirs,...(session?['--resume',session]:[])];
    }
    return ['-p','--verbose','--input-format','stream-json','--output-format','stream-json',
      '--include-partial-messages','--permission-prompt-tool','stdio',
      '--permission-mode','acceptEdits',
      ...m,...e,...dirs,...(session?['--resume',session]:[])];
  }
  return ['-p','--verbose','--input-format','stream-json','--output-format','stream-json',
    '--include-partial-messages','--permission-prompt-tool','stdio',
    '--permission-mode','dontAsk','--tools','Read,Grep,Glob','--disallowedTools','mcp__*',
    ...m,...e,...dirs,...(session?['--resume',session]:[])];
}

const AGY_EFFORT_SUFFIX=/-(low|medium|high|xhigh|max)$/i;

export function resolveAgyModelId(desiredModel,desiredEffort,modelsPayload){
  const model=typeof desiredModel==='string'?desiredModel.trim():'';
  const effort=typeof desiredEffort==='string'?desiredEffort.trim().toLowerCase():'';
  if(!model&&!effort)return '';
  const available=Array.isArray(modelsPayload?.availableModels)?modelsPayload.availableModels:[];
  const current=typeof modelsPayload?.currentModelId==='string'?modelsPayload.currentModelId:'';
  const ids=new Set(available.map(m=>m?.modelId).filter(Boolean));
  if(!ids.size){
    if(model&&effort&&!AGY_EFFORT_SUFFIX.test(model))return `${model}-${effort}`;
    return model;
  }
  let target='';
  if(model&&ids.has(model)&&!effort){
    target=model;
  }else{
    const base=model?model.replace(AGY_EFFORT_SUFFIX,''):current.replace(AGY_EFFORT_SUFFIX,'');
    if(base){
      if(effort&&ids.has(`${base}-${effort}`))target=`${base}-${effort}`;
      else if(model){
        for(const fallback of ['high','medium','low','xhigh']){
          if(ids.has(`${base}-${fallback}`)){target=`${base}-${fallback}`;break;}
        }
        if(!target&&ids.has(base))target=base;
        if(!target){
          const prefix=available.find(m=>typeof m?.modelId==='string'&&m.modelId.startsWith(`${base}-`));
          if(prefix)target=prefix.modelId;
        }
      }
    }
  }
  if(!target||target===current)return '';
  return target;
}

function check(ok) {
  if (!ok) throw Error('原生会话、权限或执行结果不符，请核对客户端');
}
export const validSession=value=>typeof value==='string' && /^[a-z0-9][\w:.-]{0,159}$/i.test(value);

function humanToolLabel(name){
  const n=String(name||'').toLowerCase();
  if(/bash|shell|command|exec|terminal/.test(n))return '正在运行命令…';
  if(/edit|write|patch|replace|file_change/.test(n))return '正在修改文件…';
  if(/read|grep|glob|search|find|list/.test(n))return '正在查阅文件…';
  if(/web|fetch|browser|search/.test(n))return '正在检索资料…';
  return name?`正在使用 ${String(name).slice(0,28)}…`:'正在执行步骤…';
}

// Codex input includes cache hits. Claude reports cache reads/writes separately.
// ACP context occupancy is not per-turn usage. Unknown counters stay unknown.
export function tokenUsage(client,usage){
  if(!usage||!['codex','claude'].includes(client))return;
  const {input_tokens:input,output_tokens:output}=usage;
  const cached=client==='codex'?usage.cached_input_tokens:usage.cache_read_input_tokens;
  const write=client==='claude'?usage.cache_creation_input_tokens:0;
  const valid=n=>Number.isSafeInteger(n)&&n>=0;
  if(![input,output,cached,write].every(valid))return;
  const totalIn=client==='codex'?input:input+cached+write;
  if(cached>totalIn||!valid(totalIn+output))return;
  return {input:totalIn,cached,output};
}

// A channel lives for one turn. Never forward a permission request from a different turn.
export function conversation(job, io) {
  const {client,permission,cwd}=job;
  const editing=permission==='ask';
  const question=(label,respond)=>{
    if (!editing || !label || label.length>4096) return respond(false);
    io.ask(label,respond);
  };
  let id=job.session;
  function bind(value) {
    check(validSession(value) && (!id || id===value));
    id=value;
    io.session(value);
  }
  let streamed=false;
  const delta=s=>{if(typeof s==='string'&&s){streamed=true;io.text(s);}};
  if (client==='claude') {
    const setup=randomUUID();
    io.write({type:'control_request',request_id:setup,request:{subtype:'initialize'}});
    let started=false,ready=false;
    const fullAccess=job.unrestrictedExec??job.fastExec??true;
    const allowedModes=!editing?['dontAsk']:fullAccess?['bypassPermissions']:['manual','default','acceptEdits'];
    return m=>{
      if (m.type==='control_response' && m.response?.request_id===setup) {
        check(!started && m.response.subtype==='success');
        const mode=m.response.response?.current_permission_mode;
        check(!mode || allowedModes.includes(mode));
        started=true;
        io.write({type:'user',message:{role:'user',content:job.text}});
      } else if(m.type==='system'&&m.subtype==='api_retry'&&m.attempt>=3&&[502,503,504].includes(m.error_status)){
        io.unavailable?.(m.error_status);
      } else if (m.type==='system' && m.subtype==='init') {
        check(started && m.cwd===cwd && allowedModes.includes(m.permissionMode));
        bind(m.session_id);ready=true;
      } else if(m.type==='control_request') {
        const r=m.request;
        check(typeof m.request_id==='string');
        const reply=allow=>io.write({type:'control_response',response:{subtype:'success',request_id:m.request_id,
          response:allow?{behavior:'allow',updatedInput:r.input}:{behavior:'deny',message:'未获本次授权'}}});
        if(!ready||r?.subtype!=='can_use_tool')return reply(false);
        question(r.tool_name+' '+JSON.stringify(r.input),reply);
      } else if (m.type==='rate_limit_event' && m.rate_limit_info) {
        io.quota?.(m);
      } else if (m.type==='stream_event' && m.event?.type==='content_block_start' && m.event?.content_block?.type==='tool_use') {
        if(ready)io.activity?.(humanToolLabel(m.event.content_block.name));
      } else if (m.type==='stream_event' && m.event?.delta?.type==='text_delta') {
        check(ready && m.session_id===id);delta(m.event.delta.text);
      } else if(m.type==='result') {
        check(ready && m.session_id===id && m.subtype==='success' && !m.is_error);
        io.usage?.(m.usage?.input_tokens,tokenUsage(client,m.usage));
        if(!streamed)delta(m.result);
        io.done();
      }
    };
  }
  if(client==='codex'){
    // exec is non-interactive. The task goes only to stdin, never to argv.
    const rendered=new Set();
    let bound=false,started=false;
    io.input(job.text);
    return m=>{
      switch(m.type){
        case 'thread.started':
          check(!bound);bind(m.thread_id);bound=true;break;
        case 'turn.started':
          check(bound&&!started);started=true;break;
        case 'item.started':
          if(started&&m.item?.type&&m.item.type!=='agent_message'&&m.item.type!=='reasoning'){
            io.activity?.(humanToolLabel(m.item.type));
          }
          break;
        case 'item.completed':
          if(m.item?.type==='agent_message' && !rendered.has(m.item.id)){
            check(started && typeof m.item.id==='string' && typeof m.item.text==='string');
            rendered.add(m.item.id);
            if(streamed)delta('\n\n');
            delta(m.item.text);
          }else if(started&&m.item?.type&&m.item.type!=='reasoning'){
            io.activity?.(humanToolLabel(m.item.type));
          }
          break;
        case 'turn.completed':
          check(started);io.usage?.(m.usage?.input_tokens,tokenUsage(client,m.usage));io.done();break;
        case 'turn.failed':
          throw Error('Codex 未完成本轮任务');
      }
    };
  }

  // agy ACP stdio channel.
  const send=msg=>io.write({jsonrpc:'2.0',...msg});
  let waiting,pendingModelId='';
  function request(n,method,params) {
    waiting=n;send({id:n,method,params});
  }
  request(1,'initialize',{protocolVersion:1,clientCapabilities:{}});
  const prompt=()=>request(4,'session/prompt',{sessionId:id,prompt:[{type:'text',text:job.text}]});
  const setModelOrPrompt=()=>{
    if(pendingModelId){
      const next=pendingModelId;pendingModelId='';
      request(5,'session/set_model',{sessionId:id,modelId:next});
    }else prompt();
  };
  return m=>{
    const p=m.params||{};
    if(m.method && m.id!=null) {
      if(m.method==='session/request_permission') {
        check(waiting===4 && id===p.sessionId);
        const option=p.options.find(o=>o.kind==='allow_once');
        return question(option && JSON.stringify(p.toolCall),allow=>send({id:m.id,result:{outcome:
          allow?{outcome:'selected',optionId:option.optionId}:{outcome:'cancelled'}}}));
      }
      return send({id:m.id,error:{code:-32601,message:'Unsupported request'}});
    }
    if(m.method) {
      if(waiting===4 && m.method==='session/update' && p.sessionId===id){
        if(p.update?.sessionUpdate==='agent_message_chunk')delta(p.update.content?.text);
        else if(p.update?.sessionUpdate==='tool_call'||p.update?.sessionUpdate==='tool_call_update'){
          io.activity?.(humanToolLabel(p.update.title||p.update.toolName||'tool'));
        }
      }
      return;
    }
    check(waiting && m.id===waiting && !m.error && m.result!=null);
    const r=m.result;
    waiting=null;
    switch(m.id) {
      case 1:
        check(!id || r.agentCapabilities?.loadSession);
        request(2,id?'session/load':'session/new',{cwd,mcpServers:[],...(id?{sessionId:id}:{})});
        break;
      case 2: {
        bind(r.sessionId??id);
        pendingModelId=resolveAgyModelId(job.model,job.effort,r.models);
        const modeId=editing?'default':'plan';
        if(r.modes?.currentModeId===modeId)setModelOrPrompt();
        else request(3,'session/set_mode',{sessionId:id,modeId});
        break;
      }
      case 3:setModelOrPrompt();break;
      case 5:prompt();break;
      case 4:check(r.stopReason==='end_turn');io.done();
    }
  };
}

const TRANSCRIPT_OUTPUT_LIMIT=32000;
const TRANSCRIPT_FILE_LIMIT=12*1024*1024;
const CLEAN_CTRL=/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu;

function cleanPromptText(raw){
  let text=String(raw||'').replace(/\r\n/g,'\n').replace(CLEAN_CTRL,'').trim();
  if(!text)return '';
  const briefAnchor='无法完成时用受阻结尾。';
  const anchorIdx=text.indexOf(briefAnchor);
  if(anchorIdx!==-1)text=text.slice(anchorIdx+briefAnchor.length).trim();
  const suffixPatterns=[
    '\n\n【本次关联的多个工作目录】',
    '\n\n【用户附带',
    '\n\n【参考资料】'
  ];
  for(const marker of suffixPatterns){
    const idx=text.indexOf(marker);
    if(idx!==-1)text=text.slice(0,idx).trim();
  }
  // Strip single-line Craft preambles when briefing instruction was omitted.
  const lines=text.split('\n');
  while(lines.length&&/^(?:用户确认的背景|分工说明|接续同一工作|回答偏好（本次要求优先）|【上一步工具交接】)/.test(lines[0].trim())){
    lines.shift();
  }
  const cleaned=lines.join('\n').trim().replace(/\s+/g,' ');
  if(!cleaned)return '';
  return cleaned.length>96?cleaned.slice(0,95)+'…':cleaned;
}

function findSessionFile(rootDir,matcher,maxDepth=4){
  if(!rootDir)return '';
  const queue=[{dir:rootDir,depth:0}];
  let inspected=0;
  while(queue.length&&inspected<600){
    const {dir,depth}=queue.shift();
    let entries;
    try{entries=readdirSync(dir,{withFileTypes:true});}catch{continue;}
    // Prefer newest date subdirectories first (e.g. ~/.codex/sessions/YYYY/MM/DD).
    entries.sort((a,b)=>b.name.localeCompare(a.name));
    for(const entry of entries){
      inspected++;
      const full=join(dir,entry.name);
      if(entry.isFile()&&matcher(entry.name))return full;
      if(entry.isDirectory()&&depth<maxDepth&&!entry.name.startsWith('.')){
        queue.push({dir:full,depth:depth+1});
      }
    }
  }
  return '';
}

function extractTextContent(content){
  if(typeof content==='string')return content;
  if(!Array.isArray(content))return '';
  return content
    .filter(part=>part&&typeof part==='object'&&(part.type==='text'||part.type==='input_text'||part.type==='output_text')&&typeof part.text==='string')
    .map(part=>part.text)
    .join('\n');
}

function parseCodexTranscript(raw){
  let title='',lastComplete='',lastFinal='',lastAssistant='',lastAgentMsg='';
  let compactions=0,contextUsed=0,contextWindow=0;
  for(const line of raw.split('\n')){
    if(!line.trim())continue;
    let obj;
    try{obj=JSON.parse(line);}catch{continue;}
    if(obj.type==='compacted'){compactions++;continue;}
    const p=obj?.payload;
    if(!p||typeof p!=='object')continue;
    if(obj.type==='event_msg'){
      if(p.type==='context_compacted'){
        compactions++;
      }else if(p.type==='token_count'&&p.info&&typeof p.info==='object'){
        const lastUsage=p.info.last_token_usage;
        const used=Number(lastUsage?.total_tokens??lastUsage?.input_tokens??0);
        const win=Number(p.info.model_context_window??0);
        if(Number.isFinite(used)&&used>0)contextUsed=used;
        if(Number.isFinite(win)&&win>0)contextWindow=win;
      }else if(p.type==='task_complete'&&typeof p.last_agent_message==='string'&&p.last_agent_message.trim()){
        lastComplete=p.last_agent_message.trim();
      }else if(p.type==='agent_message'&&typeof p.message==='string'&&p.message.trim()){
        lastAgentMsg=p.message.trim();
      }else if(!title&&p.type==='user_message'&&typeof p.message==='string'){
        const cand=cleanPromptText(p.message);
        if(cand)title=cand;
      }
    }else if(obj.type==='response_item'&&p.type==='message'){
      const txt=extractTextContent(p.content).trim();
      if(!txt)continue;
      if(p.role==='user'&&!title&&!/^#\s*AGENTS\.md\b|<INSTRUCTIONS>|<environment_context>/i.test(txt)){
        const cand=cleanPromptText(txt);
        if(cand)title=cand;
      }else if(p.role==='assistant'){
        if(p.phase==='final_answer')lastFinal=txt;
        lastAssistant=txt;
      }
    }
  }
  const output=lastComplete||lastFinal||lastAgentMsg||lastAssistant;
  const contextPercent=contextUsed>0&&contextWindow>0?Math.min(100,Math.round(contextUsed*100/contextWindow)):null;
  const metrics={compactions,contextUsed,contextWindow,contextPercent};
  if(!output&&!title&&!compactions&&!contextUsed)return null;
  const clipped=output.length>TRANSCRIPT_OUTPUT_LIMIT;
  return {title,output:clipped?output.slice(0,TRANSCRIPT_OUTPUT_LIMIT):output,clipped,metrics};
}

function parseClaudeTranscript(raw){
  let title='',lastAssistant='';
  let compactions=0,contextUsed=0;
  const contextWindow=200000;
  for(const line of raw.split('\n')){
    if(!line.trim())continue;
    let obj;
    try{obj=JSON.parse(line);}catch{continue;}
    if((obj.type==='system'&&obj.subtype==='compact_boundary')||obj.type==='compact_boundary'){
      compactions++;continue;
    }
    if(obj.type==='user'&&!title){
      const txt=extractTextContent(obj.message?.content).trim();
      if(txt){
        const cand=cleanPromptText(txt);
        if(cand)title=cand;
      }
    }else if(obj.type==='assistant'){
      const u=obj.message?.usage;
      if(u&&typeof u==='object'){
        const used=Number(u.input_tokens||0)+Number(u.cache_read_input_tokens||0)+Number(u.cache_creation_input_tokens||0);
        if(Number.isFinite(used)&&used>0)contextUsed=used;
      }
      const txt=extractTextContent(obj.message?.content).trim();
      if(txt)lastAssistant=txt;
    }
  }
  const contextPercent=contextUsed>0?Math.min(100,Math.round(contextUsed*100/contextWindow)):null;
  const metrics={compactions,contextUsed,contextWindow:contextUsed>0?contextWindow:0,contextPercent};
  if(!lastAssistant&&!title&&!compactions&&!contextUsed)return null;
  const clipped=lastAssistant.length>TRANSCRIPT_OUTPUT_LIMIT;
  return {title,output:clipped?lastAssistant.slice(0,TRANSCRIPT_OUTPUT_LIMIT):lastAssistant,clipped,metrics};
}

// Read-only fallback to display restored conversations across restarts without
// persisting raw conversation text into tasks.sqlite.
export function readNativeTranscript({client,session,env=process.env}={}){
  if(!validSession(session)||!['codex','claude'].includes(client))return null;
  const home=env?.HOME||env?.USERPROFILE||homedir();
  let filePath='';
  if(client==='codex'){
    const baseDir=env?.CRAFT_CODEX_SESSIONS_DIR||join(home,'.codex','sessions');
    filePath=findSessionFile(baseDir,name=>name.endsWith('.jsonl')&&name.includes(session),4);
  }else if(client==='claude'){
    const baseDir=env?.CRAFT_CLAUDE_PROJECTS_DIR||join(home,'.claude','projects');
    filePath=findSessionFile(baseDir,name=>name===`${session}.jsonl`||(name.endsWith('.jsonl')&&name.includes(session)),3);
  }
  if(!filePath)return null;
  try{
    const st=statSync(filePath);
    if(!st.isFile()||st.size>TRANSCRIPT_FILE_LIMIT)return null;
    const raw=readFileSync(filePath,'utf8');
    return client==='codex'?parseCodexTranscript(raw):parseClaudeTranscript(raw);
  }catch{
    return null;
  }
}

export function readNativeSessionMetrics({client,session,env=process.env}={}){
  return readNativeTranscript({client,session,env})?.metrics||null;
}
