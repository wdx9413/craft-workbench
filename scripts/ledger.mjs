import {DatabaseSync} from 'node:sqlite';
import {lstatSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';

// Keep continuation metadata, explicit names and structured review evidence. A separate database holds
// an OS-backed lease so a second window cannot replay the first one's queue.
export function openLedger(root) {
  mkdirSync(root,{recursive:true,mode:0o700});
  const stat=lstatSync(root);
  if (!stat.isDirectory() || (process.getuid && (stat.uid!==process.getuid() || stat.mode&0o077)))
    throw Error('请选择本人私有的工作台数据目录');
  const lock=new DatabaseSync(join(root,'owner.sqlite'));
  let db;
  try {
    lock.exec('BEGIN EXCLUSIVE');
    db=new DatabaseSync(join(root,'tasks.sqlite'));
    db.exec('CREATE TABLE IF NOT EXISTS turns (id TEXT PRIMARY KEY, data TEXT NOT NULL)');
    const write=db.prepare('INSERT INTO turns VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data');
    db.exec('CREATE TABLE IF NOT EXISTS guidance (scope TEXT PRIMARY KEY, data TEXT NOT NULL)');
    db.exec('CREATE TABLE IF NOT EXISTS preferences (scope TEXT PRIMARY KEY, data TEXT NOT NULL)');
    const scope=({root,device,inode})=>JSON.stringify([root,device,inode]);
    const guideKey=dir=>dir?scope(dir):'personal';
    const getGuide=db.prepare('SELECT data FROM guidance WHERE scope=?');
    const putGuide=db.prepare('INSERT OR REPLACE INTO guidance VALUES (?,?)');
    const readProfile=db.prepare('SELECT data FROM preferences WHERE scope=?');
    const writeProfile=db.prepare('INSERT OR REPLACE INTO preferences VALUES (?,?)');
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
      save({id,root,client,kind,session,state,parent,task,created,decisions,feedback,archived,ended,device,inode,lock,nickname,pinned,deferUntil,signals,load,renewed,checkOf,outcome,filed,hasFiles},profile) {
        const row={id,root,client,kind,session,state,parent,task,created,decisions,feedback,archived,ended,device,inode,lock,nickname,pinned,deferUntil,load,renewed,checkOf,outcome,filed,hasFiles};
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

export function outcomes(rows, now=Date.now()) {
  const routing={}, tasks=new Map();
  let choices=0,blocks=0,repeatChoices=0;
  for(const row of rows) {
    if(!row.created || now-row.created>7*86400000 || row.created>now)continue;
    if(row.outcome==='blocked')blocks++;
    const key=row.task||row.id;
    let item=tasks.get(key);
    if(!item)tasks.set(key,item={...row,decisions:0,asked:0});
    if(row.outcome==='choice'){
      choices++;
      if(++item.asked===2)repeatChoices++;
    }
    item.decisions+=row.decisions||0;
    if(row.feedback==='revise')item.revised=true;
    if(row.feedback==='accept')item.accepted=true;
  }
  let corrections=0,decisions=0,accepted=0,first=0;
  for(const item of tasks.values()) {
    decisions+=item.decisions;
    if(item.revised)corrections++;
    if(!item.accepted)continue;
    const group=routing[item.kind]??={};
    const score=group[item.client]??={accepted:0,first:0,tokens:0,measured:0};
    accepted++;score.accepted++;
    if(!item.revised){first++;score.first++;}
  }
  return {routing,accepted,first,decisions,choices,repeatChoices,blocks,corrections,tasks:tasks.size};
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
