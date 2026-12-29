import {DatabaseSync} from 'node:sqlite';
import {lstatSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';

// Keep only continuation coordinates and review evidence. A separate database holds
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
    const write=db.prepare('INSERT OR REPLACE INTO turns VALUES (?,?)');
    return {
      save({id,root,client,kind,session,state,parent,task,created,decisions,feedback,archived,ended,device,inode,lock}) {
        write.run(id,JSON.stringify({id,root,client,kind,session,state,parent,task,created,decisions,feedback,archived,ended,device,inode,lock}));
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
  for(const row of rows) {
    if(!row.created || now-row.created>7*86400000 || row.created>now)continue;
    const key=row.task||row.id;
    let item=tasks.get(key);
    if(!item)tasks.set(key,item={...row,decisions:0});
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
  return {routing,accepted,first,decisions,corrections,tasks:tasks.size};
}
