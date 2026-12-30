import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtempSync,rmSync,readFileSync,existsSync} from 'node:fs';
import {tmpdir,homedir} from 'node:os';
import {join,delimiter,dirname} from 'node:path';
import {executable} from './pilot.mjs';
import {EFFORT_LEVELS} from './native.mjs';

const execute=promisify(execFile);
const market='craft-marketplace';
const source='https://github.com/wdx9413/craft-marketplace.git';
// Default priority order: Codex -> Antigravity -> Claude.
export const hosts=['codex','agy','claude'];
export const plugins=['craft-context','craft-super-code','craft-datasec','craft-slim','craft-codebase','craft-usage'];
export const CLAUDE_MODELS=['opus','sonnet','haiku'];

export function pluginReport(client,data){
  const items=client==='codex'?data.installed:data;
  if(!Array.isArray(items))throw Error('无法解析插件清单');
  const missing=[],disabled=[],enabled=[],versions={};
  for(const key of plugins){
    const entry=items.find(x=>client==='agy'?x.name===key:(x.pluginId||x.id)===key+'@'+market);
    if(!entry)missing.push(key);
    else {
      versions[key]=entry.version;
      if(entry.enabled===true)enabled.push(key);
      else disabled.push(key);
    }
  }
  return {missing,disabled,enabled,versions,mixed:new Set(Object.values(versions)).size>1};
}

export function childEnvironment(env,cwd) {
  const clean={...env};
  for(const key of Object.keys(clean)) {
    if(/^(?:GIT_.*|SC_.*|CRAFT_WORKBENCH_TASK_ID|CRAFT_GOAL_ID|CRAFT_RUN_ID|CRAFT_TASK_GROUP|CRAFT_TRACEPARENT|CRAFT_TRACE_HOST|CRAFT_ENV_DIGEST|CODEX_THREAD_ID|CLAUDE_CODE_SESSION_ID|CRAFT_CTX_PROJECT_BINDING|CRAFT_PILOT_BRIEF|NODE_OPTIONS|NODE_PATH|ELECTRON_RUN_AS_NODE)$/i.test(key))delete clean[key];
  }
  clean.PWD=cwd;
  const pathKey=Object.keys(clean).find(k=>k.toLowerCase()==='path');
  if(pathKey)clean[pathKey]=[dirname(process.execPath),clean[pathKey]].join(delimiter);
  return clean;
}

function clampPercent(value){
  if(typeof value!=='number'||!Number.isFinite(value))return null;
  return Math.max(0,Math.min(100,Math.round(value)));
}

function windowLabelFromMins(mins){
  if(!Number.isFinite(mins)||mins<=0)return '剩余额度';
  if(mins===300)return '5 小时额度';
  if(mins<1440)return `${Math.round(mins/60)} 小时额度`;
  if(mins===1440)return '24 小时额度';
  if(mins>=10000&&mins<=10200)return '本周额度';
  return `${Math.round(mins/1440)} 天额度`;
}

function windowKeyFromMins(mins){
  if(!Number.isFinite(mins)||mins<=0)return 'primary';
  if(mins<=360)return '5h';
  if(mins>=10000)return 'weekly';
  return `${mins}m`;
}

export function parseCodexQuota(payload){
  const limits=payload?.rateLimits||payload?.rateLimitsByLimitId?.codex;
  const primary=limits?.primary;
  if(!primary||typeof primary.usedPercent!=='number')return null;
  const primaryRemain=clampPercent(100-primary.usedPercent);
  if(primaryRemain===null)return null;
  const secondary=limits?.secondary&&typeof limits.secondary.usedPercent==='number'
    ? {remainingPercent:clampPercent(100-limits.secondary.usedPercent),windowMins:limits.secondary.windowDurationMins||null,resetsAt:limits.secondary.resetsAt||null}
    : null;
  const windows=[{
    label:windowLabelFromMins(primary.windowDurationMins),
    window:windowKeyFromMins(primary.windowDurationMins),
    windowMins:primary.windowDurationMins||null,
    remainingPercent:primaryRemain,
    resetsAt:primary.resetsAt||null
  }];
  if(secondary&&secondary.remainingPercent!==null){
    windows.push({
      label:windowLabelFromMins(secondary.windowMins),
      window:windowKeyFromMins(secondary.windowMins),
      windowMins:secondary.windowMins,
      remainingPercent:secondary.remainingPercent,
      resetsAt:secondary.resetsAt
    });
  }
  windows.sort((a,b)=>(a.windowMins||999999)-(b.windowMins||999999));
  const remainingPercent=Math.min(...windows.map(w=>w.remainingPercent));
  return {
    remainingPercent,
    windowMins:primary.windowDurationMins||null,
    resetsAt:windows[0]?.resetsAt??primary.resetsAt??null,
    planType:typeof limits?.planType==='string'?limits.planType:'',
    secondary,
    windows
  };
}

export function parseCodexHooks(payload){
  const groups=Array.isArray(payload?.data)?payload.data:[];
  let untrustedCount=0,nonCraftUntrusted=0;
  for(const group of groups){
    for(const hook of Array.isArray(group?.hooks)?group.hooks:[]){
      if(hook?.enabled===false)continue;
      if(hook?.trustStatus==='trusted')continue;
      untrustedCount++;
      const id=String(hook?.pluginId||'');
      const isCraft=plugins.some(name=>id===name+'@'+market||id===name);
      if(!isCraft)nonCraftUntrusted++;
    }
  }
  return {untrustedCount,craftOnly:nonCraftUntrusted===0};
}

export function parseCodexModelCatalog(payload){
  const list=Array.isArray(payload?.data)?payload.data:Array.isArray(payload?.models)?payload.models:[];
  const seen=new Set();
  const out=[];
  for(const item of list){
    if(item&&typeof item==='object'&&item.hidden===true)continue;
    const rawId=typeof item==='string'?item:(item?.id||item?.slug||item?.model);
    const id=typeof rawId==='string'?rawId.trim():'';
    if(!id||seen.has(id))continue;
    seen.add(id);
    if(typeof item==='string'){
      out.push({id,label:id,sublabel:'',description:'',isDefault:false,defaultEffort:'',efforts:['low','medium','high','xhigh']});
      continue;
    }
    const rawEfforts=Array.isArray(item.supportedReasoningEfforts)?item.supportedReasoningEfforts:null;
    const efforts=rawEfforts
      ? rawEfforts.map(e=>typeof e==='string'?e:e?.reasoningEffort).filter(e=>EFFORT_LEVELS.includes(e))
      : ['low','medium','high','xhigh'];
    const defaultEffort=EFFORT_LEVELS.includes(item.defaultReasoningEffort)?item.defaultReasoningEffort:'';
    out.push({
      id,
      label:typeof item.displayName==='string'&&item.displayName.trim()?item.displayName.trim():id,
      sublabel:item.isDefault?'默认':'',
      description:typeof item.description==='string'?item.description.trim():'',
      isDefault:item.isDefault===true,
      defaultEffort,
      efforts
    });
  }
  return out;
}

export function parseCodexModels(payload){
  return parseCodexModelCatalog(payload).map(m=>m.id);
}

const CLAUDE_SLOT_META={
  opus:{title:'Claude Opus',slot:'Opus 槽位',fallbackSub:'旗舰推理'},
  sonnet:{title:'Claude Sonnet',slot:'Sonnet 槽位',fallbackSub:'均衡主力'},
  haiku:{title:'Claude Haiku',slot:'Haiku 槽位',fallbackSub:'轻量极速'},
  fable:{title:'Claude Fable',slot:'Fable 槽位',fallbackSub:'扩展槽位'}
};
const CLAUDE_NATIVE_EFFORTS=['low','medium','high','max'];
function cleanMappedModelName(raw){
  if(typeof raw!=='string')return '';
  return raw.trim().replace(/\[[^\]]+\]$/,'').trim();
}

// Read-only inspection of non-secret Claude model routing keys from ~/.claude/settings.json and env.
// Never reads auth tokens, API keys, or endpoint credentials.
export function readClaudeModelCatalog(env={},homeDir){
  const resolvedHome=homeDir||env?.HOME||env?.USERPROFILE||homedir();
  let fileData=null;
  if(resolvedHome){
    const settingsPath=join(resolvedHome,'.claude','settings.json');
    try{
      if(existsSync(settingsPath))fileData=JSON.parse(readFileSync(settingsPath,'utf8'));
    }catch{ /* ignore unreadable or malformed local settings */ }
  }
  const fileEnv=fileData&&typeof fileData.env==='object'&&fileData.env?fileData.env:{};
  const pick=key=>(typeof env?.[key]==='string'&&env[key].trim())||(typeof fileEnv[key]==='string'&&fileEnv[key].trim())||'';
  const defaultAlias=(typeof env?.ANTHROPIC_MODEL==='string'&&env.ANTHROPIC_MODEL.trim())
    ||(typeof fileData?.model==='string'&&fileData.model.trim())||'';
  const slots=['opus','sonnet','haiku'];
  if(pick('ANTHROPIC_DEFAULT_FABLE_MODEL_NAME')||pick('ANTHROPIC_DEFAULT_FABLE_MODEL'))slots.push('fable');
  const catalog=[];
  for(const slot of slots){
    const upper=slot.toUpperCase();
    const mapped=cleanMappedModelName(pick(`ANTHROPIC_DEFAULT_${upper}_MODEL_NAME`)||pick(`ANTHROPIC_DEFAULT_${upper}_MODEL`));
    const meta=CLAUDE_SLOT_META[slot];
    const isCustom=!!mapped&&!/^claude/i.test(mapped);
    catalog.push({
      id:slot,
      label:mapped||meta.title,
      sublabel:mapped?meta.slot:meta.fallbackSub,
      description:mapped?`底层模型：${mapped}（通过 Claude ${slot} 槽位调用）`:'',
      isDefault:defaultAlias.toLowerCase()===slot||(!!mapped&&cleanMappedModelName(defaultAlias).toLowerCase()===mapped.toLowerCase()),
      defaultEffort:'',
      efforts:isCustom?[]:CLAUDE_NATIVE_EFFORTS,
      effortNote:isCustom?'当前底层为第三方模型，思考深度由服务端控制':''
    });
  }
  return catalog;
}

function agyWindowLabel(win,rawLabel){
  if(win==='5h'||/five hour|5\s*h/i.test(String(rawLabel||'')))return '5 小时额度';
  if(win==='weekly'||/weekly/i.test(String(rawLabel||'')))return '本周额度';
  return String(rawLabel||'剩余额度');
}
function agyWindowRank(win){
  if(win==='5h')return 1;
  if(win==='weekly')return 2;
  return 3;
}
function agyGroupDisplayName(name){
  const s=String(name||'').trim();
  if(/gemini/i.test(s))return 'Gemini';
  if(/claude.*gpt|gpt.*claude/i.test(s))return 'Claude / GPT';
  return s||'其他模型';
}

export function parseClaudeQuota(payload,previous){
  if(!payload||typeof payload!=='object')return null;
  const info=payload.rate_limit_info||payload.rate_limits||payload;
  if(!info||typeof info!=='object')return null;
  const map=new Map();
  if(Array.isArray(previous?.windows)){
    for(const w of previous.windows)map.set(w.window,w);
  }
  const labelMap={
    five_hour:{window:'5h',label:'5 小时额度',rank:1},
    '5h':{window:'5h',label:'5 小时额度',rank:1},
    seven_day:{window:'weekly',label:'本周额度',rank:2},
    weekly:{window:'weekly',label:'本周额度',rank:2},
    seven_day_opus:{window:'weekly_opus',label:'Opus 本周',rank:3},
    seven_day_sonnet:{window:'weekly_sonnet',label:'Sonnet 本周',rank:4}
  };
  const toUsedPct=(item)=>{
    if(typeof item?.used_percentage==='number'&&Number.isFinite(item.used_percentage))return item.used_percentage;
    if(typeof item?.usedPercent==='number'&&Number.isFinite(item.usedPercent))return item.usedPercent;
    if(typeof item?.utilization==='number'&&Number.isFinite(item.utilization)){
      return item.utilization>0&&item.utilization<=1?item.utilization*100:item.utilization;
    }
    return null;
  };
  const upsert=(rawType,item)=>{
    const meta=labelMap[String(rawType||'').toLowerCase()];
    if(!meta||!item||typeof item!=='object')return;
    const used=toUsedPct(item);
    if(used===null)return;
    const remainingPercent=clampPercent(100-used);
    if(remainingPercent===null)return;
    const resetsAt=item.resetsAt??item.resets_at??item.reset_time??null;
    map.set(meta.window,{label:meta.label,window:meta.window,remainingPercent,resetsAt,rank:meta.rank});
  };
  const unified=info.unifiedWindows||info.rate_limits||info;
  for(const key of ['five_hour','seven_day','seven_day_opus','seven_day_sonnet']){
    if(unified?.[key])upsert(key,unified[key]);
  }
  if(info.rateLimitType)upsert(info.rateLimitType,info);
  const windows=[...map.values()]
    .sort((a,b)=>(labelMap[a.window]?.rank||9)-(labelMap[b.window]?.rank||9))
    .map(({label,window,remainingPercent,resetsAt})=>({label,window,remainingPercent,resetsAt}));
  if(!windows.length)return null;
  const remainingPercent=Math.min(...windows.map(w=>w.remainingPercent));
  const nearest=windows.find(w=>w.resetsAt)||windows[0];
  return {remainingPercent,resetsAt:nearest?.resetsAt??null,windows};
}

export function parseAgyQuota(payload){
  if(!payload||typeof payload!=='object')return null;
  // 1. Official structured `agy usage --json` groups & buckets (has exact remaining_fraction, window, reset_time).
  const rawGroups=payload?.command?.data?.groups;
  if(Array.isArray(rawGroups)&&rawGroups.length){
    const parsedGroups=[];
    for(const g of rawGroups){
      const buckets=[];
      for(const b of Array.isArray(g?.buckets)?g.buckets:[]){
        const frac=typeof b?.remaining_fraction==='number'?b.remaining_fraction:null;
        const pct=frac!==null?clampPercent(frac*100):null;
        if(pct===null)continue;
        const win=b?.window==='5h'||/five hour/i.test(String(b?.name||''))?'5h':b?.window==='weekly'||/weekly/i.test(String(b?.name||''))?'weekly':'other';
        buckets.push({
          label:agyWindowLabel(win,b?.name),
          window:win,
          remainingPercent:pct,
          resetsAt:b?.reset_time||null
        });
      }
      if(!buckets.length)continue;
      buckets.sort((a,b)=>agyWindowRank(a.window)-agyWindowRank(b.window));
      parsedGroups.push({name:agyGroupDisplayName(g?.name),rawName:String(g?.name||''),windows:buckets});
    }
    if(parsedGroups.length){
      const primaryIdx=parsedGroups.findIndex(g=>/gemini/i.test(g.rawName));
      const primaryGroup=parsedGroups[primaryIdx>=0?primaryIdx:0];
      const extraGroups=parsedGroups.filter(g=>g!==primaryGroup);
      const remainingPercent=Math.min(...primaryGroup.windows.map(w=>w.remainingPercent));
      const nearest=primaryGroup.windows.find(w=>w.resetsAt)||primaryGroup.windows[0];
      return {
        remainingPercent,
        resetsAt:nearest?.resetsAt||null,
        windows:primaryGroup.windows,
        ...(extraGroups.length?{extraGroups}:{})
      };
    }
  }
  // 2. Fallback: official `agy usage --json` TSV lines in `response`.
  if(typeof payload.response==='string'&&payload.response.includes('%')){
    const byGroup=new Map();
    for(const line of payload.response.split(/\r?\n/u)){
      const cols=line.split('\t').map(s=>s.trim());
      if(cols.length<3)continue;
      const match=/(\d+(?:\.\d+)?)\s*%/.exec(cols[2]);
      if(!match)continue;
      const pct=clampPercent(Number(match[1]));
      if(pct===null)continue;
      const win=/five hour/i.test(cols[1])?'5h':/weekly/i.test(cols[1])?'weekly':'other';
      const entry={label:agyWindowLabel(win,cols[1]),window:win,remainingPercent:pct,resetsAt:cols[3]||null};
      if(!byGroup.has(cols[0]))byGroup.set(cols[0],[]);
      byGroup.get(cols[0]).push(entry);
    }
    if(byGroup.size){
      const parsedGroups=[...byGroup.entries()].map(([rawName,windows])=>{
        windows.sort((a,b)=>agyWindowRank(a.window)-agyWindowRank(b.window));
        return {name:agyGroupDisplayName(rawName),rawName,windows};
      });
      const primaryGroup=parsedGroups.find(g=>/gemini/i.test(g.rawName))||parsedGroups[0];
      const extraGroups=parsedGroups.filter(g=>g!==primaryGroup);
      const remainingPercent=Math.min(...primaryGroup.windows.map(w=>w.remainingPercent));
      const nearest=primaryGroup.windows.find(w=>w.resetsAt)||primaryGroup.windows[0];
      return {
        remainingPercent,
        resetsAt:nearest?.resetsAt||null,
        windows:primaryGroup.windows,
        ...(extraGroups.length?{extraGroups}:{})
      };
    }
  }
  const directRemain=payload.remainingPercent??payload.remaining_percent??payload.quota?.remainingPercent??payload.quota?.remaining_percent;
  if(typeof directRemain==='number'){
    const pct=clampPercent(directRemain<=1&&directRemain>=0?directRemain*100:directRemain);
    if(pct!==null)return {remainingPercent:pct,resetsAt:payload.resetsAt??payload.reset_at??null};
  }
  const directUsed=payload.usedPercent??payload.used_percent??payload.quota?.usedPercent??payload.quota?.used_percent;
  if(typeof directUsed==='number'){
    const used=directUsed<=1&&directUsed>=0?directUsed*100:directUsed;
    const pct=clampPercent(100-used);
    if(pct!==null)return {remainingPercent:pct,resetsAt:payload.resetsAt??payload.reset_at??null};
  }
  const pools=Array.isArray(payload.models)?payload.models:Array.isArray(payload.pools)?payload.pools:Array.isArray(payload.quotas)?payload.quotas:null;
  if(pools&&pools.length){
    const values=[];
    for(const p of pools){
      const rem=p?.remainingFraction??p?.remaining_fraction??p?.remainingPercent??p?.remaining_percent;
      if(typeof rem==='number')values.push(rem<=1&&rem>=0?rem*100:rem);
      else if(typeof p?.usedPercent==='number')values.push(100-p.usedPercent);
      else if(typeof p?.used_percent==='number')values.push(100-p.used_percent);
    }
    if(values.length){
      const pct=clampPercent(Math.min(...values));
      if(pct!==null)return {remainingPercent:pct,resetsAt:null};
    }
  }
  return null;
}

export function defaultCodexProbe(bin,env,cwd,timeoutMs=8000,spawnFn=spawn){
  return new Promise(resolve=>{
    let settled=false,buf='',quota=null,hooks=null,models=[],modelCatalog=[],got=0;
    let child;
    const finish=()=>{
      if(settled)return;
      settled=true;
      clearTimeout(timer);
      try{child?.stdin?.end();}catch{ /* already closed */ }
      try{child?.kill();}catch{ /* already exited */ }
      resolve({quota,hooks,models,modelCatalog});
    };
    const timer=setTimeout(finish,timeoutMs);
    timer.unref?.();
    try{
      child=spawnFn(bin,['app-server','--stdio'],{cwd,env:childEnvironment(env,cwd),windowsHide:true,stdio:['pipe','pipe','ignore']});
    }catch{finish();return;}
    child.on('error',finish);
    child.on('close',finish);
    child.stdin?.on('error',finish);
    child.stdout?.on('error',finish);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',chunk=>{
      buf+=chunk;
      if(buf.length>1024*1024){finish();return;}
      let idx;
      while((idx=buf.indexOf('\n'))!==-1){
        const line=buf.slice(0,idx);buf=buf.slice(idx+1);
        if(!line.trim())continue;
        try{
          const msg=JSON.parse(line);
          if(msg.id===1){
            child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'initialized'})+'\n');
            child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:2,method:'account/rateLimits/read',params:{}})+'\n');
            child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:3,method:'hooks/list',params:{}})+'\n');
            child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:4,method:'model/list',params:{}})+'\n');
          }else if(msg.id===2){
            quota=parseCodexQuota(msg.result);
            if(++got>=3)finish();
          }else if(msg.id===3){
            hooks=parseCodexHooks(msg.result);
            if(++got>=3)finish();
          }else if(msg.id===4){
            modelCatalog=parseCodexModelCatalog(msg.result);
            models=modelCatalog.map(m=>m.id);
            if(++got>=3)finish();
          }
        }catch{ /* ignore malformed frame */ }
      }
    });
    try{
      child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{clientInfo:{name:'craft-workbench',version:'0.18.5'},capabilities:{}}})+'\n');
    }catch{finish();}
  });
}

export function parseAgyModelCatalog(sessionResult){
  if(!sessionResult||typeof sessionResult!=='object')return [];
  const configOpts=Array.isArray(sessionResult.configOptions)?sessionResult.configOptions:[];
  const modelCfg=configOpts.find(c=>c?.id==='model'||c?.category==='model');
  const thoughtCfg=configOpts.find(c=>c?.id==='thought_level'||c?.category==='thought_level');
  const available=Array.isArray(sessionResult.models?.availableModels)?sessionResult.models.availableModels:[];
  const currentModelId=typeof sessionResult.models?.currentModelId==='string'?sessionResult.models.currentModelId:'';
  const currentBase=typeof modelCfg?.currentValue==='string'?modelCfg.currentValue:currentModelId.replace(/-(low|medium|high|xhigh|max)$/i,'');
  const currentEffort=typeof thoughtCfg?.currentValue==='string'?thoughtCfg.currentValue:'';
  const availIds=new Set(available.map(m=>m?.modelId).filter(Boolean));
  const effortOrder=['low','medium','high','xhigh','max'];

  if(Array.isArray(modelCfg?.options)&&modelCfg.options.length){
    return modelCfg.options.map(opt=>{
      const id=typeof opt?.value==='string'?opt.value.trim():'';
      if(!id)return null;
      const label=typeof opt?.name==='string'&&opt.name.trim()?opt.name.trim():id;
      const efforts=effortOrder.filter(lvl=>availIds.has(`${id}-${lvl}`));
      const isDefault=id===currentBase;
      const defaultEffort=isDefault&&efforts.includes(currentEffort)?currentEffort:(efforts.includes('high')?'high':efforts[0]||'');
      return {
        id,
        label,
        sublabel:isDefault?'默认':'',
        description:efforts.length?'':'自动决策思考深度',
        isDefault,
        defaultEffort,
        efforts,
        effortNote:efforts.length?'':'当前所选模型自动决策思考深度，无需手动调节'
      };
    }).filter(Boolean);
  }
  const grouped=new Map();
  for(const item of available){
    const rawId=typeof item?.modelId==='string'?item.modelId.trim():'';
    if(!rawId)continue;
    const match=/^(.+)-(low|medium|high|xhigh|max)$/i.exec(rawId);
    const base=match?match[1]:rawId;
    const lvl=match?match[2].toLowerCase():'';
    if(!grouped.has(base)){
      const cleanName=typeof item?.name==='string'?item.name.replace(/\s*\((Low|Medium|High|XHigh|Max)\)\s*$/i,'').trim():base;
      grouped.set(base,{id:base,label:cleanName||base,efforts:[]});
    }
    if(lvl&&!grouped.get(base).efforts.includes(lvl))grouped.get(base).efforts.push(lvl);
  }
  return [...grouped.values()].map(g=>{
    const efforts=effortOrder.filter(l=>g.efforts.includes(l));
    const isDefault=g.id===currentBase;
    return {
      id:g.id,
      label:g.label,
      sublabel:isDefault?'默认':'',
      description:efforts.length?'':'自动决策思考深度',
      isDefault,
      defaultEffort:efforts.includes('high')?'high':efforts[0]||'',
      efforts,
      effortNote:efforts.length?'':'当前所选模型自动决策思考深度，无需手动调节'
    };
  });
}

export function defaultAgyModelProbe(bin,env,cwd,timeoutMs=12000,spawnFn=spawn){
  return new Promise(resolve=>{
    let settled=false,buf='',catalog=[];
    let child;
    const finish=()=>{
      if(settled)return;
      settled=true;
      clearTimeout(timer);
      try{child?.stdin?.end();}catch{ /* already closed */ }
      try{child?.kill();}catch{ /* already exited */ }
      resolve(catalog);
    };
    const timer=setTimeout(finish,timeoutMs);
    timer.unref?.();
    try{
      child=spawnFn(bin,['acp','--sandbox'],{cwd,env:childEnvironment(env,cwd),windowsHide:true,stdio:['pipe','pipe','ignore']});
    }catch{finish();return;}
    child.on('error',finish);
    child.on('close',finish);
    child.stdin?.on('error',finish);
    child.stdout?.on('error',finish);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',chunk=>{
      buf+=chunk;
      if(buf.length>1024*1024){finish();return;}
      let idx;
      while((idx=buf.indexOf('\n'))!==-1){
        const line=buf.slice(0,idx);buf=buf.slice(idx+1);
        if(!line.trim())continue;
        try{
          const msg=JSON.parse(line);
          if(msg.id===1&&msg.result){
            child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:2,method:'session/new',params:{cwd,mcpServers:[]}})+'\n');
          }else if(msg.id===2&&msg.result){
            catalog=parseAgyModelCatalog(msg.result);
            if(msg.result.sessionId){
              child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:3,method:'session/close',params:{sessionId:msg.result.sessionId}})+'\n');
            }else finish();
          }else if(msg.id===3){
            finish();
          }
        }catch{ /* ignore malformed frame */ }
      }
    });
    try{
      child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:1,clientCapabilities:{}}})+'\n');
    }catch{finish();}
  });
}

export function isExplicitLoggedOut(client,error){
  if(!error)return false;
  if(error.killed||error.signal||error.code==='ETIMEDOUT')return false;
  const text=`${error.stdout||''}\n${error.stderr||''}`;
  if(/not logged in|not signed in|unauthenticated|login required|no active session/i.test(text))return true;
  if(client==='agy'&&error.code===1)return true;
  return false;
}

export function quotaWindowExpired(quota,now=Date.now()){
  if(!quota||typeof quota!=='object')return false;
  const list=Array.isArray(quota.windows)&&quota.windows.length?quota.windows:[quota];
  for(const w of list){
    const raw=w?.resetsAt;
    if(raw==null||raw==='')continue;
    const ms=typeof raw==='number'?(raw>1e12?raw:raw*1000):Date.parse(raw);
    if(Number.isFinite(ms)&&ms<=now)return true;
  }
  return false;
}

export function hostManager(bins,env,invoke=execute,probe,onUpdate) {
  let checking,installing;
  const cwd=tmpdir();
  const modelCache=new Map();
  const catalogCache=new Map();
  const quotaCache=new Map();
  const loginCache=new Map();
  const quotaRefreshing=new Set();
  let agyQuotaInFlight=null;
  let codexQuotaInFlight=null;
  let agyModelsInFlight=null;
  let agyModelsAt=0;
  const QUOTA_TTL_MS=60000;
  const MODEL_TTL_MS=300000;
  const run=async(bin,args,timeout=10000)=>{
    const result=await invoke(bin,args,{cwd,env:childEnvironment(env,cwd),windowsHide:true,timeout,maxBuffer:4*1024*1024});
    return result.stdout;
  };
  const codexProbe=probe?.codex||(invoke===execute?(bin)=>defaultCodexProbe(bin,env,cwd):async()=>({quota:null,hooks:null,models:[]}));
  const agyModelProbe=probe?.agyModels||(invoke===execute?(bin)=>defaultAgyModelProbe(bin,env,cwd):async()=>[]);
  const fetchAgyModels=async(bin)=>{
    try{
      const catalog=await agyModelProbe(bin);
      if(Array.isArray(catalog)&&catalog.length){
        catalogCache.set('agy',catalog);
        modelCache.set('agy',catalog.map(m=>m.id));
        agyModelsAt=Date.now();
        loginCache.set('agy','ready');
        onUpdate?.({client:'agy',login:'ready',modelCatalog:catalog});
      }
      return catalogCache.get('agy')||[];
    }catch{return catalogCache.get('agy')||[];}
  };
  const scheduleAgyModels=(bin)=>{
    if(agyModelsInFlight)return agyModelsInFlight;
    agyModelsInFlight=fetchAgyModels(bin).finally(()=>{agyModelsInFlight=null;});
    return agyModelsInFlight;
  };
  const agyModelsCachedOrAsync=async(bin)=>{
    const cached=catalogCache.get('agy');
    if(cached?.length&&Date.now()-agyModelsAt<MODEL_TTL_MS)return cached;
    const pending=scheduleAgyModels(bin);
    return new Promise(resolve=>{
      let settled=false;
      const done=val=>{if(settled)return;settled=true;clearTimeout(timer);resolve(val);};
      const timer=setTimeout(()=>done(cached||[]),120);
      timer.unref?.();
      pending.then(val=>done(val?.length?val:(cached||[])),()=>done(cached||[]));
    });
  };
  const fetchAgyQuota=async(bin)=>{
    try{
      const raw=await run(bin,['usage','--json'],45000);
      const parsed=parseAgyQuota(JSON.parse(raw));
      if(parsed){
        quotaCache.set('agy',{at:Date.now(),value:parsed});
        loginCache.set('agy','ready');
        onUpdate?.({client:'agy',login:'ready',quota:parsed});
      }
      return parsed;
    }catch{return quotaCache.get('agy')?.value??null;}
  };
  const scheduleAgyQuota=(bin)=>{
    if(agyQuotaInFlight)return agyQuotaInFlight;
    quotaRefreshing.add('agy');
    onUpdate?.({client:'agy',quotaRefreshing:true});
    agyQuotaInFlight=fetchAgyQuota(bin).finally(()=>{
      agyQuotaInFlight=null;
      quotaRefreshing.delete('agy');
      onUpdate?.({client:'agy',quotaRefreshing:false});
    });
    return agyQuotaInFlight;
  };
  const scheduleCodexQuota=(bin)=>{
    if(codexQuotaInFlight)return codexQuotaInFlight;
    quotaRefreshing.add('codex');
    onUpdate?.({client:'codex',quotaRefreshing:true});
    codexQuotaInFlight=codexProbe(bin).then(extra=>{
      const q=extra?.quota??null;
      const catalog=Array.isArray(extra?.modelCatalog)&&extra.modelCatalog.length
        ? extra.modelCatalog
        : parseCodexModelCatalog({models:extra?.models||[]});
      if(catalog.length){
        catalogCache.set('codex',catalog);
        modelCache.set('codex',catalog.map(m=>m.id));
      }
      if(q){
        quotaCache.set('codex',{at:Date.now(),value:q});
        loginCache.set('codex','ready');
      }
      if(q||catalog.length){
        onUpdate?.({client:'codex',login:'ready',...(q?{quota:q}:{}),...(catalog.length?{modelCatalog:catalog}:{})});
      }
      return q;
    }).catch(()=>quotaCache.get('codex')?.value??null).finally(()=>{
      codexQuotaInFlight=null;
      quotaRefreshing.delete('codex');
      onUpdate?.({client:'codex',quotaRefreshing:false});
    });
    return codexQuotaInFlight;
  };
  const agyQuotaProbe=probe?.agy||(async(bin)=>{
    const cached=quotaCache.get('agy');
    if(cached&&Date.now()-cached.at<QUOTA_TTL_MS&&!quotaWindowExpired(cached.value))return cached.value;
    // Non-blocking background refresh: wait at most 120ms so fast mocks/local hits return inline,
    // while slower `agy usage --json` network calls (15-25s) never stall Settings/boot and push via onUpdate.
    const pending=scheduleAgyQuota(bin);
    return new Promise(resolve=>{
      let settled=false;
      const done=val=>{if(settled)return;settled=true;clearTimeout(timer);resolve(val);};
      const timer=setTimeout(()=>done(cached?.value??null),120);
      timer.unref?.();
      pending.then(val=>done(val??cached?.value??null),()=>done(cached?.value??null));
    });
  });
  async function refreshQuota(client,force=true){
    if(!hosts.includes(client))throw Error('不支持的工具');
    const bin=bins[client];
    if(!bin)return {client,quota:null,refreshing:false};
    const cached=quotaCache.get(client);
    if(!force&&cached&&Date.now()-cached.at<QUOTA_TTL_MS&&!quotaWindowExpired(cached.value)){
      return {client,quota:cached.value,refreshing:quotaRefreshing.has(client)};
    }
    if(force)quotaCache.delete(client);
    if(client==='agy'){
      if(probe?.agy){
        const val=await probe.agy(bin).catch(()=>null);
        if(val){
          quotaCache.set('agy',{at:Date.now(),value:val});
          onUpdate?.({client:'agy',login:'ready',quota:val});
        }
        return {client:'agy',quota:val??cached?.value??null,refreshing:false};
      }
      const pending=scheduleAgyQuota(bin);
      return new Promise(resolve=>{
        let settled=false;
        const done=(quota,refreshing)=>{if(settled)return;settled=true;clearTimeout(timer);resolve({client:'agy',quota,refreshing});};
        const timer=setTimeout(()=>done(cached?.value??null,quotaRefreshing.has('agy')),120);
        timer.unref?.();
        pending.then(val=>done(val??cached?.value??null,false),()=>done(cached?.value??null,false));
      });
    }
    if(client==='codex'){
      const pending=scheduleCodexQuota(bin);
      return new Promise(resolve=>{
        let settled=false;
        const done=(quota,refreshing)=>{if(settled)return;settled=true;clearTimeout(timer);resolve({client:'codex',quota,refreshing});};
        const timer=setTimeout(()=>done(cached?.value??null,quotaRefreshing.has('codex')),120);
        timer.unref?.();
        pending.then(val=>done(val??cached?.value??null,false),()=>done(cached?.value??null,false));
      });
    }
    return {client,quota:cached?.value??null,refreshing:false};
  }
  async function checkAgyLogin(bin){
    const attempt=()=>run(bin,['login','--status'],4000);
    try{
      await attempt();
      loginCache.set('agy','ready');
      return 'ready';
    }catch(firstError){
      // `agy login --status` occasionally hangs briefly right after another `agy` invocation; retry once before giving up.
      if(firstError?.killed||firstError?.signal||firstError?.code==='ETIMEDOUT'){
        await new Promise(r=>setTimeout(r,250));
        try{
          await attempt();
          loginCache.set('agy','ready');
          return 'ready';
        }catch(secondError){
          if(isExplicitLoggedOut('agy',secondError)){
            loginCache.set('agy','missing');
            return 'missing';
          }
          return loginCache.get('agy')||'unknown';
        }
      }
      if(isExplicitLoggedOut('agy',firstError)){
        loginCache.set('agy','missing');
        return 'missing';
      }
      return loginCache.get('agy')||'unknown';
    }
  }
  async function inspect(client){
    const bin=bins[client];
    if(!bin)return {client,available:false,quota:null};
    const report={client,available:true,login:'unknown',quota:null};
    const cli=(...argv)=>run(bin,argv);
    try{
      const raw=await cli('plugin','list','--json',...(client==='codex'?['--marketplace',market]:[]));
      report.plugins=pluginReport(client,JSON.parse(raw));
    }catch{report.error='无法读取插件清单，请核对客户端和市场';}
    if(client==='agy'){
      report.login=await checkAgyLogin(bin);
    }else{
      try{
        if(client==='claude')report.login=JSON.parse(await cli('auth','status','--json')).loggedIn?'ready':'missing';
        if(client==='codex'){await cli('login','status');report.login='ready';}
      }catch(error){
        if(isExplicitLoggedOut(client,error))report.login='missing';
      }
    }
    if(client==='codex'&&report.login!=='missing'){
      const extra=await codexProbe(bin).catch(()=>({quota:null,hooks:null,models:[],modelCatalog:[]}));
      if(extra?.quota)report.quota=extra.quota;
      if(extra?.hooks)report.hooks=extra.hooks;
      const catalog=Array.isArray(extra?.modelCatalog)&&extra.modelCatalog.length
        ? extra.modelCatalog
        : parseCodexModelCatalog({models:extra?.models||[]});
      if(catalog.length){
        catalogCache.set('codex',catalog);
        modelCache.set('codex',catalog.map(m=>m.id));
        report.modelCatalog=catalog;
      }else if(catalogCache.has('codex')){
        report.modelCatalog=catalogCache.get('codex');
      }
    }else if(client==='claude'){
      const catalog=readClaudeModelCatalog(env);
      catalogCache.set('claude',catalog);
      report.modelCatalog=catalog;
    }else if(client==='agy'&&report.login!=='missing'){
      report.quota=await agyQuotaProbe(bin).catch(()=>null);
      const agyCat=await agyModelsCachedOrAsync(bin).catch(()=>[]);
      if(agyCat.length)report.modelCatalog=agyCat;
      if((report.quota||agyCat.length)&&report.login==='unknown'){
        report.login='ready';
        loginCache.set('agy','ready');
      }
    }
    return report;
  }
  const status=(force=false)=>{
    if(force){quotaCache.clear();agyModelsAt=0;}
    return checking??=Promise.all(hosts.map(inspect)).finally(()=>{checking=null;});
  };
  async function modelCatalog(client){
    if(!hosts.includes(client))throw Error('不支持的工具');
    if(client==='claude'){
      const catalog=readClaudeModelCatalog(env);
      catalogCache.set('claude',catalog);
      return catalog;
    }
    if(catalogCache.has(client))return catalogCache.get(client);
    const bin=bins[client];
    if(!bin)return [];
    if(client==='codex'){
      const extra=await codexProbe(bin).catch(()=>({models:[],modelCatalog:[]}));
      const catalog=Array.isArray(extra?.modelCatalog)&&extra.modelCatalog.length
        ? extra.modelCatalog
        : parseCodexModelCatalog({models:extra?.models||[]});
      if(catalog.length){
        catalogCache.set('codex',catalog);
        modelCache.set('codex',catalog.map(m=>m.id));
      }
      return catalog;
    }
    if(client==='agy'){
      return scheduleAgyModels(bin);
    }
    return [];
  }
  async function models(client){
    if(!hosts.includes(client))throw Error('不支持的工具');
    if(client==='claude')return CLAUDE_MODELS;
    if(modelCache.has(client))return modelCache.get(client);
    const catalog=await modelCatalog(client);
    return catalog.map(m=>m.id);
  }
  function launchLogin(client,spawnFn=spawn){
    if(!hosts.includes(client))throw Error('不支持的工具');
    const bin=bins[client];
    if(!bin)throw Error('该工具尚未安装');
    const args=client==='claude'?['auth','login']:['login'];
    const child=spawnFn(bin,args,{cwd,env:childEnvironment(env,cwd),detached:true,windowsHide:true,stdio:'ignore'});
    child.unref?.();
    return {started:true,client};
  }
  async function install(client,names) {
    if(installing || !hosts.includes(client) || !Array.isArray(names) || !names.length ||
       names.some(n=>!plugins.includes(n)) || new Set(names).size!==names.length)throw Error('安装请求无效');
    installing=true;
    try{
      const before=await inspect(client);
      if(!names.every(n=>before.plugins?.missing.includes(n)))throw Error('插件状态已变化，请刷新');
      const bin=bins[client];
      if(client==='agy'){
        const git=executable('git',env);
        if(!git)throw Error('需要 Git 读取 Craft 市场');
        const folder=mkdtempSync(join(tmpdir(),'craft-plugins-'));
        try{
          await run(git,['clone','--depth','1','--',source,folder],90000);
          for(const name of names){
            const path=join(folder,'plugins',name);
            await run(bin,['plugin','validate',path]);
            await run(bin,['plugin','install',path],60000);
          }
        }finally{rmSync(folder,{recursive:true,force:true});}
      } else {
        const cli=(...args)=>run(bin,['plugin',...args],60000);
        const list=JSON.parse(await cli('marketplace','list','--json'));
        const current=(list.marketplaces??list).find(row=>row.name===market);
        if(!current)await cli('marketplace','add',source);
        const updated=current??(await (async()=>{
          const next=JSON.parse(await cli('marketplace','list','--json'));
          return (next.marketplaces??next).find(row=>row.name===market);
        })());
        if((updated?.marketplaceSource?.source||updated?.url)!==source)throw Error('市场来源不匹配');
        for(const name of names)await cli(client==='codex'?'add':'install',name+'@'+market);
      }
      const after=await inspect(client);
      if(!names.every(n=>after.plugins?.enabled.includes(n)))throw Error('安装未确认');
      return after;
    } finally{installing=false;}
  }
  return {status,models,modelCatalog,refreshQuota,isQuotaRefreshing:()=>[...quotaRefreshing],launchLogin,install};
}
