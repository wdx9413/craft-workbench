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
      child.finish=(text='complete',code=0)=>{child.stdout.write(text);child.emit('close',code);};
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
  assert.ok(calls[0].args.includes('read-only'));assert.ok(calls[1].args.includes('plan'));
  assert.equal(calls[0].options.env.SC_TASK_ID,undefined);
  assert.equal(calls[0].options.env.CODEX_THREAD_ID,undefined);
  assert.deepEqual(calls[0].options.env,{PWD:dirs[3]});
  assert.equal(calls[0].child.stdin.read().toString(),a.text+'\n');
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
  rmSync(dirs[2],{recursive:true});symlinkSync(dirs[1],dirs[2]);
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
  assert.equal((await send(a)).status,400);assert.equal(calls.length,1);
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
