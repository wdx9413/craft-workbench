import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,symlinkSync,realpathSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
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
  assert.equal(calls[0].options.env.CRAFT_WORKBENCH_TASK_ID,a.id);
  assert.equal(calls[0].options.env.SC_TASK_ID,undefined);
  assert.equal(calls[0].options.env.CODEX_THREAD_ID,undefined);
  assert.deepEqual(calls[0].options.env,{PWD:dirs[3],CRAFT_WORKBENCH_TASK_ID:a.id,CRAFT_CTX_READ_ONLY:'1',CRAFT_TRACE:'off'});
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
  assert.equal(q.snapshot().stats.execution.interruptions,1);
  assert.equal(q.snapshot().stats.decisions,0);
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

test('a failed ledger write leaves a pending permission denial retryable and uncounted',t=>{
  const {dirs,opts,calls}=fixture(t);
  let fail=true;
  const ledger={rows:()=>[],close(){},save(row){if(fail&&row.decisions)throw Error('disk unavailable');}};
  const q=queue(dirs,{...opts,ledger});t.after(()=>q.close());
  const a={...job(0,'agy'),permission:'ask'};q.apply(a);
  const {child}=calls[0];
  child.receive({id:1,result:{}});
  child.receive({id:2,result:{sessionId:'one',modes:{currentModeId:'default'}}});
  child.receive({id:9,method:'session/request_permission',params:{sessionId:'one',toolCall:{title:'edit'},options:[{kind:'allow_once',optionId:'one'}]}});
  const {key}=q.snapshot().jobs[0].approval;
  const denial={action:'decide',id:a.id,key,allow:false};
  assert.throws(()=>q.apply(denial),/disk unavailable/);
  assert.equal(q.snapshot().stats.decisions,0);
  assert.equal(q.snapshot().jobs[0].approval.key,key);
  assert.equal(child.lines.filter(m=>m.id===9).length,0);
  fail=false;q.apply(denial);
  assert.equal(child.lines.at(-1).result.outcome.outcome,'cancelled');
  assert.equal(q.snapshot().stats.decisions,1);assert.throws(()=>q.apply(denial));
  child.emit('close',1);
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

test('ended work crosses UTC weeks; new replies invalidate old acceptance but preserve corrections',()=>{
  const now=Date.UTC(2026,9,12,2),start=Date.UTC(2026,9,6);
  const end={client:'codex',kind:'review',created:start-60000,started:start-60000,ended:start+60000,
    state:'accepted',outcome:'result',feedback:'accept',feedbackAt:now-10};
  const rows=[{...end,id:'one',humanMs:90000},{...end,id:'two',created:now-10000,started:now-10000,ended:now-10,humanMs:0}];
  const {execution,effort}=outcomes(rows,now);
  assert.deepEqual([execution.runs,execution.finished,execution.untouchedAccepted,execution.taskP90],[1,2,2,120000]);
  assert.deepEqual(effort,{turns:2,measured:2,knownMs:90000,humanMs:90000});
  const recent={...end,id:'late',feedback:undefined,feedbackAt:undefined,state:'review',ended:start};
  const late=outcomes([recent],now);
  assert.deepEqual([late.tasks,late.unreviewed,late.execution.finished,late.execution.runs],[1,1,1,0]);
  assert.deepEqual(late.effort,{turns:1,measured:0,knownMs:null,humanMs:null});
  for(const ended of [start-1,now+1,undefined,recent.created-1]){
    const outside=outcomes([{...recent,ended}],now);
    assert.equal(outside.execution.finished,0);assert.equal(outside.effort.turns,0);
  }
  const again={...recent,id:'follow',task:'one',parent:'one',created:now-5,started:now-5,ended:now,state:'failed'};
  const corrected={...recent,id:'original',task:'one',created:start-61000,ended:start-1,state:'revise',feedback:'revise',feedbackAt:start};
  const latest=outcomes([again,corrected,...rows],now);
  assert.deepEqual([latest.tasks,latest.accepted,latest.first,latest.unreviewed,latest.corrections],[2,1,1,1,1]);
  assert.equal(latest.routing.review.codex.accepted,1);
  assert.deepEqual(latest.effort,{turns:3,measured:2,knownMs:90000,humanMs:null});
  const futureRating=outcomes([{...end,feedbackAt:now+1,id:'later'}],now);
  assert.equal(futureRating.execution.untouchedAccepted,0);
});

test('an idle polling window refreshes its seven UTC days without new jobs or duplicate notifications',t=>{
  const now=Date.UTC(2026,9,12,23,59,59);
  t.mock.timers.enable({apis:['Date'],now});
  const {dirs,calls,opts}=fixture(t),q=queue([dirs[0]],opts);
  t.after(()=>q.close());
  const request=job(0);q.apply(request);calls[0].child.finish();
  q.apply(reportTime(request.id,60000));
  const before=q.snapshot();assert.equal(before.stats.effort.humanMs,60000);
  t.mock.timers.tick(6*86400000);
  const lastDay=q.snapshot();assert.equal(lastDay.stats.effort.humanMs,60000);
  t.mock.timers.tick(1000);
  const after=q.snapshot();assert.equal(after.stats.effort.humanMs,null);
  assert.ok(after.rev>lastDay.rev);assert.equal(q.snapshot().rev,after.rev);
  assert.equal(calls.length,1);
});

const reportTime=(id,value,key=null)=>({action:'effort',id,value,key});
const turnDigest=(task,id)=>createHash('sha256').update(JSON.stringify(['craft.effort.v1',task,id])).digest('hex');

test('optional effort survives restart, corrections replace rather than add and failed writes leave the old value',t=>{
  const {dirs,calls,opts,beforeRemove}=fixture(t),data=join(dirs[2],'time');
  const db=openLedger(data);
  let fail=false;
  let q=queue([dirs[0]],{...opts,ledger:{...db,save(row,...args){if(fail)throw Error('disk unavailable');db.save(row,...args);}}});
  beforeRemove(()=>q.close());
  const first=job(0),second={...job(0),parent:first.id};
  q.apply(first);
  assert.throws(()=>q.apply(reportTime(first.id,0)));
  calls[0].child.finish('private answer');
  for(const value of [-1,0.1,'0',{},undefined,Number.MAX_SAFE_INTEGER])assert.throws(()=>q.apply(reportTime(first.id,value)));
  q.apply(reportTime(first.id,90000));
  assert.equal(q.snapshot().jobs[0].state,'review');assert.equal(q.snapshot().stats.reviewed,0);
  q.apply(reportTime(first.id,90000));
  assert.throws(()=>q.apply(reportTime(first.id,30000)));
  fail=true;assert.throws(()=>q.apply(reportTime(first.id,0,90000)),/disk unavailable/);fail=false;
  assert.equal(q.snapshot().jobs[0].humanMs,90000);
  q.apply({action:'accept',id:first.id});q.apply(second);calls[1].child.finish('failed',1);
  assert.equal(q.snapshot().stats.accepted,0);
  q.apply(reportTime(second.id,0));q.apply(reportTime(first.id,30000,90000));
  assert.equal(calls.length,2);
  assert.doesNotMatch(JSON.stringify(db.rows()),/private task|private answer/);
  q.close();q=queue([dirs[0]],{...opts,ledger:openLedger(data)});
  assert.deepEqual(q.snapshot().stats.effort,{turns:2,measured:2,knownMs:30000,humanMs:30000});
  assert.deepEqual(q.snapshot().jobs.map(j=>j.humanMs),[30000,0]);
  assert.throws(()=>q.effortReceipt(first.id));
  assert.deepEqual(q.effortReceipt(second.id),{protocol:'craft.effort.v1',host:'codex',turns:[
    {turn:turnDigest(first.id,first.id),humanMs:30000},{turn:turnDigest(first.id,second.id),humanMs:0}]});
  q.apply(reportTime(first.id,null,30000));
  assert.deepEqual(q.snapshot().stats.effort,{turns:2,measured:1,knownMs:0,humanMs:null});
  assert.equal(q.effortReceipt(second.id).turns[0].humanMs,null);
  q.apply({action:'archive',id:first.id});
  assert.throws(()=>q.apply(reportTime(first.id,0)));assert.throws(()=>q.effortReceipt(second.id));
  assert.equal(q.snapshot().stats.effort.turns,2);
});

test('a partial, out-of-scope or mixed task cannot be exported as a single native observation',t=>{
  const {dirs,calls,opts,beforeRemove}=fixture(t);
  const db=openLedger(join(dirs[2],'receipt'));
  const q=queue([dirs[0]],{...opts,ledger:db});beforeRemove(()=>q.close());
  const first=job(0),next={...job(0),parent:first.id};
  q.apply(first);calls[0].child.finish();q.apply(next);calls[1].child.finish();
  const [a,b]=db.rows();q.close();
  const run=rows=>{
    const copy=queue([dirs[0]],{...opts,ledger:{rows:()=>rows,close(){}}});
    try{return copy.effortReceipt(next.id);}finally{copy.close();}
  };
  assert.equal(run([a,{...b,parent:undefined,handoffFrom:a.id}]).turns.length,2);
  assert.throws(()=>run([b]));
  for(const patch of [{client:'claude'},{client:'craft'},{parent:randomUUID()},{extraDirs:[dirs[1]]}]){
    assert.throws(()=>run([a,{...b,...patch}]),undefined,Object.keys(patch)[0]);
  }
  assert.throws(()=>run([{...a,client:'craft'},{...b,client:'craft'}]));
  assert.throws(()=>run([{...a,device:'old-device'},b]));
  assert.equal(calls.length,2);
});

test('authenticated time receipt returns only the ordered counts and opaque turn identifiers for one complete native task',async t=>{
  const {dirs,calls,opts}=fixture(t);
  for(const desktop of [false,true]){
    const server=await start(dirs,{...opts,desktop});t.after(server.close);
    const {origin,hash}=new URL(server.url);
    const send=async(body,token=hash.slice(desktop?7:1))=>fetch(origin+(desktop?'/api/desk':'/desk'),{method:'POST',headers:{
      authorization:'Bearer '+token,'content-type':'application/json',...(desktop?{}:{origin})},body:JSON.stringify(body)});
    const first=job(0,'agy'),receipt={action:'effortReceipt',id:first.id};
    assert.equal((await send(receipt,'bad')).status,403);assert.equal((await send(receipt)).status,409);
    assert.equal((await send(first)).status,200);
    assert.equal((await send(receipt)).status,409);
    calls.at(-1).child.finish('',1);
    assert.equal((await send(reportTime(first.id,150000))).status,200);
    assert.equal((await send(reportTime(first.id,60000))).status,409);
    const other=job(1,'codex');assert.equal((await send(other)).status,200);calls.at(-1).child.finish();
    assert.deepEqual(await (await send(receipt)).json(),{protocol:'craft.effort.v1',host:'antigravity',turns:[{turn:turnDigest(first.id,first.id),humanMs:150000}]});
  }
});

test('cache coverage keeps Codex totals without a cache counter across a ledger restart',t=>{
  const {dirs,calls,opts,beforeRemove}=fixture(t);
  const data=join(dirs[2],'usage');
  let q=queue([dirs[0]],{...opts,ledger:openLedger(data)});
  beforeRemove(()=>q.close());
  q.apply(job(0));
  const {child}=calls[0];
  child.begin();
  child.receive({type:'item.completed',item:{type:'agent_message',id:'item',text:'answer'}});
  child.receive({type:'turn.completed',usage:{input_tokens:21,output_tokens:4}});
  child.emit('close',0);
  assert.deepEqual(q.snapshot().jobs[0].usage,{input:21,output:4});
  q.close();q=queue([dirs[0]],{...opts,ledger:openLedger(data)});
  const {measured,input,output,cached,cacheMeasured}=q.snapshot().stats.execution;
  assert.deepEqual({measured,input,output,cached,cacheMeasured},{measured:1,input:21,output:4,cached:null,cacheMeasured:0});
});

test('cache coverage requires a known total input and rejects invalid native counters',async()=>{
  const {tokenUsage}=await import('../scripts/native.mjs');
  const usage={input_tokens:10,output_tokens:2};
  assert.deepEqual(tokenUsage('codex',{...usage,cached_input_tokens:null}),{input:10,output:2});
  assert.deepEqual(tokenUsage('codex',{...usage,cached_input_tokens:0}),{input:10,cached:0,output:2});
  for(const invalid of [{input_tokens:10},{...usage,output_tokens:-1},{...usage,input_tokens:Number.MAX_SAFE_INTEGER},
    {...usage,cached_input_tokens:-1},{...usage,cached_input_tokens:11}])assert.equal(tokenUsage('codex',invalid),undefined);
  assert.equal(tokenUsage('claude',{...usage,cache_creation_input_tokens:0}),undefined);
  assert.equal(tokenUsage('claude',{...usage,cache_read_input_tokens:0}),undefined);
});

function usageStats(...values){
  const now=Date.now();
  return outcomes(values.map((usage,i)=>({id:String(i),created:now,started:now,kind:'review',
    client:usage?.cached==null?'craft':'codex',usage,feedback:'accept'})),now);
}
test('cache coverage counts measured zeros and keeps missing cache out of the subtotal',()=>{
  const totals={input:12,output:3};
  const craft=usageStats(totals);
  assert.equal(craft.execution.cached,null);
  assert.equal(craft.routing.review.craft.tokens,15);
  assert.equal(craft.routing.review.craft.measured,1);
  const sample=usageStats(totals,{...totals,cached:0},{...totals,cached:8},undefined).execution;
  assert.deepEqual([sample.runs,sample.measured,sample.input,sample.output,sample.cached,sample.cacheMeasured],[4,3,36,9,8,2]);
  const unknown=usageStats(undefined).execution;
  assert.deepEqual([unknown.measured,unknown.cached,unknown.cacheMeasured],[0,null,0]);
});

test('cache coverage excludes incomplete usage and keeps valid totals when only cache is invalid',()=>{
  const missing=usageStats({},{input:2},{output:0},{input:0,output:-1},{input:Number.MAX_SAFE_INTEGER,output:1});
  assert.equal(missing.execution.measured,0);
  assert.equal(missing.routing.review.craft.measured,0);
  const totals=usageStats({input:0,output:0,cached:0},{input:3,output:1,cached:4},{input:5,output:2,cached:-1}).execution;
  assert.deepEqual([totals.measured,totals.input,totals.output,totals.cacheMeasured,totals.cached],[3,8,3,1,0]);
});

test('cache coverage in the capability view distinguishes zero, missing, partial and unavailable usage in all locales',async t=>{
  const {controls}=await import('./desk-craft-ui.mjs');
  const {setImmediate:settle}=await import('node:timers/promises');
  const {setLocale,t:label}=await import('../desk/i18n.js');
  const state={projects:[],settings:{labs:{}},rev:1,jobs:[]};
  const ui=controls(t,({action})=>action==='status'?state:{hosts:[]});
  await import('../desk/desk.js');await settle();
  const tab=ui.tabs.find(btn=>btn.dataset.settingsTab==='capabilities');
  const show=async(...values)=>{
    state.stats=usageStats(...values);state.rev++;t.mock.timers.tick(1100);await settle();tab.click();
    assert.doesNotMatch(ui.executionStats.textContent,/\{|null|undefined|NaN/);
    return ui.executionStats.textContent;
  };
  const totals={input:1200,output:6};
  for(const [locale,zero,missing,partial] of [
    ['zh',/其中缓存 0/,/缓存未报告/,/缓存 7，仅 1\/3 轮有记录/],
    ['en',/0 cached/,/cache not reported/,/7 cached, reported by 1\/3 runs/],
    ['ja',/キャッシュ 0/,/キャッシュ未計測/,/キャッシュ 7、1\/3 回分のみ/]
  ]){
    setLocale(locale);
    assert.match(await show({...totals,cached:0}),zero);
    const absent=await show(totals);
    assert.match(absent,missing);assert.match(absent,/1,200/);assert.doesNotMatch(absent,zero);
    const mixed=await show(totals,{...totals,cached:7},undefined);
    assert.match(mixed,partial);assert.match(mixed,/2\/3/);assert.match(mixed,/2,400/);
    assert.ok((await show(undefined)).endsWith(label('cap.unmeasured')));
    assert.equal(await show(),label('cap.none'));
  }
  setLocale('zh');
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
  assert.equal(html.split('<dialog')[0].match(/<textarea/g).length,1);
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
import {openLedger,outcomes,correction,learn,preferences,styleFor} from '../scripts/ledger.mjs';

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
  q.apply({id:randomUUID(),action:'settings',value:{labs:{learnPreferences:true}}});
  const change=(mode,allow=false)=>q.apply({id:randomUUID(),action:'learning',mode,project:0,allow});
  const send=(params={})=>{
    const a={...job(0),...params};q.apply(a);
    const child=calls.at(-1).child;child.finish('private answer');
    return {...a,payload:child.lines[0]};
  };
  const adjust=()=>{
    const a=send();
    q.apply({action:'revise',id:a.id});
    const b=send({parent:a.id,permission:'ask',text:'再简短一点',kind:'writing'});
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
  q.apply({id:randomUUID(),action:'settings',value:{labs:{learnPreferences:true}}});
  assert.equal(q.add(dirs[0]),0);
  assert.equal(q.snapshot().projects.length,2);
  for(let i=0;i<2;i++){
    const a=job(0);q.apply(a);calls.at(-1).child.finish();q.apply({action:'revise',id:a.id});
    const b={...job(0),parent:a.id,permission:'ask',text:'先说结论'};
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
  opts.env.CRAFT_PILOT_EXHAUSTED='agy';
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
  const sessions=join(dirs[2],'sessions');
  mkdirSync(sessions);
  opts.env.CRAFT_CODEX_SESSIONS_DIR=sessions;
  let ledger,q;
  function restart(){
    q?.close();
    ledger=openLedger(home);
    q=queue(dirs.slice(0,2),{...opts,ledger});
  }
  restart();beforeRemove(()=>q.close());
  q.apply({id:randomUUID(),action:'settings',value:{labs:{learnPreferences:true}}});
  const pending=[0,1,0].map(project=>{
    const first=job(project);q.apply(first);calls.at(-1).child.finish();
    q.apply({action:'revise',id:first.id});
    const follow={...job(project),parent:first.id,permission:'ask',text:'先说结论'};
    q.apply(follow);calls.at(-1).child.finish();return follow.id;
  });
  restart();
  assert.doesNotMatch(JSON.stringify(ledger.rows()),/先说结论/);
  assert.deepEqual(ledger.rows().filter(j=>j.signals).map(j=>j.signals),[['lead'],['lead'],['lead']]);
  assert.equal(q.snapshot().jobs.find(j=>j.id===pending[0]).canEvaluate,false);
  for(const action of ['accept','revise'])assert.throws(()=>q.apply({action,id:pending[0]}),/完整结果/);
  writeFileSync(join(sessions,'rollout-thread.jsonl'),JSON.stringify({type:'event_msg',payload:{type:'task_complete',last_agent_message:'complete'}}));
  restart();
  assert.equal(q.output(pending[0]),'complete');
  q.apply({action:'accept',id:pending[0]});
  assert.equal(q.snapshot().projects[0].learning.entries[0].count,1);
  q.apply({action:'learning',id:randomUUID(),project:0,mode:'reset',allow:true});
  restart();
  assert.deepEqual(ledger.rows().filter(j=>j.signals).map(j=>j.id),[pending[1]]);
  for(const id of pending.slice(1)){
    assert.equal(q.output(id),'complete');
    q.apply({action:'accept',id});
  }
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

test('result links are inert text until clicked and use the destination, not markup',async()=>{
  const {references}=await import('../desk/links.js');
  const input='[报告](</Users/Me/Documents/周报 一.pdf>) 与 [说明](docs/readme.md)\n'+
    'https://example.org/q?q=1&v=2。 `C:\\Users\\Me\\Report 2.xlsx`\n'+
    'file:///Users/Me/a%20b.txt\n[官网](https://example.org/page)\n./img/test.png';
  assert.deepEqual(references(input).map(r=>[r.type,r.target]),[
    ['file','/Users/Me/Documents/周报 一.pdf'],['file','docs/readme.md'],
    ['url','https://example.org/q?q=1&v=2'],['file','C:\\Users\\Me\\Report 2.xlsx'],
    ['file','/Users/Me/a b.txt'],['url','https://example.org/page'],['file','./img/test.png']]);
  for(const s of ['[click](javascript:alert(1))','[x](data:text/html,42)','file://server/link.docx',
    'file:///tmp/bad%00.pdf','[url](https://who:p*@example.org/)','\\\\host\\file.docx','file:///tmp/%zz.docx']){
    assert.deepEqual(references(s),[]);
  }
  assert.equal(references('https://example.org/ '.repeat(100)).length,1);
  assert.equal(references('[下载](</tmp/Report (1).docx>)')[0].target,'/tmp/Report (1).docx');
});

import {destinations} from '../desk/work.js';
import {continuation} from '../scripts/desk.mjs';
const configure=(q,action,value,project,allow=false)=>q.apply({id:randomUUID(),action,project,value,allow});
test('project and role cards survive restart, bind to the folder identity and never include chat history',t=>{
  const {dirs,calls,opts,beforeRemove}=fixture(t);
  const data=join(dirs[2],'cards');
  let db=openLedger(data);
  let q=queue(dirs.slice(0,2),{...opts,desktop:true,inbox:dirs[2],ledger:db});
  beforeRemove(()=>q.close());
  assert.equal(q.snapshot().projects[0].inbox,true);
  assert.throws(()=>q.apply({...job(0),permission:'ask'}));
  assert.throws(()=>configure(q,'project',{goal:'no'},0));
  assert.throws(()=>configure(q,'personal',{about:'a'.repeat(901)}));
  assert.throws(()=>configure(q,'personal',{roles:{lead:{client:'fake'}}}));
  assert.throws(()=>configure(q,'project',{reviewer:'fake'},1));
  const value={about:'只写重点',roles:{lead:{client:'claude',description:'梳理目标'},
    review:{client:'codex',description:'复核证据'}}};
  configure(q,'personal',value);
  configure(q,'project',{aliases:'评测,评估，Apollo',goal:'整理报告',decisions:'保留原文'},1);
  configure(q,'project',{aliases:'评估、发布',goal:'例行维护'},2);
  q.close();
  db=openLedger(data);
  q=queue([],{...opts,desktop:true,inbox:dirs[2],ledger:db});
  const {projects}=q.snapshot();
  assert.equal(projects.length,3);
  const a=projects.findIndex(p=>p.path===dirs[0]),b=projects.findIndex(p=>p.path===dirs[1]);
  assert.deepEqual(destinations(projects,'今天评估一下'),[a,b]);
  assert.deepEqual(destinations(projects,'帮我改一下 Apollo 的设置'),[a]);
  assert.deepEqual(destinations(projects,'apollo2'),[]);
  assert.deepEqual(destinations(projects,'昨天的评测'),[a]);
  assert.deepEqual(destinations(projects,'帮我写个故事'),[]);
  assert.equal(q.suggest('writing').client,'claude');
  assert.equal(q.suggest('review').client,'codex');
  assert.equal(q.suggest('review','agy').client,'agy');
  const first={...job(a),client:undefined};q.apply(first);
  assert.equal(calls[0].bin,'codex');
  const input=calls[0].child.lines[0];
  for(const str of ['只写重点','梳理目标','复核证据','整理报告','保留原文'])assert.ok(input.includes(str));
  assert.doesNotMatch(input,/例行维护|Apollo/);
  calls[0].child.finish('private answer');
  q.apply({...job(a),parent:first.id,text:'继续'});
  assert.equal(calls[1].child.lines[0],'继续');calls[1].child.finish();
  q.apply(job(0));assert.doesNotMatch(calls[2].child.lines[0],/整理报告|例行维护/);calls[2].child.finish();
  assert.doesNotMatch(JSON.stringify(db.rows()),/private task|private answer|整理报告|只写重点/);
  configure(q,'personal',{});configure(q,'project',{},a);
  q.apply(job(a));assert.equal(calls[3].child.lines[0],'private task');calls[3].child.finish();
});

test('only completed read turns can rotate, with bounded handoff and no write replay',t=>{
  const {dirs,opts,calls}=fixture(t);
  const q=queue(dirs,opts);t.after(()=>q.close());
  const long={state:'review',permission:'read',load:80000,goal:'调查',title:'细节',output:'first'+'x'.repeat(2300)+'last'};
  const handoff=JSON.parse(continuation(long,'read',true));
  assert.equal(handoff.goal,'调查');assert.match(handoff.result,/^first.*last$/);assert.ok(handoff.result.length<1900);
  for(const patch of [{state:'approval'},{state:'failed'},{load:0},{clipped:true},{restored:true},{permission:'ask'},{output:''}]){
    assert.equal(continuation({...long,...patch},'read',true),'');
  }
  assert.equal(continuation(long,'ask',true),'');assert.equal(continuation(long,'read',false),'');
  const item=job(0);q.apply(item);
  const child=calls[0].child;child.begin();
  child.receive({type:'item.completed',item:{type:'agent_message',id:'msg',text:'已完成调研'}});
  child.receive({type:'turn.completed',usage:{input_tokens:81000}});child.emit('close',0);
  const next={...job(0),parent:item.id,text:'继续总结'};q.apply(next);
  assert.equal(calls[1].args.includes('resume'),false);
  assert.match(calls[1].child.lines[0],/已完成调研/);
  assert.equal(calls[1].options.env.CRAFT_WORKBENCH_TASK_ID,item.id);
  assert.equal(calls[1].options.env.SC_TASK_ID,undefined);
  assert.equal(q.snapshot().jobs.at(-1).renewed,true);
  calls[1].child.finish('new reply');
  q.apply({...job(0),parent:next.id});
  assert.ok(calls[2].args.includes('resume'));calls[2].child.finish();
});
test('independent review is scoped, read-only and stops after one extra turn',t=>{
  const {dirs,calls,opts}=fixture(t);
  const q=queue(dirs,opts);t.after(()=>q.close());
  assert.throws(()=>configure(q,'project',{reviewer:'claude'},0));
  configure(q,'personal',{about:'私人信息',roles:{lead:{description:'领航员指令'}}});
  configure(q,'project',{reviewer:'claude',goal:'项目私有内容'},0,true);
  const reviewRevision=q.snapshot().projects[0].card.revision;
  const code={...job(0),kind:'code',permission:'ask',text:'实现导出',reviewRevision};
  assert.throws(()=>q.apply({...code,reviewRevision:'stale'}));
  q.apply(code);calls[0].child.finish('完成导出');
  assert.equal(calls.length,2);
  assert.equal(calls[1].bin,'claude');
  assert.ok(calls[1].args.includes('dontAsk'));
  assert.equal(calls[1].options.cwd,dirs[0]);
  const review=q.snapshot().jobs.at(-1);
  assert.equal(review.checkOf,code.id);assert.notEqual(review.task,code.id);
  calls[1].child.finish();
  assert.match(calls[1].child.lines[1].message.content,/完成导出/);
  assert.doesNotMatch(calls[1].child.lines[1].message.content,/私人信息|项目私有内容|领航员指令/);
  assert.equal(calls.length,2);
  for(const extra of [{project:1},{permission:'read'},{kind:'writing'}]){
    q.apply({...code,...extra,id:randomUUID(),reviewRevision:''});calls.at(-1).child.finish();
  }
  assert.equal(calls.length,5);
  q.apply({...code,id:randomUUID()});
  configure(q,'project',{},0);calls.at(-1).child.finish();assert.equal(calls.length,6);
});
test('revoking and re-enabling a reviewer cancels its old queued copies',t=>{
  const {dirs,calls,opts}=fixture(t);
  const q=queue(dirs,opts);t.after(()=>q.close());
  configure(q,'project',{reviewer:'claude'},0,true);
  const reviewRevision=q.snapshot().projects[0].card.revision;
  q.apply({...job(0),kind:'code',permission:'ask',reviewRevision});
  q.apply(job(0));calls[0].child.finish();
  assert.equal(q.snapshot().jobs.at(-1).state,'queued');
  configure(q,'project',{},0);configure(q,'project',{reviewer:'claude'},0,true);
  calls[1].child.finish();
  assert.equal(calls.length,2);
  assert.equal(q.snapshot().jobs.at(-1).state,'cancelled');
  assert.throws(()=>q.apply({...job(0),kind:'code',permission:'ask',reviewRevision}));
});

test('pending work cannot receive updated role or project notes or retain deleted ones',t=>{
  const {dirs,calls,opts}=fixture(t);
  const q=queue(dirs,opts);t.after(()=>q.close());
  configure(q,'personal',{about:'先前偏好',roles:{review:{client:'claude'}}});
  configure(q,'project',{goal:'先前目标'},0);
  q.apply(job(0));
  q.apply({...job(0),client:undefined});
  configure(q,'personal',{about:'新的偏好',roles:{review:{client:'codex',description:'新的分工'}}});
  configure(q,'project',{goal:'新的项目'},0);
  calls[0].child.finish();calls[1].child.finish();
  assert.equal(calls[1].bin,'claude');
  assert.equal(calls[1].child.lines[1].message.content,'private task');
});

test('a queued handoff keeps its context until it starts or is stopped',t=>{
  const {dirs,opts,calls}=fixture(t);
  const q=queue(dirs,opts);t.after(()=>q.close());
  const first=job(0);q.apply(first);
  const child=calls[0].child;child.begin();
  child.receive({type:'item.completed',item:{type:'agent_message',id:'msg',text:'应保留的摘要'}});
  child.receive({type:'turn.completed',usage:{input_tokens:81000}});child.emit('close',0);
  q.apply(job(0));q.apply({...job(0),parent:first.id,text:'继续'});
  assert.throws(()=>q.apply({action:'archive',id:first.id}),/接续/);
  calls[1].child.finish();
  assert.match(calls[2].child.lines[0],/应保留的摘要/);
  calls[2].child.finish();q.apply({action:'archive',id:first.id});
});

test('result paths stay bound to the original workspace identity',t=>{
  const {dirs,opts,calls}=fixture(t);
  const q=queue(dirs,opts);t.after(()=>q.close());
  const first=job(0);q.apply(first);
  assert.throws(()=>q.resultRoot(first.id));
  calls[0].child.finish('report.pdf');
  assert.deepEqual(q.resultRoot(first.id),{root:dirs[0]});
  renameSync(dirs[0],dirs[0]+'-gone');
  symlinkSync(dirs[1],dirs[0],'junction');
  assert.throws(()=>q.resultRoot(first.id));
  unlinkSync(dirs[0]);mkdirSync(dirs[0]);
  assert.throws(()=>q.resultRoot(first.id));
});

test('a clipped response continues in the native thread rather than handing off a false ending',t=>{
  const {dirs,opts,calls}=fixture(t);
  const q=queue(dirs,opts);t.after(()=>q.close());
  const first=job(0);q.apply(first);
  const child=calls[0].child;child.begin();
  child.receive({type:'item.completed',item:{type:'agent_message',id:'msg',text:'HEAD'+'a'.repeat(34000)+'TAIL'}});
  child.receive({type:'turn.completed',usage:{input_tokens:81000}});child.emit('close',0);
  assert.equal(q.snapshot().jobs.at(-1).clipped,true);
  q.apply({...job(0),parent:first.id,text:'继续'});
  assert.ok(calls[1].args.includes('resume'));
  assert.equal(q.snapshot().jobs.at(-1).renewed,false);
  assert.equal(calls[1].child.lines[0],'继续');
  calls[1].child.finish();
});

test('recognizes simple unquoted filenames and relative documents without promoting domains',async()=>{
  const {references}=await import('../desk/links.js');
  assert.deepEqual(references('文件：本周进展.pdf 和 docs/简报.xlsx。 example.com').map(r=>r.target),['本周进展.pdf','docs/简报.xlsx']);
  assert.deepEqual(references('https://example.org/A_(B) (https://example.org/C)').map(r=>r.target),['https://example.org/A_(B)','https://example.org/C']);
  assert.deepEqual(references('`hello` [x](mailto:no) foo.bar'),[]);
  assert.equal(references(Array.from({length:20},(_,i)=>i+'.pdf').join(' ')).length,16);
});

test('desktop service starts without a project and validates the root at click time',async t=>{
  const {dirs,opts,calls,beforeRemove}=fixture(t);
  const old=process.env.CRAFT_DATA_DIR;
  process.env.CRAFT_DATA_DIR=dirs[2];
  let server;
  try{server=await start([],{...opts,desktop:true,persistent:true});}
  finally{if(old===undefined)delete process.env.CRAFT_DATA_DIR;else process.env.CRAFT_DATA_DIR=old;}
  beforeRemove(server.close);
  const {origin,hash}=new URL(server.url);
  async function post(body,expected=200){
    const response=await fetch(origin+'/api/desk',{method:'POST',headers:{
      'content-type':'application/json',authorization:'Bearer '+hash.slice(7)},body:JSON.stringify(body)});
    assert.equal(response.status,expected);
    return response.json();
  }
  const status=await post({action:'status'});
  assert.equal(status.configPath,join(dirs[2],'workbench.json'));
  const {projects}=status;
  assert.equal(projects.length,1);assert.ok(projects[0].inbox);
  await post({...job(0),permission:'ask'},409);
  const {project}=await post({action:'add',path:dirs[1]});assert.equal(project,1);
  const item=job(project);await post(item);
  calls[0].child.finish('报告.pdf');
  const button={action:'resultRoot',id:item.id};
  assert.equal((await post(button)).root,dirs[1]);
  await post({action:'archive',id:item.id});
  await post(button,400);
});

const pendingChoice='已完成准备工作。\n\n【请你决定】保留明细还是只留摘要？\n【建议】只留摘要\n【影响】不会保留逐条明细';
const pendingBlock='【受阻】缺少源文件\n【下一步】选择已授权的目录';
const delivered='【结果】整理了 7 条记录\n【核验】只核验了条数，未核验内容';
test('only complete, explicitly formatted final notes can change the attention queue',async()=>{
  const {readBrief}=await import('../scripts/desk.mjs');
  assert.deepEqual(readBrief(pendingChoice),{type:'choice',headline:'保留明细还是只留摘要？',suggestion:'只留摘要',impact:'不会保留逐条明细'});
  assert.deepEqual(readBrief(pendingBlock.replaceAll('\n','\r\n')),{type:'blocked',headline:'缺少源文件',next:'选择已授权的目录'});
  assert.deepEqual(readBrief(delivered),{type:'result',headline:'整理了 7 条记录',evidence:'只核验了条数，未核验内容'});
  for(const text of ['你要改吗？','【请你决定】删除？',pendingChoice+'\n其他正文',
    '~~~\n'+pendingChoice,'> '+pendingBlock,pendingBlock+'\n'+pendingChoice,
    delivered.replace('整理','x'.repeat(300)),delivered.replace('7','\u202e7'),'【受阻】\n【下一步】要求权限']){
    assert.equal(readBrief(text),undefined,text.slice(0,40));
  }
});
test('assistant questions never approve, trigger a second tool or count as accepted work',t=>{
  const {dirs,calls,opts}=fixture(t);
  const q=queue(dirs,opts);t.after(()=>q.close());
  configure(q,'project',{reviewer:'claude'},0,true);
  const reviewRevision=q.snapshot().projects[0].card.revision;
  const submit=(text)=>({...job(0),kind:'code',permission:'ask',reviewRevision,briefing:true,text});
  const first=submit('实现导出');q.apply(first);
  assert.match(calls[0].child.lines[0],/【请你决定】/);
  calls[0].child.finish(pendingChoice);
  const item=q.snapshot().jobs[0];
  assert.equal(item.outcome,'choice');assert.equal(item.state,'review');assert.equal(item.approval,undefined);
  assert.equal(q.brief(item.id).suggestion,'只留摘要');
  assert.equal(calls.length,1);assert.equal(q.snapshot().stats.choices,1);
  assert.equal(q.snapshot().stats.decisions,0);
  assert.throws(()=>q.apply({action:'decide',id:item.id,allow:true}));
  assert.throws(()=>q.apply({action:'accept',id:item.id}));
  assert.throws(()=>q.reference(item.id,0));
  q.apply({...job(0),briefing:true,text:'摘要',parent:item.id});
  assert.equal(q.snapshot().stats.decisions,1);
  assert.equal(q.snapshot().stats.execution.interruptions,1);
  assert.ok(calls[1].args.includes('read-only'));assert.ok(!calls[1].args.includes('resume'));
  assert.match(calls[1].child.lines[0],/只留摘要/);
  calls[1].child.finish(delivered);
  assert.equal(conversations(q.snapshot().jobs)[0].section,'current');
  assert.equal(q.snapshot().stats.accepted,0);
  q.apply(submit('实现导出'));calls[2].child.finish(pendingBlock);
  assert.equal(calls.length,3);assert.equal(q.snapshot().stats.blocks,1);
  q.apply(submit('完成导出'));calls[3].child.finish(delivered);
  assert.equal(calls.length,5);assert.equal(calls[4].bin,'claude');calls[4].child.finish();
});
test('strict formats, ordinary answers, errors and clipped turns do not invent outcomes',t=>{
  const {dirs,calls,opts}=fixture(t);
  const q=queue(dirs,opts);t.after(()=>q.close());
  for(const [text,output,code] of [['只输出 JSON',pendingChoice,0],['只回复 OK',pendingBlock,0],
    ['分析原因','是否需要更多材料？',0],['整理','a'.repeat(33000)+pendingBlock,0],['分析',pendingChoice,1]]){
    const item={...job(0),text,briefing:true};q.apply(item);
    if(text.startsWith('只'))assert.equal(calls.at(-1).child.lines[0],text);
    calls.at(-1).child.finish(output,code);
    assert.equal(q.snapshot().jobs.at(-1).outcome,undefined);assert.equal(q.brief(item.id),undefined);
  }
});
test('filing is reversible, never records approval and never persists a private brief',t=>{
  const {dirs,calls,opts,beforeRemove}=fixture(t);
  const data=join(dirs[1],'state');
  let ledger=openLedger(data),q=queue(dirs.slice(0,1),{...opts,ledger});
  beforeRemove(()=>q.close());
  const item={...job(0),briefing:true};q.apply(item);
  const file=allow=>q.apply({action:'file',id:item.id,allow});
  assert.throws(()=>file(true));
  calls[0].child.finish(pendingChoice);
  assert.throws(()=>file('yes'));file(true);
  assert.throws(()=>q.apply({action:'pin',id:item.id,allow:true}),/请先恢复/);
  assert.equal(conversations(q.snapshot().jobs)[0].section,'history');
  assert.doesNotMatch(JSON.stringify(ledger.rows()),/明细|摘要|private task/);
  assert.doesNotMatch(JSON.stringify(q.snapshot()),/保留明细|只留摘要/);
  q.close();ledger=openLedger(data);q=queue(dirs.slice(0,1),{...opts,ledger});
  assert.equal(q.snapshot().jobs[0].filed,true);assert.equal(q.snapshot().stats.accepted,0);
  assert.equal(q.brief(item.id),undefined);file(false);
  assert.throws(()=>q.apply({action:'later',id:item.id,allow:true}),/待决定/);
  assert.equal(conversations(q.snapshot().jobs)[0].section,'decision');
  q.apply({...job(0),parent:item.id});
  assert.throws(()=>file(true));
  calls[1].child.finish(delivered);
  q.apply({action:'archive',id:item.id});
  assert.equal(q.brief(item.id),undefined);
});
test('decisions precede ordinary work, newest finished result wins and filed work stays quiet',async()=>{
  const {homeStatus}=await import('../desk/work.js');
  const set=conversations([work('1','取舍','review',0,{outcome:'choice'}),work('2','阻塞','review',0,{outcome:'blocked'}),
    work('3','授权','approval'),work('4','中断','unknown'),work('5','收起','review',0,{filed:true,outcome:'choice'}),work('6','进行','running')]);
  const rows=homeStatus(set);
  assert.deepEqual(rows[0].items.map(g=>g.id),['4','3','1','2']);
  const later=work('7','稍晚的问题','review',0,{outcome:'choice'});
  assert.deepEqual(homeStatus([...conversations([later]),...set])[0].items.map(g=>g.id),['4','3','1','7','2']);
  assert.deepEqual(rows[1].items.map(g=>g.id),['6']);
  assert.deepEqual(nextActions(set).map(x=>x.group.id),['4','3','1']);
  assert.equal(homeStatus(conversations([work('1','last','review',0,{ended:40}),work('2','earlier','review',0,{ended:30})]))[0].items[0].id,'1');
  assert.deepEqual(homeStatus(set.filter(g=>g.last.filed)),[]);
});

test('unfinished or ambiguous development replies never start external review',t=>{
  const {dirs,calls,opts}=fixture(t);
  const q=queue(dirs,opts);t.after(()=>q.close());
  configure(q,'project',{reviewer:'claude'},0,true);
  const reviewRevision=q.snapshot().projects[0].card.revision;
  for(const [text,answer,outcome] of [
    ['实现 CSV 导出',pendingBlock,'blocked'],
    ['实现解析器','格式示例\n~~~\n'+delivered+'\n~~~\n\n'+pendingChoice,'choice'],
    ['实现导入','x'.repeat(35000)+pendingChoice,'unchecked'],
    ['写代码','还在等你确认','unchecked'],
    ['只返回 JSON','{}','unchecked']
  ]){
    q.apply({...job(0),text,kind:'code',permission:'ask',briefing:true,reviewRevision});
    const count=calls.length;
    calls.at(-1).child.finish(answer);
    assert.equal(calls.length,count);assert.equal(q.snapshot().jobs.at(-1).outcome,outcome);
    assert.equal(attention(q.snapshot().jobs.at(-1)),true);
  }
});

test('keep the original session for a decision and do not resurrect its prompt after archiving a reply',async t=>{
  const {homeStatus}=await import('../desk/work.js');
  const {dirs,calls,opts}=fixture(t);
  const q=queue(dirs,opts);t.after(()=>q.close());
  for(const answer of [pendingChoice,pendingBlock]){
    const first={...job(0),briefing:true};q.apply(first);
    const child=calls.at(-1).child;child.begin();
    child.receive({type:'item.completed',item:{type:'agent_message',id:'msg',text:answer}});
    child.receive({type:'turn.completed',usage:{input_tokens:81000}});child.emit('close',0);
    const reply={...job(0),parent:first.id,text:'简版'};
    q.apply(reply);
    assert.ok(calls.at(-1).args.includes('resume'));
    calls.at(-1).child.finish('已回复');q.apply({action:'archive',id:reply.id});
    const groups=conversations(q.snapshot().jobs);
    assert.ok(groups.every(g=>g.section==='history'));assert.deepEqual(homeStatus(groups),[]);
  }
});
test('cancelling an unsent answer returns its question to the queue even after restart',t=>{
  const {dirs,calls,opts,beforeRemove}=fixture(t);
  const data=join(dirs[2],'recover');
  let q=queue([dirs[0]],{...opts,ledger:openLedger(data)});
  beforeRemove(()=>q.close());
  const first={...job(0),briefing:true};q.apply(first);calls[0].child.finish(pendingChoice);
  q.apply(job(0));
  const queued={...job(0),parent:first.id};
  q.apply(queued);q.apply({action:'stop',id:queued.id});
  const get=()=>q.snapshot().jobs.find(j=>j.id===first.id);
  assert.ok(get().resumable&&attention(get()));
  q.apply({...queued,id:randomUUID()});
  q.close();calls[1].child.finish();
  q=queue([dirs[0]],{...opts,ledger:openLedger(data)});
  assert.ok(get().resumable&&attention(get()));assert.equal(calls.length,2);
  q.apply({...queued,id:randomUUID()});calls[2].child.finish();
  assert.equal(conversations(q.snapshot().jobs).find(g=>g.id===first.id).section,'current');
});

test('a distinctive profile phrase suggests one project without silently switching folders',async()=>{
  const {projectHint}=await import('../desk/work.js');
  const ps=[{inbox:true,card:{goal:'营销转化'}},{name:'一组',card:{goal:'减少门店重复核账',decisions:'核算销售差额'}},{name:'二组',card:{goal:'搭建营销转化报表'}}];
  assert.equal(projectHint(ps,'帮我排查重复核账'),1);
  assert.equal(projectHint(ps,'再查一下销售差额'),1);
  assert.equal(projectHint(ps,'优化营销转化'),2);
  assert.equal(projectHint(ps,'看看核账'),-1);
  assert.equal(projectHint(ps,'解释重复核账和营销转化的关系'),-1);
  assert.equal(projectHint(ps,'整理一下'),-1);
  assert.equal(projectHint([{card:{goal:'Build AppStore metrics'}}],'check appstore again'),0);
  assert.equal(projectHint([{card:{goal:'Build AppStore metrics'}}],'rebuild appstore2'),-1);
});
test('a project decision is editable and never silently truncated or duplicated',async()=>{
  const {decisionDraft}=await import('../desk/work.js');
  assert.equal(decisionDraft('保留原稿',' 本周仅组内使用\n按天汇总 '),'保留原稿；本周仅组内使用 按天汇总');
  assert.equal(decisionDraft('本周仅组内使用；保留原稿','保留原稿'),'');
  assert.equal(decisionDraft('x'.repeat(1199),'abc'),'');
  assert.equal(decisionDraft('',' 按你建议的方向继续，先给我看草稿。'),'');
  assert.equal(decisionDraft('归档；本月对内；下月再看','本月对内；下月再看'),'');
  assert.equal(decisionDraft('','先写简报'),'先写简报');
  assert.equal(decisionDraft('','  '),'');
});
test('foreground reading estimates group by day, exclude idle gaps and survive pause and expiration',async()=>{
  const {readingMeter}=await import('../desk/work.js');
  let time=new Date(2026,6,8,10).getTime(),raw;
  const store={getItem:()=>raw,setItem:(k,data)=>{raw=data;}};
  const get=()=>readingMeter(store,()=>time);
  let m=get();
  m.view('brief');time+=2000;m.pulse();time+=3000;m.view('full');time+=60000;m.stop();
  assert.deepEqual(m.totals(),{brief:1,full:1,ms:20000,paused:false});
  time+=3600000;m.pulse();time+=1000;m.stop();
  m=get();assert.equal(m.totals().ms,21000);
  m.pause(true);m.view('full');time+=5000;m.stop();
  assert.deepEqual(get().totals(),{brief:1,full:1,ms:21000,paused:true});
  time+=7*86400000;m.pause(false);
  assert.deepEqual(m.totals(),{brief:0,full:0,ms:0,paused:false});
  m.view('full');time+=1000;m.clear();assert.equal(get().totals().full,0);
  raw='broken';assert.equal(get().totals().ms,0);
  const disabled=readingMeter({getItem(){throw Error()},setItem(){throw Error()}},()=>time);
  disabled.view('brief');disabled.stop();assert.equal(disabled.totals().brief,1);
});
test('repeat decisions count distinct tasks within the last week and exclude unrelated blocks',async()=>{
  const {outcomes}=await import('../scripts/ledger.mjs');
  const now=Date.now();
  const rows=['choice','blocked','choice','choice'].map(outcome=>({task:'one',created:now,outcome}));
  rows.push({task:'two',created:now,outcome:'choice'},{task:'two',created:now-9*86400000,outcome:'choice'});
  assert.equal(outcomes(rows,now).repeatChoices,1);
});
const withFile=path=>delivered+'\n【文件】'+path;
test('verify only declared project artifacts, require a nonempty file, recheck before accepting or referencing',async t=>{
  const {writeFileSync}=await import('node:fs');
  const {dirs,opts,calls,beforeRemove}=fixture(t);
  const ledger=openLedger(join(dirs[2],'check-files'));
  const q=queue([dirs[0]],{...opts,ledger});beforeRemove(()=>q.close());
  const item={...job(0),briefing:true},path=join(dirs[0],'周报 初稿.md');
  const state=()=>q.snapshot().jobs[0];
  q.apply(item);calls[0].child.finish(withFile('周报 初稿.md'));
  assert.equal(state().outcome,'unchecked');assert.equal(q.brief(item.id).checks[0].status,'missing');
  const paused=stats=>assert.deepEqual([stats.execution.interruptions,stats.execution.untouched,stats.execution.untouchedAccepted],[1,0,0]);
  paused(q.snapshot().stats);
  const recheck=()=>q.apply({action:'recheck',id:item.id});
  assert.throws(()=>q.apply({action:'accept',id:item.id}));assert.throws(()=>q.reference(item.id,0));
  writeFileSync(path,'');recheck();assert.equal(q.brief(item.id).checks[0].status,'empty');
  writeFileSync(path,'abc');recheck();
  assert.deepEqual(q.brief(item.id).checks,[{path:'周报 初稿.md',status:'present',size:3}]);
  assert.equal(state().outcome,'result');assert.equal(q.reference(item.id,0).id,item.id);
  assert.doesNotMatch(JSON.stringify([q.snapshot(),ledger.rows()]),/周报 初稿/);
  unlinkSync(path);
  assert.throws(()=>q.reference(item.id,0));assert.throws(()=>q.apply({action:'accept',id:item.id}));
  assert.equal(state().outcome,'unchecked');assert.equal(q.snapshot().stats.accepted,0);
  writeFileSync(path,'abc');recheck();q.apply({action:'accept',id:item.id});
  assert.throws(recheck);assert.equal(q.snapshot().stats.accepted,1);
  unlinkSync(path);
  assert.throws(()=>q.resultRoot(item.id));
  assert.equal(state().state,'accepted');assert.equal(q.snapshot().stats.accepted,1);
  paused(q.snapshot().stats);
  q.close();
  const restored=queue([dirs[0]],{...opts,ledger:openLedger(join(dirs[2],'check-files'))});
  beforeRemove(()=>restored.close());
  paused(restored.snapshot().stats);assert.equal(restored.snapshot().stats.accepted,1);
  assert.equal(calls.length,1);
});
test('unsafe paths, folders and links stay unverified, without invoking an independent tool',async t=>{
  const {writeFileSync}=await import('node:fs');
  const {dirs,opts,calls}=fixture(t);const q=queue(dirs,opts);t.after(()=>q.close());
  configure(q,'project',{reviewer:'claude'},0,true);
  const reviewRevision=q.snapshot().projects[0].card.revision;
  const submit=()=>q.apply({...job(0),kind:'code',permission:'ask',briefing:true,reviewRevision});
  writeFileSync(join(dirs[1],'note.md'),'private');writeFileSync(join(dirs[0],'ok.md'),'123');
  symlinkSync(dirs[1],join(dirs[0],'redirect'),process.platform==='win32'?'junction':'dir');
  for(const path of ['../b/note.md',join(dirs[1],'note.md'),'https://example.org/file','~/.ssh/key','//host/file','C:\\share\\name','a:stream','CON.txt','.git/config','part','redirect/note.md','missing.md','ok.md\n【文件】missing.md']){
    submit();const n=calls.length;calls.at(-1).child.finish(withFile(path));
    assert.equal(calls.length,n,path);assert.equal(q.snapshot().jobs.at(-1).outcome,'unchecked',path);
  }
  submit();const n=calls.length;calls.at(-1).child.finish(withFile('ok.md'));
  assert.equal(calls.length,n+1);assert.equal(calls.at(-1).bin,'claude');calls.at(-1).child.finish(delivered);
});

test('a restart retains the verification requirement without retaining private filenames',async t=>{
  const {dirs,opts,calls,beforeRemove}=fixture(t);
  const home=join(dirs[2],'check-restart');
  const {writeFileSync}=await import('node:fs');
  const path=join(dirs[0],'private-report.md');
  writeFileSync(path,'data');
  let ledger=openLedger(home),q=queue([dirs[0]],{...opts,ledger});
  beforeRemove(()=>q.close());
  const a={...job(0),briefing:true};q.apply(a);
  calls[0].child.finish(withFile('private-report.md'));
  assert.equal(q.snapshot().jobs[0].outcome,'result');
  q.close();unlinkSync(path);
  ledger=openLedger(home);q=queue([dirs[0]],{...opts,ledger});
  const restored=q.snapshot().jobs[0];
  assert.doesNotMatch(JSON.stringify(ledger.rows()),/private-report/);
  assert.equal(restored.outcome,'unchecked');assert.ok(restored.resumable);
  for(const action of ['accept','recheck'])assert.throws(()=>q.apply({action,id:a.id}));
  assert.equal(q.snapshot().stats.accepted,0);
});
test('paused or cleared time cannot be restored by another stale window',async()=>{
  const {readingMeter}=await import('../desk/work.js');
  let raw,now=100;
  const store={getItem:()=>raw,setItem:(k,data)=>{raw=data;}};
  const a=readingMeter(store,()=>now),b=readingMeter(store,()=>now);
  b.view('full');now+=3000;a.pause(true);a.clear();b.stop();b.view('brief');
  assert.deepEqual(a.totals(),{brief:0,full:0,ms:0,paused:true});
  assert.deepEqual(readingMeter(store).totals(),a.totals());
  a.pause(false);b.view('full');a.clear();now+=5000;b.stop();
  assert.deepEqual(a.totals(),{brief:0,full:0,ms:0,paused:false});
  const broken=readingMeter({getItem:()=>raw,setItem(){throw Error()}});
  broken.pause(true);assert.equal(broken.sessionOnly(),true);
  assert.equal(broken.totals().paused,true);
});
test('malformed file declarations cannot masquerade as completed work',async t=>{
  const {dirs,calls,opts}=fixture(t);const q=queue(dirs,opts);t.after(()=>q.close());
  const {readBrief}=await import('../scripts/desk.mjs');
  for(const reply of ['【结果】已导出\n【核验/文件】缺失.pdf',withFile('a'.repeat(161)),
    withFile(''),withFile('a\n【文件】b\n【文件】c\n【文件】d')]){
    assert.equal(readBrief(reply),undefined);
    const a={...job(0),briefing:true};q.apply(a);calls.at(-1).child.finish(reply);
    assert.equal(q.snapshot().jobs.at(-1).outcome,'unchecked');
    assert.throws(()=>q.apply({action:'accept',id:a.id}));assert.throws(()=>q.reference(a.id,0));
  }
  configure(q,'project',{reviewer:'claude'},0,true);
  const reviewRevision=q.snapshot().projects[0].card.revision;
  q.apply({...job(0),kind:'code',permission:'ask',briefing:true,reviewRevision});
  const count=calls.length;
  calls.at(-1).child.finish('【结果】已导出\n【核验/文件】缺失.pdf');
  assert.equal(calls.length,count);
});
test('detect a changed folder and a file removed between presentation and acceptance',async t=>{
  const {dirs,opts,calls}=fixture(t);const q=queue(dirs,opts);t.after(()=>q.close());
  const {writeFileSync}=await import('node:fs');
  const a={...job(0),briefing:true};
  const file=join(dirs[0],'report.txt');
  writeFileSync(file,'artifact');q.apply(a);calls[0].child.finish(withFile('./report.txt'));
  assert.equal(q.resultRoot(a.id).root,dirs[0]);unlinkSync(file);
  assert.throws(()=>q.apply({action:'accept',id:a.id}));
  assert.equal(q.snapshot().jobs[0].outcome,'unchecked');
  renameSync(dirs[0],dirs[0]+'-old');mkdirSync(dirs[0]);writeFileSync(file,'other');
  q.apply({action:'recheck',id:a.id});assert.equal(q.brief(a.id).checks[0].status,'unavailable');
  assert.equal(q.snapshot().stats.accepted,0);
});
