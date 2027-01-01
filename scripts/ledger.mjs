import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {lstatSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {EFFORT_LEVELS} from './native.mjs';

export const BUILTIN_SCENES={code:'代码开发',writing:'方案与写作',review:'评审与验收',research:'调研与分析'};
const VALID_CLIENTS=new Set(['','codex','claude','agy']);
const SAFE_MODEL=/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,79}$/;
const CONTROL=/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu;
const clean=s=>s.replace(CONTROL,'');

// Keep continuation metadata, explicit names, Craft Notes environment inventory,
// explicit routine definitions, routing and review evidence. A separate database holds
// an OS-backed lease so a second window cannot replay the first one's queue.
export function openLedger(root) {
  mkdirSync(root,{recursive:true,mode:0o700});
  const stat=lstatSync(root);
  if (!stat.isDirectory() || (process.getuid && (stat.uid!==process.getuid() || stat.mode&0o077)))
    throw Error('请选择本人私有的工作台数据目录');
  const lock=new DatabaseSync(join(root,'owner.sqlite'));
  let db;
  try {
    lock.exec('PRAGMA busy_timeout = 3000');
    lock.exec('BEGIN EXCLUSIVE');
    db=new DatabaseSync(join(root,'tasks.sqlite'));
    db.exec('PRAGMA busy_timeout = 3000');
    db.exec('CREATE TABLE IF NOT EXISTS turns (id TEXT PRIMARY KEY, data TEXT NOT NULL)');
    const write=db.prepare('INSERT INTO turns VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data');
    db.exec('CREATE TABLE IF NOT EXISTS guidance (scope TEXT PRIMARY KEY, data TEXT NOT NULL)');
    db.exec('CREATE TABLE IF NOT EXISTS preferences (scope TEXT PRIMARY KEY, data TEXT NOT NULL)');
    db.exec('CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY, data TEXT NOT NULL)');
    db.exec('CREATE TABLE IF NOT EXISTS routing (key TEXT PRIMARY KEY, data TEXT NOT NULL)');
    db.exec('CREATE TABLE IF NOT EXISTS routines (id TEXT PRIMARY KEY, data TEXT NOT NULL)');
    const scope=({root,device,inode})=>JSON.stringify([root,device,inode]);
    const guideKey=dir=>dir?scope(dir):'personal';
    const getGuide=db.prepare('SELECT data FROM guidance WHERE scope=?');
    const putGuide=db.prepare('INSERT OR REPLACE INTO guidance VALUES (?,?)');
    const readProfile=db.prepare('SELECT data FROM preferences WHERE scope=?');
    const writeProfile=db.prepare('INSERT OR REPLACE INTO preferences VALUES (?,?)');
    const allNotes=db.prepare('SELECT data FROM notes ORDER BY rowid');
    const putNote=db.prepare('INSERT OR REPLACE INTO notes VALUES (?,?)');
    const delNote=db.prepare('DELETE FROM notes WHERE id=?');
    const getRouting=db.prepare('SELECT data FROM routing WHERE key=?');
    const putRouting=db.prepare('INSERT OR REPLACE INTO routing VALUES (?,?)');
    const forgetPending=db.prepare(`UPDATE turns SET data=json_remove(data,'$.signals')
      WHERE json_extract(data,'$.root')=? AND json_extract(data,'$.device')=?
        AND json_extract(data,'$.inode')=? AND json_type(data,'$.signals') IS NOT NULL`);
    function transaction(fn){
      db.exec('BEGIN IMMEDIATE');
      try{fn();db.exec('COMMIT');}
      catch(error){db.exec('ROLLBACK');throw error;}
    }
    return {
      guidance(dir){const row=getGuide.get(guideKey(dir));return row&&JSON.parse(row.data);},
      setGuidance(dir,value){putGuide.run(guideKey(dir),JSON.stringify(value));},
      listed(){return db.prepare("SELECT scope FROM guidance WHERE scope != 'personal'").all().map(({scope})=>{
        const [root,device,inode]=JSON.parse(scope);return {root,device,inode};
      });},
      routines(){return db.prepare('SELECT data FROM routines ORDER BY rowid').all().map(r=>JSON.parse(r.data));},
      saveRoutine(row){db.prepare('INSERT OR REPLACE INTO routines VALUES (?,?)').run(row.id,JSON.stringify(row));},
      removeRoutine(id){db.prepare('DELETE FROM routines WHERE id=?').run(id);},
      notes(){return allNotes.all().map(r=>JSON.parse(r.data));},
      saveNote(note){putNote.run(note.id,JSON.stringify(note));},
      deleteNote(id){delNote.run(id);},
      routingState(){const row=getRouting.get('experience');return row?JSON.parse(row.data):undefined;},
      saveRoutingState(value){putRouting.run('experience',JSON.stringify(value));},
      profile(dir){
        const row=readProfile.get(scope(dir));
        return row?JSON.parse(row.data):undefined;
      },
      setProfile(dir,value){
        transaction(()=>{
          forgetPending.run(dir.root,dir.device,dir.inode);
          writeProfile.run(scope(dir),JSON.stringify(value));
        });
      },
      save({id,root,client,kind,session,permission,state,parent,handoffFrom,task,created,decisions,approvalRequests,feedback,feedbackAt,archived,ended,device,inode,lock,nickname,pinned,deferUntil,signals,load,renewed,checkOf,outcome,filed,hasFiles,gitHead,extraDirs,extraLocks,extraEntries,usage,started,automatic,attempt,confirmedRisk,riskOrigin,autoDecision,routineId,quiet,craftError,model,target,humanMs,recheckedGap},profile) {
        const row={id,root,client,kind,session,permission,state,parent,handoffFrom,task,created,decisions,approvalRequests,feedback,feedbackAt,archived,ended,device,inode,lock,nickname,pinned,deferUntil,load,renewed,checkOf,outcome,filed,hasFiles,gitHead,usage,started,automatic,attempt,confirmedRisk,riskOrigin,autoDecision,routineId,quiet,craftError};
        if(validEffort(humanMs))row.humanMs=humanMs;
        if(recheckedGap)row.recheckedGap=true;
        if(client==='craft'&&session){row.model=model;row.target=target;}
        if(Array.isArray(extraDirs)&&extraDirs.length&&!archived){
          row.extraDirs=extraDirs.filter(d=>typeof d==='string'&&d).slice(0,12);
          if(extraLocks)row.extraLocks=extraLocks;
          if(extraEntries)row.extraEntries=extraEntries.map(({root,lock,device,inode})=>({root,lock,device,inode}));
        }
        if(state==='review'&&!archived&&signals?.length){
          row.signals=formats.map(([key])=>key).filter(key=>signals.includes(key));
        }
        if(!profile)return write.run(id,JSON.stringify(row));
        transaction(()=>{
          write.run(id,JSON.stringify(row));
          writeProfile.run(scope(row),JSON.stringify(profile));
        });
      },
      rows:()=>db.prepare('SELECT data FROM turns ORDER BY rowid').all().map(r=>JSON.parse(r.data)),
      close(){db.close();lock.close();}
    };
  } catch(error) {
    db?.close();lock.close();
    throw error;
  }
}

// Minutes with up to two decimal places. Zero is an explicit report, not a default.
export const validEffort=ms=>Number.isSafeInteger(ms)&&ms>=0&&ms<6_000_000_000&&ms%600===0;
export function reportedTime(row,now=Date.now()){
  if(!Number.isSafeInteger(row.ended)||row.ended<row.created||row.ended>now||
    !['review','accepted','revise','failed','cancelled'].includes(row.state))return undefined;
  return validEffort(row.humanMs)?row.humanMs:null;
}

export function outcomes(rows, now=Date.now()) {
  const routing={}, tasks=new Map();
  const effort={turns:0,measured:0,knownMs:null,humanMs:null};
  let choices=0,blocks=0,repeatChoices=0;
  const execution={runs:0,measured:0,input:0,cached:null,cacheMeasured:0,output:0,handoffs:0,repairs:0,failed:0,interruptions:0};
  Object.assign(execution,{finished:0,untouched:0,untouchedAccepted:0,recovered:0,automaticChoices:0});
  const elapsed=[],durations=[];
  const turns=new Map(rows.filter(row=>row.id&&row.created<=now).map(row=>[row.id,row]));
  const continued=new Set([...turns.values()].filter(row=>row.attempt&&row.handoffFrom).map(row=>row.handoffFrom));
  const humanChoice=row=>row?.outcome==='choice'&&!row.autoDecision;
  const validTokens=n=>Number.isSafeInteger(n)&&n>=0;
  // Same seven UTC calendar dates as personal-agent-kit week().
  const dayMs=86400000;
  const start=(Math.floor(now/dayMs)-6)*dayMs;
  for(const row of rows) {
    if(!row.created || row.created>now)continue;
    const key=row.task||row.id;
    let item=tasks.get(key);
    if(!item)tasks.set(key,item={kind:row.kind,client:row.client,decisions:0,asked:0,reviews:0,cost:0,complete:true});
    item.begin=Math.min(item.begin??row.created,row.created);
    if(!item.end||item.end.created<=row.created)item.end=row;
    const time=reportedTime(row,now);
    if(time!==undefined&&row.ended>=start){
      item.active=true;
      effort.turns++;
      if(time!==null){
        effort.measured++;
        effort.knownMs=(effort.knownMs??0)+time;
      }
    }
    // A prompt is one interruption even if several permissions are decided in that turn.
    const interrupted=row.approvalRequests||row.decisions||row.confirmedRisk||row.recheckedGap||humanChoice(row)||
      (!continued.has(row.id)&&(row.outcome==='blocked'||row.outcome==='unchecked'||row.state==='failed'));
    item.interrupted ||= !!(interrupted||row.parent||row.handoffFrom&&!row.attempt);
    item.retried ||= ['fallback','repair','recover'].includes(row.attempt);
    if(row.client!==item.client||row.kind!==item.kind)item.mixed=true;
    const {input,output,cached}=row.usage??{};
    const measured=validTokens(input)&&validTokens(output)&&validTokens(input+output);
    if(measured)item.cost+=input+output;
    else item.complete=false;
    if(row.created>=start){
      if(row.started){
        execution.runs++;
        if(measured){
          execution.measured++;
          execution.input+=input;
          execution.output+=output;
          if(validTokens(cached)&&cached<=input){
            execution.cacheMeasured++;
            execution.cached=(execution.cached??0)+cached;
          }
        }
        if(row.ended>=row.started)durations.push(row.ended-row.started);
        if(turns.has(row.handoffFrom)&&turns.get(row.handoffFrom).client!==row.client)execution.handoffs++;
        if(row.attempt==='repair')execution.repairs++;
        if(row.state==='failed')execution.failed++;
        if(row.autoDecision)execution.automaticChoices++;
      }
      if(interrupted)execution.interruptions++;
      item.active=true;
      if(row.outcome==='blocked')blocks++;
      if(humanChoice(row)){
        choices++;
        if(++item.asked===2)repeatChoices++;
      }
      item.decisions+=(row.decisions||0)+Number(!!row.confirmedRisk)+Number(humanChoice(turns.get(row.parent)));
    }
    // Historical decisions affect first pass, never this week's workload.
    const at=row.feedbackAt??row.created;
    if(!['accept','revise'].includes(row.feedback)||at>now)continue;
    item.reviews++;
    if(at>=start){
      item.active=true;
      if(row.feedback==='revise')item.revised=true;
    }
  }
  let corrections=0,decisions=0,accepted=0,first=0,reviewed=0,active=0;
  for(const item of tasks.values()) {
    if(!item.active)continue;
    active++;
    const last=item.end,at=last.feedbackAt??last.created;
    const rated=at>=start&&at<=now&&['accept','revise'].includes(last.feedback);
    const acceptedLatest=rated&&last.feedback==='accept';
    if(last.ended>=start&&reportedTime(last,now)!==undefined){
      execution.finished++;
      elapsed.push(last.ended-item.begin);
      if(last.outcome==='result'&&['review','accepted','revise'].includes(last.state)){
        if(!item.interrupted){
          execution.untouched++;
          if(last.state==='accepted'&&acceptedLatest)execution.untouchedAccepted++;
        }
        if(item.retried)execution.recovered++;
      }
    }
    decisions+=item.decisions;
    if(item.revised)corrections++;
    if(!rated)continue;
    reviewed++;
    const passedFirst=acceptedLatest&&item.reviews===1;
    if(acceptedLatest)accepted++;
    if(passedFirst)first++;
    if(item.mixed)continue;
    const group=routing[item.kind]??={};
    const score=group[item.client]??={accepted:0,reviewed:0,first:0,tokens:0,measured:0};
    score.reviewed++;
    if(!acceptedLatest)continue;
    score.accepted++;
    if(item.complete){score.tokens+=item.cost;score.measured++;}
    if(passedFirst)score.first++;
  }
  if(elapsed.length)execution.taskP90=elapsed.sort((a,b)=>a-b)[Math.ceil(elapsed.length*0.9)-1];
  durations.sort((a,b)=>a-b);
  if(durations.length)execution.p90=durations[Math.ceil(durations.length*0.9)-1];
  if(!Number.isSafeInteger(effort.knownMs))effort.knownMs=null;
  if(effort.measured===effort.turns)effort.humanMs=effort.knownMs;
  return {execution,effort,routing,accepted,reviewed,unreviewed:active-reviewed,first,firstPass:[first,reviewed],decisions,choices,repeatChoices,blocks,corrections,tasks:active};
}

// Experience-based routing state (aligned with craft-experience promotion lifecycle).
// Rules begin as internal suggestions (`candidates`) and automatically promote to
// active rules once evidence crosses the threshold (2 distinct tasks/signals) or
// when explicitly stated by the user. Manual edits/deletions record `suppressed`
// keys so older signals never overwrite human choices.
export function defaultRoutingState(){
  return {rules:[],candidates:[],suppressed:[]};
}

function resolveBuiltinKind(rawKind,scenario){
  if(rawKind&&BUILTIN_SCENES[rawKind])return rawKind;
  if(BUILTIN_SCENES[scenario])return scenario;
  const matched=Object.entries(BUILTIN_SCENES).find(([,label])=>label===scenario);
  return matched?matched[0]:'';
}

function normalizeSteps(rawSteps,fallbackClient){
  if(Array.isArray(rawSteps)&&rawSteps.length){
    if(rawSteps.length>3)throw Error('最多支持 3 个接力步骤');
    const out=[];
    for(const item of rawSteps){
      const c=typeof item?.client==='string'?item.client.trim():'';
      if(!c||!VALID_CLIENTS.has(c))throw Error('步骤工具无效');
      const action=typeof item?.action==='string'?clean(item.action).trim().slice(0,80):'';
      const rawModel=typeof item?.model==='string'?clean(item.model).trim():'';
      if(rawModel&&!SAFE_MODEL.test(rawModel))throw Error('步骤模型无效');
      const rawEffort=typeof item?.effort==='string'?item.effort.trim():'';
      if(rawEffort&&!EFFORT_LEVELS.includes(rawEffort))throw Error('步骤思考深度无效');
      const step={client:c,action};
      if(rawModel)step.model=rawModel;
      if(rawEffort)step.effort=rawEffort;
      out.push(step);
    }
    return out;
  }
  return fallbackClient?[{client:fallbackClient,action:''}]:[];
}

export function normalizeRoutingRule(input,existing){
  if(!input||typeof input!=='object')throw Error('分工规则无效');
  const scenario=typeof input.scenario==='string'?clean(input.scenario).trim():existing?.scenario||'';
  if(!scenario||scenario.length>40)throw Error('场景名称需要 1 到 40 字');
  const rawClient=typeof input.client==='string'?input.client.trim():(existing?.client||'');
  if(!VALID_CLIENTS.has(rawClient))throw Error('不支持的工具');
  const steps=normalizeSteps(input.steps??(input.client===undefined?existing?.steps:undefined),rawClient);
  const client=steps[0]?.client||rawClient;
  const note=typeof input.note==='string'?clean(input.note).trim().slice(0,160):existing?.note||'';
  const active=input.active===undefined?(existing?.active??true):Boolean(input.active);
  // Resolve kind from scenario (both key and Chinese label). Renaming a built-in scene to a custom keyword clears kind.
  const kind=resolveBuiltinKind(input.scenario===undefined?existing?.kind:input.kind,scenario);
  return {
    id:typeof input.id==='string'&&input.id.trim()?input.id.trim().slice(0,80):(existing?.id||randomUUID()),
    scenario:BUILTIN_SCENES[scenario]||scenario,
    kind,
    client,
    steps,
    note,
    active,
    updatedAt:Date.now()
  };
}

const CLIENT_ALIASES={codex:/\bcodex\b/i,claude:/\bclaude\b/i,agy:/\b(?:agy|antigravity)\b/i};
const NEGATION_OR_QUESTION=/(?:不要|别用|不用|别再|取消|停止|禁用|禁止|避免|为什么|为啥|怎么会|是否|吗[？?]?$|[？?]$)/u;
export function detectRoutingInstruction(text){
  if(typeof text!=='string')return null;
  const trimmed=text.trim();
  if(!trimmed||trimmed.length>140)return null;
  if(NEGATION_OR_QUESTION.test(trimmed))return null;
  if(!/(?:以后|之后|默认|优先|统一|都用|改用|固定用)/.test(trimmed))return null;
  const matchedClients=Object.entries(CLIENT_ALIASES).filter(([,re])=>re.test(trimmed)).map(([id])=>id);
  if(matchedClients.length!==1)return null;
  const client=matchedClients[0];
  let kind='',scenario='';
  if(/评审|审查|验收|review/i.test(trimmed)){kind='review';scenario=BUILTIN_SCENES.review;}
  else if(/写作|写方案|方案|周报|文档|总结|文案/.test(trimmed)){kind='writing';scenario=BUILTIN_SCENES.writing;}
  else if(/代码|开发|修复|重构|调试|测试|前端|后端/.test(trimmed)){kind='code';scenario=BUILTIN_SCENES.code;}
  else if(/调研|分析|排查|资料|查一/.test(trimmed)){kind='research';scenario=BUILTIN_SCENES.research;}
  if(!kind)return null;
  return {kind,scenario,client};
}

export function recordRoutingEvidence(state,{kind,scenario,client,taskId,explicit=false}){
  const next={
    rules:[...(state?.rules||[])],
    candidates:[...(state?.candidates||[])],
    suppressed:[...(state?.suppressed||[])]
  };
  if(!client||!VALID_CLIENTS.has(client))return next;
  const key=(kind||scenario||'').toLowerCase();
  if(!key)return next;
  const label=BUILTIN_SCENES[kind]||scenario||kind;
  const existingIdx=next.rules.findIndex(r=>(r.kind&&r.kind===kind)||r.scenario.toLowerCase()===label.toLowerCase());
  if(explicit){
    next.suppressed=next.suppressed.filter(k=>k!==key);
    const updated=normalizeRoutingRule({
      ...(existingIdx>=0?next.rules[existingIdx]:{}),
      kind:BUILTIN_SCENES[kind]?kind:'',
      scenario:label,
      client,
      active:true
    },existingIdx>=0?next.rules[existingIdx]:undefined);
    if(existingIdx>=0)next.rules[existingIdx]=updated;
    else next.rules.push(updated);
    next.candidates=next.candidates.filter(c=>c.key!==key);
    return next;
  }
  // Never overwrite an active or manually suppressed rule with passive observations.
  if(next.suppressed.includes(key)||existingIdx>=0)return next;
  let candidate=next.candidates.find(c=>c.key===key&&c.client===client);
  if(!candidate){
    candidate={key,kind:BUILTIN_SCENES[kind]?kind:'',scenario:label,client,tasks:[]};
    next.candidates.push(candidate);
  }
  const ref=taskId||randomUUID();
  if(!candidate.tasks.includes(ref))candidate.tasks=[...candidate.tasks,ref].slice(-10);
  if(candidate.tasks.length>=2){
    next.rules.push(normalizeRoutingRule({kind:candidate.kind,scenario:candidate.scenario,client,active:true}));
    next.candidates=next.candidates.filter(c=>c.key!==key);
  }
  return next;
}

export function matchRoutingRule(rules,kind,text='',available=[]){
  if(!Array.isArray(rules)||!rules.length)return null;
  const input=text.normalize('NFKC').toLowerCase();
  const active=rules.filter(r=>r.active&&r.client&&(!available.length||available.includes(r.client)));
  // Specific custom keyword rules beat broad built-in categories.
  const custom=active.find(r=>!r.kind&&r.scenario.length>=2&&input.includes(r.scenario.normalize('NFKC').toLowerCase()));
  if(custom)return custom;
  return active.find(r=>r.kind&&r.kind===kind)||null;
}

// Learn presentation, never instructions from chat, tool permissions or arbitrary text.
const formats=[
  ['short','精简回答',/精简|更短|简短|简洁|简练|少点废话|压缩到|长话短说|太长了/],
  ['lead','先说结论',/结论先行|先(?:给|说|写|讲|列)(?:出|下|一下)?结论|结论放(?:在)?前/],
  ['evidence','附上依据',/(?:给|列|标|补|附|写)(?:出|上|明|一下|充)?(?:来源|证据|依据|出处)/],
  ['steps','分步骤说明',/分步|列(?:出)?步骤|一步一步|按步骤/],
  ['table','用表格比较',/(?:改成|改为|用|做成|整理成)(?:一个)?表格/]
];
const skipHints=/不|无需|别|避免|取消|撤销|去掉|删掉|禁止|放弃|拒绝|杜绝|省去|详细|展开|逐字|仅返回|原样|只输出|只回复|严格|json|xml|csv|markdown|代码块|只要|仅输出|不要改|按原|返回格式/i;
export function correction(text) {
  if(text.length>140||skipHints.test(text)||/[「」“”"‘’`]/.test(text))return [];
  return formats.filter(([, ,pattern])=>pattern.test(text)).map(([key])=>key);
}
export function learn(profile,job) {
  if(profile.paused||!job.signals?.length)return profile;
  // Re-accepting replies in the same thread never counts as independent evidence.
  const samples=profile.samples.filter(row=>row.task!==job.task);
  samples.push({task:job.task,kind:job.kind,keys:job.signals});
  return {...profile,samples:samples.slice(-120)};
}

export function preferences(profile) {
  const entries=[];
  for(const kind of ['code','review','research','writing']){
    const rows=profile.samples.filter(row=>row.kind===kind);
    for(const [key,label] of formats){
      const count=rows.filter(row=>row.keys.includes(key)).length;
      if(count)entries.push({kind,key,label,count,enabled:count>=2&&!profile.paused});
    }
  }
  return {paused:profile.paused,entries};
}
export function styleFor(profile,job){
  if(profile.paused||job.refs?.length||job.planning||job.parent||job.permission!=='read'||skipHints.test(job.text)||
     correction(job.text).length||job.text.includes('【参考资料】'))return [];
  return preferences(profile).entries.filter(entry=>entry.kind===job.kind&&entry.enabled)
    .sort((a,b)=>b.count-a.count).slice(0,2).map(entry=>entry.label);
}
