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
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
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
  return {dirs,calls,opts};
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
