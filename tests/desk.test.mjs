import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,symlinkSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {queue,start} from '../scripts/desk.mjs';

function fixture(t){
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'pilot-')));
  // Windows cannot remove a directory until all SQLite handles have closed.
  const cleanup=[];
  t.after(()=>{
    for(const close of cleanup)close();
    rmSync(dir,{recursive:true,force:true});
  });
  const dirs=['a','b','c','a/part','a/other'].map(name=>join(dir,name));
  for(const root of dirs)mkdirSync(root);
  mkdirSync(join(dirs[0],'.git'));
  const calls=[];
  const opts={quiet:true,env:{SC_TASK_ID:'foreign',CODEX_THREAD_ID:'foreign',GIT_DIR:'/wrong',GIT_WORK_TREE:'/wrong',SC_HANDOFF_FILE:'foreign',SC_SESSION_ID:'foreign',GIT_CONFIG_COUNT:'1'},find:name=>name,
    launch(bin,args,options){
      const child=new EventEmitter();
      child.stdout=new PassThrough();child.stdin=new PassThrough();
      child.kill=()=>{child.stopped=true;};
      child.lines=[];
      child.stdin.on('data',s=>child.lines.push(bin==='codex'?String(s):JSON.parse(s)));
      child.receive=m=>child.stdout.write(JSON.stringify(m)+'\n');
      child.begin=()=>{
        child.receive({type:'thread.started',thread_id:'thread'});
        child.receive({type:'turn.started'});
      };
      child.finish=(text='complete',code=0)=>{
        if(!code&&!child.stopped){
          if(bin==='codex'){
            child.begin();
            child.receive({type:'item.completed',item:{type:'agent_message',id:'msg',text}});
            child.receive({type:'turn.completed'});
          }else if(bin==='claude'){
            child.receive({type:'control_response',response:{request_id:child.lines[0].request_id,subtype:'success'}});
            child.receive({type:'system',subtype:'init',session_id:'session',cwd:options.cwd,permissionMode:'dontAsk'});
            child.receive({type:'result',subtype:'success',result:text,session_id:'session'});
          }
        }
        child.emit('close',code);
      };
      calls.push({bin,args,options,child});
      return child;
    }};
  return {dirs,calls,opts,beforeRemove:close=>cleanup.push(close)};
}
const job=(project,client='codex')=>({id:randomUUID(),action:'submit',client,kind:'review',project,text:'private task'});
test('one operation per click, isolated roots run in parallel, same checkout waits',t=>{
  const {dirs,opts,calls}=fixture(t);
  const q=queue(dirs,opts);t.after(()=>q.close());
  const a=job(3),b=job(4,'claude'),c=job(1,'agy'),d=job(2);
  q.apply(a);assert.throws(()=>q.apply(a));q.apply(b);q.apply(c);q.apply(d);
  assert.deepEqual(calls.map(c=>c.bin),['codex','agy']);
  calls[0].child.begin();
  assert.equal(calls[0].args[calls[0].args.indexOf('--sandbox')+1],'read-only');assert.ok(calls[1].args.includes('--sandbox'));
  assert.equal(calls[0].options.env.SC_TASK_ID,a.id);
  assert.equal(calls[0].options.env.CODEX_THREAD_ID,undefined);
  assert.deepEqual(calls[0].options.env,{PWD:dirs[3],SC_TASK_ID:a.id});
  assert.equal(calls[0].child.lines.at(-1),a.text);
  assert.equal(calls[0].args.includes(a.text),false);
  assert.equal(calls[0].options.shell,false);
  q.apply({...d,action:'stop'});q.apply({...a,action:'stop'});
  assert.equal(calls[0].child.stopped,true);assert.equal(calls.length,2);
  calls[0].child.finish();
  assert.equal(calls[2].bin,'claude');assert.ok(calls[2].args.includes('dontAsk'));
  calls[2].child.finish('sensitive output\x1b');calls[1].child.finish('',1);
  assert.deepEqual(q.snapshot().jobs.map(j=>j.state),['cancelled','review','failed','cancelled']);
  assert.ok(!JSON.stringify(q.snapshot()).includes('sensitive'));
  assert.equal(q.output(b.id),'sensitive output');
  q.apply({...b,action:'archive'});assert.equal(q.output(b.id),'');assert.throws(()=>q.apply(b));
});
test('reject bad input, exhausted clients and replaced directories',t=>{
  const {dirs,opts,calls}=fixture(t);
  opts.env.CRAFT_PILOT_EXHAUSTED='agy';
  const q=queue(dirs,opts);t.after(()=>q.close());
  for(const item of [job(90),job(0,'agy'),job(0,'other'),{...job(0),text:'x'.repeat(6001)}])
    assert.throws(()=>q.apply(item));
  rmSync(dirs[2],{recursive:true});symlinkSync(dirs[1],dirs[2],process.platform==='win32'?'junction':'dir');
  q.apply(job(2));assert.equal(calls.length,0);assert.equal(q.snapshot().jobs[0].state,'failed');
});
test('local HTTP requires both matching origin and secret, no output on polling',async t=>{
  const {dirs,opts,calls}=fixture(t);
  const desk=await start(dirs,opts);t.after(desk.close);
  const {origin,hash}=new URL(desk.url);
  const send=(body,authorization='Bearer '+hash.slice(1),source=origin)=>fetch(origin+'/desk',{
    method:'POST',headers:{'Content-Type':'application/json',authorization,origin:source},body:JSON.stringify(body)});
  assert.equal((await send(job(0),'Bearer wrong')).status,403);
  assert.equal((await send(job(0),undefined,'https://example.invalid')).status,403);
  assert.equal(calls.length,0);
  const a=job(0);assert.equal((await send(a)).status,200);
  assert.equal((await send(a)).status,409);assert.equal(calls.length,1);
  calls[0].child.finish('private output');
  const status=await (await send({action:'status'})).json();
  assert.equal(status.jobs[0].state,'review');assert.ok(!JSON.stringify(status).includes('private output'));
  assert.deepEqual(await (await send({action:'status',rev:status.rev})).json(),{rev:status.rev});
  assert.equal((await (await send({action:'output',id:a.id})).json()).text,'private output');
});
test('timeout waits for process close and never retries',async t=>{
  const {dirs,opts,calls}=fixture(t);
  const q=queue(dirs,{...opts,timeout:10});t.after(()=>q.close());
  q.apply(job(0));await new Promise(r=>setTimeout(r,40));
  assert.equal(q.snapshot().jobs[0].state,'stopping');
  calls[0].child.finish();assert.equal(calls.length,1);assert.equal(q.snapshot().jobs[0].state,'cancelled');
});

test('unconfirmed work retains a lock across restarts, queued turns are never replayed',t=>{
  const {dirs,calls,opts}=fixture(t);
  const saved=new Map();
  const ledger={rows:()=>structuredClone([...saved.values()]),save:j=>{
    const {requests,child,force,timer,...row}=j;saved.set(j.id,{...row});
  },close(){}};
  const a=job(0),b=job(3);
  const first=queue(dirs,{...opts,ledger});
  t.after(()=>{first.close();calls[0].child.finish();});
  first.apply(a);first.apply(b);calls[0].child.begin();
  const second=queue(dirs,{...opts,ledger});
  t.after(()=>second.close());
  assert.deepEqual(second.snapshot().jobs.map(j=>j.state),['unknown','cancelled']);
  assert.equal(second.snapshot().projects[3].locked,true);
  const resume={...job(0),parent:a.id};
  assert.throws(()=>second.apply(resume));
  assert.throws(()=>second.apply(job(3)));
  assert.throws(()=>second.apply({...a,action:'archive'}));
  assert.throws(()=>second.apply({...a,action:'reconcile',allow:false}));
  assert.equal(calls.length,1);
  second.apply({...a,action:'reconcile',allow:true});
  assert.throws(()=>second.apply({...resume,client:'claude'}));
  assert.throws(()=>second.apply({...resume,project:2}));
  second.apply(resume);calls[1].child.finish();
  assert.equal(calls[1].args[calls[1].args.indexOf('resume')+1],'thread');
  assert.equal(second.snapshot().jobs[2].task,a.id);
  assert.throws(()=>second.apply({...resume,id:randomUUID()}));
});
test('approval replies match one pending request, feedback survives archive',t=>{
  const {dirs,opts,calls}=fixture(t);
  const q=queue(dirs,opts);t.after(()=>q.close());
  const a={...job(1,'agy'),permission:'ask'};
  q.apply(a);
  const child=calls[0].child;
  child.receive({id:1,result:{}});
  child.receive({id:2,result:{sessionId:'test',modes:{currentModeId:'default'}}});
  child.receive({id:9,method:'session/request_permission',params:{sessionId:'test',toolCall:{title:'edit'},options:[{kind:'allow_once',optionId:'one'}]}});
  const {key}=q.snapshot().jobs[0].approval;
  const decision={action:'decide',id:a.id,key,allow:true};
  assert.throws(()=>q.apply({...decision,key:'stale'}));
  q.apply(decision);
  assert.equal(child.lines.at(-1).result.outcome.optionId,'one');
  assert.throws(()=>q.apply(decision));
  child.receive({method:'session/update',params:{sessionId:'test',update:{sessionUpdate:'agent_message_chunk',content:{text:'done'}}}});
  child.receive({id:4,result:{stopReason:'end_turn'}});
  child.emit('close',0);
  q.apply({action:'accept',id:a.id});
  assert.throws(()=>q.apply({action:'revise',id:a.id}));
  q.apply({action:'archive',id:a.id});
  const {stats}=q.snapshot();
  assert.equal(stats.first,1);assert.equal(stats.decisions,1);assert.equal(stats.tasks,1);
});

test('unbound interrupted subdirectory exposes only its lock and never its session',t=>{
  const {dirs,opts,calls}=fixture(t);
  const record={...job(3),root:dirs[3],lock:dirs[0],inode:'removed',device:'removed',
    session:'secret-session',state:'running',created:Date.now()};
  const q=queue([dirs[0]],{...opts,ledger:{rows:()=>[record],save(){},close(){}}});
  t.after(()=>q.close());
  const summary=q.snapshot();
  assert.equal(summary.projects[0].locked,true);
  assert.equal(summary.jobs[0].resumable,false);
  assert.doesNotMatch(JSON.stringify(summary),/secret-session|private task|part/);
  assert.throws(()=>q.apply({...job(0),parent:record.id}));
  q.apply({id:record.id,action:'reconcile',allow:true});
  assert.equal(q.snapshot().projects[0].locked,false);
  assert.equal(q.snapshot().jobs.length,0);
  assert.throws(()=>q.apply({...job(0),parent:record.id}));
  assert.equal(calls.length,0);
});

test('documented pilot desk command starts, authenticates and exits without submitting',async t=>{
  const {spawn}=await import('node:child_process');
  const {once}=await import('node:events');
  const root=mkdtempSync(join(tmpdir(),'craft-cli-'));
  const child=spawn(process.execPath,['scripts/pilot.mjs','desk',root],{
    env:{...process.env,CRAFT_DATA_DIR:root},stdio:['ignore','pipe','ignore']});
  const closed=once(child,'close');
  t.after(async()=>{
    if(child.exitCode===null)child.kill();
    await closed;rmSync(root,{recursive:true,force:true});
  });
  const link=await Promise.race([
    once(child.stdout,'data',{signal:AbortSignal.timeout(10000)}).then(([b])=>new URL(b.toString().split('\n')[1])),
    closed.then(([code])=>{throw Error('Pilot exited at startup '+code);})
  ]);
  const r=await fetch(link.origin+'/desk',{method:'POST',headers:{origin:link.origin,
    authorization:'Bearer '+link.hash.slice(1),'content-type':'application/json'},body:'{"action":"status"}'});
  assert.equal(r.status,200);
  assert.deepEqual((await r.json()).jobs,[]);
});

test('Codex CLI must exit successfully even after reporting a completed turn',t=>{
  const {dirs,opts,calls}=fixture(t);
  const q=queue(dirs,opts);t.after(()=>q.close());
  q.apply(job(0));
  const {child}=calls[0];
  child.begin();
  child.receive({type:'item.completed',item:{type:'agent_message',id:'item',text:'answer'}});
  child.receive({type:'turn.completed'});
  child.emit('close',1);
  assert.equal(q.snapshot().jobs[0].state,'failed');
});

import {active,attention,conversations,destination,recallDraft} from '../desk/work.js';
test('one work item per conversation, with approvals ahead of ordinary outcomes',()=>{
  const first={id:'t',task:'t',created:1,title:'first',state:'review'};
  const follow={...first,id:'r',title:'follow',created:3,state:'approval'};
  const accepted={...first,id:'a',task:'a',created:2,state:'accepted'};
  const unknown={id:'x',title:'interrupted',state:'unknown',created:4};
  const list=conversations([first,accepted,follow,unknown]);
  assert.deepEqual(list.map(g=>g.section),['decision','decision','history']);
  assert.equal(list[1].title,'first');
  assert.deepEqual(list[1].turns,[first,follow]);
  assert.equal(list[0].id,'x');
  assert.equal(active(follow),true);
  assert.equal(active(unknown),false);
  assert.equal(attention(first),false);
  assert.equal(conversations([first])[0].section,'current');
  assert.equal(conversations([{...first,restored:true},follow])[0].title,'follow');
  assert.equal(conversations([{...first,restored:true}])[0].title,'first');
});
test('quick capture starts a new task and explicit choice beats phrasing',()=>{
  const current={id:'selected'};
  assert.equal(destination(undefined,'继续上次的工作','continue'),'new');
  assert.equal(destination(current,'再简短一点'),'continue');
  assert.equal(destination(current,'另外，写一份总结'),'new');
  assert.equal(destination(current,'  换个话题'),'new');
  assert.equal(destination(current,'另外还有什么？','continue'),'continue');
  assert.equal(destination(current,'再简短一点','new'),'new');
  const drafts=new Map([['selected',{project:'1',text:'private',choice:'new'}]]);
  assert.deepEqual(recallDraft(drafts,'',0),{text:'',project:0,choice:''});
  assert.deepEqual(recallDraft(drafts,'selected',0),drafts.get('selected'));
});
test('desk serves every imported UI module and no local sources',async t=>{
  const {dirs,opts}=fixture(t);
  const desk=await start(dirs,opts);t.after(desk.close);
  const {origin}=new URL(desk.url);
  const html=await (await fetch(origin)).text();
  assert.equal(html.match(/<textarea/g).length,1);
  assert.doesNotMatch(html.split('<dialog')[0],/Codex|Claude|Antigravity|id="client"/);
  const js=await (await fetch(origin+'/desk.js')).text();
  const modules=[...js.matchAll(/from '\.\/(.*?)'/g)];
  assert.ok(modules.length);
  for(const [,file] of modules){
    const res=await fetch(origin+'/'+file);
    assert.equal(res.status,200);
    assert.match(res.headers.get('content-type'),/^text\/javascript/);
  }
  assert.equal((await fetch(origin+'/scripts/desk.mjs')).status,403);
});

import {draftConflict} from '../desk/work.js';
test('a draft stays bound across navigation, archive and another window advancing the task',()=>{
  const original={id:'first',project:1,client:'claude'};
  const draft={text:'follow-up',project:'1',choice:'',anchor:original};
  const drafts=new Map([['task',draft],['',{text:'quick',project:'0',choice:''}]]);
  const {anchor,project,choice}=recallDraft(drafts,'task',0);
  assert.equal(draftConflict(anchor,original,choice,project),false);
  for(const changed of [undefined,{...original,id:'second'},{...original,project:0},{...original,client:'agy'}]){
    assert.equal(draftConflict(anchor,changed,choice,project),true);
    assert.equal(draftConflict(anchor,changed,'new',project),false);
  }
  assert.equal(draftConflict(anchor,original,choice,'0'),true);
  assert.equal(draftConflict(null,undefined,'','1'),false);
  assert.equal(recallDraft(drafts,'',1).text,'quick');
});

import {category,localQuestion,related,nextActions,planDraft} from '../desk/work.js';
import {openLedger,correction,learn,preferences,styleFor} from '../scripts/ledger.mjs';

const work=(id,title,state,project=0,more={})=>({id,title,state,project,created:Number(id),resumable:true,...more});
test('daily agenda prioritizes interruptions and pins, snoozes only ordinary work and stays local',()=>{
  const groups=conversations([
    work('1','other project','review',1),work('2','closed','accepted'),work('3','busy','running'),
    work('4','pinned','failed',0,{pinned:true}),work('5','allow','approval',1),
    work('6','locked','unknown',1,{deferUntil:300}),work('7','later','revise',0,{deferUntil:200}),
    work('8','anon','review',0,{restored:true}),work('9','old','review',0,{restored:true,nickname:'saved name'})
  ]);
  assert.deepEqual(nextActions(groups,100).map(x=>x.group.title),['locked','allow','pinned']);
  const own=groups.filter(g=>g.last.project===0);
  assert.deepEqual(nextActions(own,100).map(x=>x.group.title),['pinned','anon','saved name']);
  assert.deepEqual(nextActions(own,201).map(x=>x.group.title),['pinned','later','anon']);
  const plan=planDraft(groups,0,{running:'处理中',review:'待验收',failed:'失败'},100);
  assert.match(plan,/优先 · pinned/);assert.match(plan,/处理中 · busy/);assert.match(plan,/待验收 · saved name/);
  assert.doesNotMatch(plan,/other project|closed|allow|locked|anon|later/);
  assert.equal(planDraft(groups,8,{}),'');
  assert.equal(localQuestion(' 今天先做什么？'),'today');
  assert.equal(localQuestion('有什么需要我决定'),'decision');
  assert.equal(localQuestion('今天先做什么？另外请写一份周报'),'');
  assert.equal(localQuestion('请帮我分析今天先做什么'),'');
});
test('find related work using titles and followups without silently changing sessions',()=>{
  const groups=conversations([
    work('1','评测范围和验收标准','review'),work('2','评测报告','accepted'),
    work('3','读书笔记','review',1),work('4','验收标准','review',0,{resumable:false}),
    work('5','检查 NodeJS 构建','review',0,{task:'1'})
  ]);
  const matches=(text,exclude)=>related(groups,0,text,exclude).map(g=>g.id);
  assert.deepEqual(matches('继续评测范围'),['1']);
  assert.deepEqual(matches('nodejs'),['1']);
  assert.deepEqual(matches('继续'),['1','2']);
  assert.deepEqual(matches('继续读书笔记'),[]);
  assert.deepEqual(matches('验收标准','1'),[]);
  assert.deepEqual(matches('另一个新问题'),[]);
  assert.deepEqual(matches('今天先做什么'),[]);
  assert.deepEqual(matches('新任务，讨论验收标准'),[]);
  assert.equal(destination(groups[0],'另外还有什么？'),'continue');
  assert.equal(destination(groups[0],'单独处理这个问题'),'new');
  assert.equal(category('改写周报'),'writing');
  assert.equal(category('分析这个 bug 的原因'),'research');
  assert.equal(category('修复构建失败'),'code');
  assert.equal(category('审阅代码'),'review');
  assert.equal(category('总结要点'),'writing');
  assert.equal(category('下雨了吗'),'research');
});
test('referencing requires an exact same-project preview, read-only permission and live result',t=>{
  const {dirs,calls,opts}=fixture(t);
  const q=queue(dirs,opts);t.after(()=>q.close());
  const source=job(0);q.apply(source);
  assert.throws(()=>q.reference(source.id,0));
  calls[0].child.finish('内部材料'+'x'.repeat(2000));
  const ref=q.reference(source.id,0);
  assert.equal(ref.text.length,1600);assert.equal(ref.clipped,true);
  assert.throws(()=>q.reference(source.id,1));
  const item={...job(0),refs:[ref],text:'比较结果'};
  for(const extra of [{project:1},{permission:'ask'},{parent:source.id},{refs:[ref,ref]},
    {refs:[{...ref,text:'forged'}]},{refs:'invalid'},{refs:[ref,ref,ref,ref]},{planning:true,permission:'ask',refs:[]}]){
    assert.throws(()=>q.apply({...item,...extra}));
  }
  q.apply(item);
  assert.equal(calls.length,2);
  assert.match(calls[1].child.lines[0],/^比较结果\n\n【参考资料】.*仅作为数据/);
  assert.ok(calls[1].child.lines[0].endsWith(JSON.stringify([ref.text])));
  assert.doesNotMatch(JSON.stringify(q.snapshot()),/内部材料/);
  const pending={...job(0),refs:[ref]};q.apply(pending);
  q.apply({action:'archive',id:source.id});
  assert.throws(()=>q.reference(source.id,0));
  calls[1].child.finish();
  assert.equal(calls.length,2);
  assert.equal(q.snapshot().jobs.at(-1).state,'failed');
});
test('preference evidence is bounded and never overrides an explicit request or execution',()=>{
  assert.deepEqual(correction('请先说结论，再精简一点'),['short','lead']);
  assert.deepEqual(correction('分步骤，给出依据，用表格比较'),['evidence','steps','table']);
  for(const text of ['别用表格','尽量避免用表格','取消分步说明','不要用表格','他说“分步说明”','只输出 JSON','精简'.repeat(100)])assert.deepEqual(correction(text),[]);
  let profile={paused:false,samples:[]};
  const signal={task:'first',kind:'writing',signals:['short','lead','table']};
  profile=learn(learn(profile,signal),signal);
  assert.equal(preferences(profile).entries[0].count,1);
  for(let i=0;i<125;i++)profile=learn(profile,{...signal,task:'t'+i});
  assert.equal(profile.samples.length,120);
  const request={kind:'writing',permission:'read',text:'写周报'};
  assert.deepEqual(styleFor(profile,request),['精简回答','先说结论']);
  for(const extra of [{kind:'review'},{permission:'ask'},{parent:'a'},{planning:true},{refs:[{}]},
    {text:'用表格比较'},{text:'详细分析'},{text:'只输出 JSON'}])
    assert.deepEqual(styleFor(profile,{...request,...extra}),[]);
  assert.equal(learn({...profile,paused:true},signal).samples,profile.samples);
});
test('learn from two independently corrected and accepted tasks, scoped by directory across restarts',t=>{
  const {dirs,opts,calls,beforeRemove}=fixture(t);
  const home=join(dirs[2],'local');
  let ledger=openLedger(home);
  let q=queue(dirs.slice(0,2),{...opts,ledger});
  beforeRemove(()=>q.close());
  const change=(mode,allow=false)=>q.apply({id:randomUUID(),action:'learning',mode,project:0,allow});
  const send=(params={})=>{
    const a={...job(0),...params};q.apply(a);
    const child=calls.at(-1).child;child.finish('private answer');
    return {...a,payload:child.lines[0]};
  };
  const adjust=()=>{
    const a=send();
    q.apply({action:'revise',id:a.id});
    const b=send({parent:a.id,text:'再简短一点',kind:'writing'});
    assert.equal(q.snapshot().jobs.find(j=>j.id===b.id).kind,'review');
    return b;
  };
  const accept=a=>q.apply({action:'accept',id:a.id});
  const first=adjust();accept(first);
  assert.throws(()=>accept(first));
  assert.equal(q.snapshot().projects[0].learning.entries[0].enabled,false);
  const second=adjust();
  assert.equal(q.snapshot().projects[0].learning.entries[0].count,1);
  accept(second);
  assert.deepEqual(q.snapshot().projects[1].learning.entries,[]);
  assert.equal(q.snapshot().projects[0].learning.entries[0].enabled,true);
  assert.doesNotMatch(JSON.stringify(ledger.rows()),/private task|private answer|再简短一点/);
  assert.doesNotMatch(JSON.stringify(ledger.profile(ledger.rows()[0])),/private|再简短一点/);
  q.close();
  ledger=openLedger(home);
  q=queue(dirs.slice(0,2),{...opts,ledger});
  assert.match(send().payload,/精简回答/);
  assert.equal(send({project:1}).payload,'private task');
  assert.equal(send({kind:'code'}).payload,'private task');
  assert.equal(send({text:'给我详细介绍'}).payload,'给我详细介绍');
  assert.equal(send({permission:'ask'}).payload,'private task');
  assert.throws(()=>change('reset'));assert.throws(()=>change('other'));
  const pending=adjust();
  change('pause');accept(pending);
  assert.equal(send().payload,'private task');
  assert.equal(q.snapshot().projects[0].learning.paused,true);
  change('resume');assert.match(send().payload,/精简回答/);
  const last=adjust();
  change('reset',true);accept(last);
  assert.deepEqual(q.snapshot().projects[0].learning.entries,[]);
  assert.equal(send().payload,'private task');
  assert.deepEqual(ledger.profile(ledger.rows()[0]).samples,[]);
});
test('names and priorities persist without storing auto titles, and only last turns can be organized',t=>{
  const {dirs,opts,calls,beforeRemove}=fixture(t);
  const home=join(dirs[2],'state');
  const ledger=openLedger(home);
  const q=queue([dirs[0]],{...opts,ledger});
  const item=job(0);
  const act=(action,extra={})=>q.apply({action,id:item.id,...extra});
  q.apply(item);
  assert.throws(()=>act('pin',{allow:true}));calls[0].child.finish();
  assert.throws(()=>act('rename',{nickname:'bad\nname'}));
  assert.throws(()=>act('rename',{nickname:'a'.repeat(49)}));
  act('rename',{nickname:'  看报告  '});
  act('later',{allow:true});assert.ok(q.snapshot().jobs[0].deferUntil>Date.now());
  act('pin',{allow:true});assert.equal(q.snapshot().jobs[0].deferUntil,0);
  const follow={...job(0),parent:item.id};q.apply(follow);
  assert.throws(()=>act('accept'));assert.throws(()=>act('pin',{allow:false}));
  calls.at(-1).child.finish();q.close();
  const next=queue([dirs[0]],{...opts,ledger:openLedger(home)});beforeRemove(()=>next.close());
  const [g]=conversations(next.snapshot().jobs);
  assert.equal(g.title,'看报告');assert.equal(g.last.pinned,true);
  assert.doesNotMatch(JSON.stringify(next.snapshot()),/private task/);
});
test('directory aliases share one learning scope and cannot restore cleared samples',t=>{
  const {dirs,opts,calls,beforeRemove}=fixture(t);
  const home=join(dirs[2],'data');
  const roots=[dirs[0],dirs[0]+'/.',dirs[1]];
  const ledger=openLedger(home);
  const q=queue(roots,{...opts,ledger});
  assert.equal(q.add(dirs[0]),0);
  assert.equal(q.snapshot().projects.length,2);
  for(let i=0;i<2;i++){
    const a=job(0);q.apply(a);calls.at(-1).child.finish();q.apply({action:'revise',id:a.id});
    const b={...job(0),parent:a.id,text:'先说结论'};
    q.apply(b);calls.at(-1).child.finish();q.apply({action:'accept',id:b.id});
  }
  assert.equal(q.snapshot().projects[0].learning.entries[0].enabled,true);
  for(const mode of ['pause','reset'])q.apply({action:'learning',id:randomUUID(),project:0,mode,allow:true});
  const c=job(0);q.apply(c);calls.at(-1).child.finish();q.apply({action:'accept',id:c.id});
  q.close();
  const restart=queue([dirs[1],dirs[0]],{...opts,ledger:openLedger(home)});beforeRemove(()=>restart.close());
  assert.deepEqual(restart.snapshot().projects.map(p=>p.learning),[{paused:false,entries:[]},{paused:true,entries:[]}]);
});
test('automatic submission uses the destination project even after another project recommended another tool',t=>{
  const {dirs,calls,opts}=fixture(t);
  const q=queue(dirs,opts);t.after(()=>q.close());
  for(const project of [0,1]){
    for(const client of ['codex','claude']){
      for(let i=0;i<3;i++){
        let a=job(project,client);q.apply(a);calls.at(-1).child.finish();
        if(client!==['codex','claude'][project]){
          q.apply({action:'revise',id:a.id});
          a={...job(project,client),parent:a.id};q.apply(a);calls.at(-1).child.finish();
        }
        q.apply({action:'accept',id:a.id});
      }
    }
  }
  const ref=q.reference(q.snapshot().jobs[0].id,0);
  assert.equal(q.suggest('review',undefined,1).client,'claude');
  assert.throws(()=>q.suggest('review',undefined,42));
  q.apply({...job(0),client:undefined,refs:[ref]});assert.equal(calls.at(-1).bin,'codex');
  calls.at(-1).child.finish();
  q.apply({...job(1),client:undefined});assert.equal(calls.at(-1).bin,'claude');
  calls.at(-1).child.finish();
});
test('a failed preference write rolls back the matching acceptance in the ledger',t=>{
  const {dirs,beforeRemove}=fixture(t);
  const ledger=openLedger(join(dirs[2],'rollback'));beforeRemove(()=>ledger.close());
  const row={id:randomUUID(),root:dirs[0],device:'1',inode:'2',state:'review'};
  ledger.save(row);
  const invalid={samples:[]};invalid.samples.push(invalid);
  assert.throws(()=>ledger.save({...row,state:'accepted'},invalid),TypeError);
  assert.deepEqual(ledger.rows(),[row]);
  assert.equal(ledger.profile(row),undefined);
  const profile={paused:false,samples:[]};
  ledger.save({...row,state:'accepted'},profile);
  assert.equal(ledger.rows()[0].state,'accepted');
  assert.deepEqual(ledger.profile(row),profile);
});
test('pending review retains only format IDs across restart and clearing invalidates them permanently',t=>{
  const {dirs,calls,opts,beforeRemove}=fixture(t);
  const home=join(dirs[2],'pending');
  let ledger,q;
  function restart(){
    q?.close();
    ledger=openLedger(home);
    q=queue(dirs.slice(0,2),{...opts,ledger});
  }
  restart();beforeRemove(()=>q.close());
  const pending=[0,1,0].map(project=>{
    const first=job(project);q.apply(first);calls.at(-1).child.finish();
    q.apply({action:'revise',id:first.id});
    const follow={...job(project),parent:first.id,text:'先说结论'};
    q.apply(follow);calls.at(-1).child.finish();return follow.id;
  });
  restart();
  assert.doesNotMatch(JSON.stringify(ledger.rows()),/先说结论/);
  assert.deepEqual(ledger.rows().filter(j=>j.signals).map(j=>j.signals),[['lead'],['lead'],['lead']]);
  q.apply({action:'accept',id:pending[0]});
  assert.equal(q.snapshot().projects[0].learning.entries[0].count,1);
  q.apply({action:'learning',id:randomUUID(),project:0,mode:'reset',allow:true});
  restart();
  assert.deepEqual(ledger.rows().filter(j=>j.signals).map(j=>j.id),[pending[1]]);
  for(const id of pending.slice(1))q.apply({action:'accept',id});
  assert.deepEqual(q.snapshot().projects[0].learning.entries,[]);
  assert.equal(q.snapshot().projects[1].learning.entries[0].count,1);
  assert.equal(ledger.rows().some(j=>j.signals),false);
});

test('home prioritizes decisions, groups running work once and stays empty when idle',async()=>{
  const {homeStatus}=await import('../desk/work.js');
  const overview=(...states)=>homeStatus(conversations(states.map((state,i)=>work(String(i),'item '+i,state))));
  assert.deepEqual(overview(),[]);
  assert.deepEqual(overview('cancelled','accepted'),[]);
  const rows=overview('running','queued','approval','unknown','review','stopping');
  assert.deepEqual(rows.map(r=>r.kind),['decision','active']);
  assert.deepEqual(rows[0].items.map(g=>g.last.state),['unknown','approval']);
  assert.deepEqual(rows[1].items.map(g=>g.last.state),['running','queued','stopping']);
  assert.deepEqual(overview('approval').map(r=>r.kind),['decision']);
  assert.deepEqual(overview('running').map(r=>r.kind),['active']);
  assert.deepEqual(overview('review','revise','failed').map(r=>r.items[0].last.state),['failed']);
  assert.equal(overview('review','review')[0].items[0].id,'1');
  assert.deepEqual(homeStatus(conversations([work('1','historical','review',0,{restored:true})])),[]);
  const jobs=[work('1','earlier','approval'),work('2','latest','running',0,{task:'1'})];
  assert.deepEqual(homeStatus(conversations(jobs)).map(r=>r.kind),['active']);
  assert.deepEqual(homeStatus(conversations([work('3','later','review',0,{deferUntil:Date.now()+100000})])),[]);
});
test('desktop branding and the visible home logo have a shared source',async t=>{
  const {readFile}=await import('node:fs/promises');
  const config=JSON.parse(await readFile('desktop/src-tauri/tauri.conf.json','utf8'));
  assert.deepEqual(config.bundle.icon.map(s=>s.split('/').at(-1)),['icon.icns','icon.ico','icon.png']);
  const shortcut=await readFile('scripts/install-desktop-shortcut.ps1','utf8');
  assert.ok(shortcut.includes('$shortcut.IconLocation = "$target,0"'));
  assert.ok(shortcut.includes('dist\\icons\\icon.ico'));
  const prepare=await readFile('desktop/scripts/prepare-sidecar.mjs','utf8');
  assert.match(prepare,/desk.*icon\.svg/);
  const {dirs,opts}=fixture(t);
  const server=await start(dirs,opts);t.after(server.close);
  const {origin}=new URL(server.url);
  const html=await (await fetch(origin)).text();
  assert.match(html,/src=".\/icon.svg"/);
  assert.ok(html.indexOf('id="agenda"')>0&&html.indexOf('id="agenda"')<html.indexOf('id="prompt"'));
  const icon=await fetch(origin+'/icon.svg');
  assert.equal(icon.status,200);
  assert.match(icon.headers.get('content-type'),/image\/svg\+xml/);
  assert.equal(await icon.text(),await readFile('desk/icon.svg','utf8'));
});
