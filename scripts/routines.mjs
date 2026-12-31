import {randomUUID,createHash} from 'node:crypto';
import {parseRoutine,consequential,operation,category} from '../desk/work.js';

export function nextDue(spec,now){
  if(spec.mode==='interval')return now+spec.minutes*60000;
  if(spec.mode==='commit')return null;
  const d=new Date(now);
  d.setHours(spec.hour,spec.minute,0,0);
  while(+d<=now||!spec.days.includes(d.getDay()))d.setDate(d.getDate()+1);
  return +d;
}

function scope(spec){
  const goal=spec?.goal;
  if(!goal||spec.invalid||consequential(goal)||/提交代码|批量|付款|授权|登录|密码|令牌|密钥|token\s*[=:]|api[_-]?key|[\r\n]|清库|删库|重置|清空|转账|外发|发布|分享|发给|推送|合并|部署|上传|生产|上线|支付|通知群|\b(?:commit|push|send|publish|deploy|release|delete)\b/iu.test(goal))return;
  const edit=operation(goal)==='ask'&&/^(?:请|帮我|自动|定时|都|为我)*(?:修复|修改文件|写入|生成文件|保存到|更新文件|执行测试|跑测试|运行测试)/u.test(goal);
  if(/提交/.test(goal)&&(edit||/并提交|自动提交/.test(goal)))return;
  return edit?'ask':'read';
}

// Persist explicitly requested definitions separately from conversation history.
// Claim the occurrence before launch. Restart never replays an uncertain write.
export function routines({ledger,resolve,head,pollHead,dispatch,busy,changed,clock=Date.now}){
  const entries=new Map((ledger?.routines?.()||[]).map(row=>[row.id,row]));
  function save(row){
    ledger?.saveRoutine?.(row);
    entries.set(row.id,row);
    changed();
  }
  function create(text,dir,full){
    const spec=parseRoutine(text);
    const permission=scope(spec);
    if(!permission||!dir||dir.inbox||text.length>1000||/[\r\n]/u.test(text))
      throw Error('持续工作需要明确的项目、周期和安全范围，最短间隔 10 分钟。');
    const {root,device,inode,lock}=dir;
    if([...entries.values()].some(row=>row.root===root&&row.text===text))return;
    if(entries.size>=32)throw Error('请先清理不再使用的持续工作');
    const revision=spec.mode==='commit'?head(root):'';
    if(spec.mode==='commit'&&!revision)throw Error('此目录无法获取提交记录');
    save({id:randomUUID(),text,root,device,inode,lock,permission,full,
      next:nextDue(spec,clock()),revision,failures:0,paused:false});
  }
  function run(row,manual,now,observed){
    if(row.running||row.paused&&!manual)return;
    const spec=parseRoutine(row.text);
    if(!spec||scope(spec)!==row.permission)return save({...row,paused:true,reason:'范围需要重新核对'});
    if(!manual&&row.next&&row.next>now)return;
    const dir=resolve(row);
    if(!dir)return save({...row,paused:true,reason:'项目目录已改变或不可用'});
    if(busy(dir)){
      if(manual)throw Error('项目正在使用中或工具暂不可用');
      return;
    }
    const revision=spec.mode==='commit'?(observed??head(dir.root)):'';
    if(spec.mode==='commit'&&(!revision||revision===row.revision&&!manual))return;
    const id=randomUUID();
    const claimed={...row,running:id,revision,last:now,next:nextDue(spec,now),reason:''};
    save(claimed);
    try{
      dispatch(dir,{action:'submit',id,automatic:true,briefing:true,permission:row.permission,
        allow:row.full,kind:category(spec.goal),text:spec.goal},row.id);
    }catch{
      save({...claimed,running:null,paused:true,reason:'未能启动，请核对项目和工具'});
    }
  }
  function finish(job){
    const row=entries.get(job.routineId);
    if(!row||row.running!==job.task)return;
    const ok=job.state==='review'&&job.outcome==='result'&&!job.clipped;
    const digest=ok?createHash('sha256').update(job.brief.headline+'\n'+job.brief.evidence).digest('hex'):'';
    job.quiet=ok&&row.permission==='read'&&(digest===row.digest||/^无变化[。.]?$/.test(job.brief.headline));
    const failures=ok?0:row.failures+1;
    const moved=row.permission==='ask'&&row.revision&&(job.gitHead||head(row.root))!==row.revision;
    const paused=!!moved||row.paused||(!ok&&(row.permission==='ask'||job.outcome==='choice'||failures>=3));
    save({...row,digest:ok?digest:row.digest,running:null,failures,paused,reason:moved?'运行期间提交已变化，已暂停':ok?'':paused?'已暂停，请核对上次结果':'本次未完成'});
  }
  function control(id,op){
    const row=entries.get(id);
    if(!row)throw Error('持续工作不存在');
    if(op==='remove'){ledger?.removeRoutine?.(id);entries.delete(id);changed();}
    else if(op==='pause')save({...row,paused:true});
    else if(op==='resume')save({...row,paused:false,failures:0,reason:'',next:nextDue(parseRoutine(row.text),clock())});
    else if(op==='run')run(row,true,clock());
    else throw Error('未知操作');
  }
  for(const row of entries.values())if(row.running)save({...row,running:null,paused:true,reason:'上次运行中断，请先核对现场'});
  // Poll each Git root once per tick off the foreground queue. A pause,
  // removal, replacement or manual run invalidates any outstanding read.
  let closed=false;
  const checking=new Set();
  function tick(){
    if(closed)return;
    const now=clock(),reads=new Map();
    for(const row of entries.values()){
      if(row.paused||row.running||checking.has(row.id))continue;
      if(!pollHead||!row.revision){run(row,false,now);continue;}
      if(!resolve(row)){save({...row,paused:true,reason:'项目目录已改变或不可用'});continue;}
      if(!reads.has(row.root))reads.set(row.root,pollHead(row.root));
      checking.add(row.id);
      reads.get(row.root).then(revision=>{
        if(!closed&&entries.get(row.id)===row&&revision&&revision!==row.revision)run(row,false,now,revision);
      }).catch(()=>{}).finally(()=>checking.delete(row.id));
    }
  }
  return {create,control,finish,tick,close(){closed=true;},
    owns:job=>entries.get(job.routineId)?.running===job.task,
    list:()=>[...entries.values()].map(({id,text,root,permission,last,next,paused,running,reason})=>({id,text,root,permission,last,next,paused,running,reason}))};
}
