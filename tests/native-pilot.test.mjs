import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {openLedger} from '../scripts/ledger.mjs';
import {conversation} from '../scripts/native.mjs';
import {pluginReport,plugins} from '../scripts/hosts.mjs';

function session(client, extra={}) {
  const sent=[], output=[], prompts=[], ids=[];
  let complete;
  const channel=conversation({client,cwd:'/project',permission:'ask',text:'hello',...extra},{
    input:text=>sent.push(text), write:o=>sent.push(o), text:s=>output.push(s), session:id=>ids.push(id),
    ask:(label,answer)=>prompts.push({label,answer}), done:()=>{complete=true;}
  });
  return {sent,output,prompts,ids,receive:channel,complete:()=>complete};
}
test('Codex uses read-only analysis and explicit full access for writes without bypassing hook trust',()=>{
  for(const permission of ['read','ask']){
    const args=argumentsFor({client:'codex',permission,session:'original',model:'gpt-5.4',effort:'high',unrestrictedExec:true});
    assert.deepEqual(args.slice(0,2),['exec','--json']);
    assert.ok(!args.includes('--dangerously-bypass-hook-trust'));
    assert.ok(args.includes('-m')&&args.includes('gpt-5.4'));
    assert.ok(args.includes('model_reasoning_effort="high"'));
    if(permission==='ask'){
      assert.ok(args.includes('--dangerously-bypass-approvals-and-sandbox'));
      assert.equal(args.includes('--sandbox'),false);
    }else{
      assert.equal(args[args.indexOf('--sandbox')+1],'read-only');
      assert.ok(args.includes('approval_policy="never"'));
    }
    assert.deepEqual(args.slice(-3),['resume','original','-']);
    const c=session('codex',{permission,session:'original'});
    assert.deepEqual(c.sent,['hello']);
    assert.throws(()=>c.receive({type:'thread.started',thread_id:'other'}));
    assert.throws(()=>c.receive({type:'turn.completed'}));
    assert.equal(c.complete(),undefined);
  }
});
test('default and explicit sandbox choices keep native Hook trust checks',()=>{
  for(const permission of ['ask','read']){
    const args=argumentsFor({client:'codex',permission,unrestrictedExec:false});
    assert.equal(args[args.indexOf('--sandbox')+1],permission==='ask'?'workspace-write':'read-only');
    assert.ok(!args.some(a=>a.startsWith('--dangerously')));
    assert.deepEqual(argumentsFor({client:'codex',permission}),args);
  }
});
test('Ledger never persists source text, results or executable approvals',t=>{
  const root=mkdtempSync(join(tmpdir(),'ledger-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const db=openLedger(root);
  const id=randomUUID();
  db.save({id,root,client:'agy',kind:'review',session:'original',state:'running',text:'private',title:'private',output:'private',prompt:'private'});
  assert.throws(()=>openLedger(root));
  db.close();
  const again=openLedger(root);
  assert.equal(again.rows()[0].session,'original');
  assert.ok(!JSON.stringify(again.rows()).includes('private'));
  again.close();
});
test('missing, disabled and unobserved plugins are distinct',()=>{
  const p=pluginReport('codex',{installed:[{name:plugins[0],pluginId:plugins[0]+'@craft-marketplace',enabled:false}]});
  assert.deepEqual(p.disabled,[plugins[0]]);
  assert.equal(p.missing.length,5);
  assert.throws(()=>pluginReport('codex',{}));
});

test('Codex renders completed messages once and never accepts a failed turn',()=>{
  const c=session('codex');
  c.receive({type:'thread.started',thread_id:'abc'});
  c.receive({type:'turn.started'});
  for(const text of ['progress','progress','answer'])
    c.receive({type:'item.completed',item:{id:text,type:'agent_message',text}});
  assert.equal(c.output.join(''),'progress\n\nanswer');
  assert.throws(()=>c.receive({type:'turn.failed'}));
  assert.ok(!c.complete());
});
test('automatic routing includes Antigravity equally and respects paused tools',async()=>{
  const {queue}=await import('../scripts/desk.mjs');
  const q=queue([process.cwd()],{env:{CRAFT_PILOT_AGENT:'agy'},find:name=>name});
  try{
    assert.equal(q.suggest('code').client,'agy');
    assert.equal(q.suggest('code','agy').client,'agy');
    q.apply({id:randomUUID(),action:'settings',value:{tools:{agy:{paused:true}}}});
    assert.notEqual(q.suggest('code').client,'agy');
  }finally{q.close();}
});

import {hostManager,childEnvironment} from '../scripts/hosts.mjs';
import {argumentsFor} from '../scripts/native.mjs';
import {outcomes} from '../scripts/ledger.mjs';
import {start} from '../scripts/desk.mjs';

test('the installer confirms the configured source, only adds missing entries, and checks again',async()=>{
  const key=plugins[0],calls=[];
  const source='https://github.com/wdx9413/craft-marketplace.git';
  for(const client of ['claude','codex']){
    let installed=false,origin='https://example.invalid';
    const run=async(bin,args)=>{
      calls.push([bin,...args]);
      const entry={id:key+'@craft-marketplace',enabled:true,version:'local'};
      const rows=installed?[entry]:[];
      if(args[0]==='login'||args[0]==='auth')return {stdout:'{"loggedIn":true}'};
      if(args[1]==='marketplace')return {stdout:JSON.stringify([{name:'craft-marketplace',url:origin}])};
      if(args[1]==='list')return {stdout:JSON.stringify(client==='codex'?{installed:rows}:rows)};
      assert.deepEqual(args,['plugin',client==='codex'?'add':'install',key+'@craft-marketplace']);
      installed=true;return {stdout:''};
    };
    const m=hostManager({[client]:client},{},run);
    await assert.rejects(m.install(client,[key]),/来源/);
    assert.equal(installed,false);
    origin=source;
    await assert.rejects(m.install(client,['arbitrary']));
    await assert.rejects(m.install(client,[key,key]));
    const after=await m.install(client,[key]);
    assert.deepEqual(after.plugins.enabled,[key]);
    await assert.rejects(m.install(client,[key]),/状态/);
    const summary=await m.status();
    assert.equal(summary.find(h=>h.client===client).login,'ready');
    assert.equal(summary.filter(h=>!h.available).length,2);
  }
  const m=hostManager({claude:'claude'},{},async()=>{throw Object.assign(Error(),{stderr:'not logged in'});});
  const failed=(await m.status()).find(h=>h.client==='claude');
  assert.equal(failed.login,'missing');assert.ok(!failed.plugins);
  assert.equal(calls.filter(c=>['install','add'].includes(c[2])).length,2);
});
test('CLI control handles refusals, non-matching and interrupted messages',()=>{
  const c=session('claude',{permission:'read'});
  const setup=c.sent[0].request_id;
  c.receive({type:'control_response',response:{request_id:setup,subtype:'success',response:{current_permission_mode:'dontAsk'}}});
  c.receive({type:'system',subtype:'init',cwd:'/project',session_id:'session',permissionMode:'dontAsk'});
  c.receive({type:'control_request',request_id:'task',request:{subtype:'can_use_tool',tool_name:'Edit',input:{}}});
  assert.equal(c.sent.at(-1).response.response.behavior,'deny');
  assert.equal(c.prompts.length,0);
  c.receive({type:'stream_event',session_id:'session',event:{delta:{type:'text_delta',text:'partial'}}});
  assert.throws(()=>c.receive({type:'result',subtype:'success',session_id:'wrong'}));
  c.receive({type:'result',subtype:'success',session_id:'session',result:'partial'});
  assert.deepEqual(c.output,['partial']);
  assert.equal(c.complete(),true);
  const a=session('agy',{session:'original',permission:'read'});
  a.receive({id:1,result:{agentCapabilities:{loadSession:true}}});
  assert.equal(a.sent.at(-1).method,'session/load');
  a.receive({method:'session/update',params:{sessionId:'original',update:{sessionUpdate:'agent_message_chunk',content:{text:'old'}}}});
  a.receive({id:2,result:{}});
  assert.equal(a.sent.at(-1).params.modeId,'plan');
  a.receive({id:3,result:{}});
  a.receive({id:13,method:'session/request_permission',params:{sessionId:'original',toolCall:{},options:[{kind:'allow_always'}]}});
  assert.equal(a.sent.at(-1).result.outcome.outcome,'cancelled');
  assert.deepEqual(a.output,[]);
  assert.throws(()=>a.receive({id:4,result:{stopReason:'cancelled'}}));
  assert.throws(()=>session('agy',{session:'s'}).receive({id:1,result:{}}));
  assert.ok(argumentsFor({client:'claude',permission:'ask',session:'abc'}).includes('--resume'));
  assert.deepEqual(childEnvironment({NODE_OPTIONS:'secret',GIT_DIR:'bad',SC_TASK_ID:'old',CRAFT_WORKBENCH_TASK_ID:'stale'},'/x'),{PWD:'/x'});
});
test('a correction remains visible under the same task after a later acceptance',()=>{
  const row={task:'original',kind:'review',client:'codex',created:100,decisions:1};
  const stats=outcomes([{...row,feedback:'revise'},{...row,feedback:'accept'},{...row,task:'future',created:120}],110);
  assert.deepEqual([stats.first,stats.accepted,stats.decisions,stats.corrections,stats.tasks],[0,1,2,1,1]);
  assert.equal(stats.routing.review.codex.measured,0);
});
test('desktop uses authenticated IPC with no browser origin and supports adding a project',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'desk-ipc-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const desk=await start([],{desktop:true,quiet:true,find:()=>null});
  t.after(desk.close);
  const {origin,hash}=new URL(desk.url);
  const token=hash.slice(7);
  assert.equal(token.length,43);
  const send=(body,headers={})=>fetch(origin+'/api/desk',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
  assert.equal((await fetch(origin)).status,403);
  assert.equal((await send({action:'status'},{origin})).status,403);
  assert.equal((await send({action:'status'},{Authorization:'Bearer wrong'})).status,403);
  assert.equal((await send({action:'add',path:'relative'})).status,400);
  assert.equal((await (await send({action:'add',path:dir})).json()).project,0);
  assert.equal((await (await send({action:'hosts'})).json()).hosts.filter(h=>h.available).length,0);
  assert.equal((await send({action:'install',client:'codex'})).status,400);
  assert.equal((await send({action:'submit',id:randomUUID(),text:'read',project:0,kind:'review'})).status,409);
  assert.equal((await send({action:'status',text:'x'.repeat(32500)})).status,413);
});

test('weekly decisions retain older attempts and exclude mixed clients from routing',()=>{
  const now=10*86400000, old=1, recent=now-10;
  const row=(feedback,created,extra={})=>({task:'one',kind:'code',client:'codex',created,feedback,...extra});
  const accepted=row('accept',recent), earlier=row('revise',old);
  const utcStart=4*86400000;
  assert.deepEqual(outcomes([row('accept',utcStart-1)],now).firstPass,[0,0]);
  assert.deepEqual(outcomes([row('accept',utcStart)],now).firstPass,[1,1]);
  assert.deepEqual(outcomes([accepted,earlier],now).firstPass,[0,1]);
  assert.deepEqual(outcomes([earlier],now).firstPass,[0,0]);
  assert.deepEqual(outcomes([row('accept',old,{feedbackAt:recent})],now).firstPass,[1,1]);
  assert.deepEqual(outcomes([row('accept',old),accepted],now).firstPass,[0,1]);
  assert.deepEqual(outcomes([row('accept',old),row('revise',recent)],now).accepted,0);
  assert.deepEqual(outcomes([earlier,{...accepted,client:'claude'}],now).routing,{});
  assert.deepEqual(outcomes([earlier,row(undefined,recent)],now).firstPass,[0,0]);
  assert.deepEqual(outcomes([accepted,row('revise',now+1)],now).firstPass,[1,1]);
});
