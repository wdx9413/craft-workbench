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
    write:o=>sent.push(o), text:s=>output.push(s), session:id=>ids.push(id),
    ask:(label,answer)=>prompts.push({label,answer}), done:()=>{complete=true;}
  });
  return {sent,output,prompts,ids,receive:channel,complete:()=>complete};
}
test('Codex checks effective access before sending and routes one native decision',()=>{
  const c=session('codex');
  c.receive({id:1,result:{}});
  const reply={thread:{id:'abc',ephemeral:false},cwd:'/project',sandbox:{type:'workspaceWrite',networkAccess:false},approvalPolicy:'on-request',approvalsReviewer:'user'};
  c.receive({id:2,result:reply});
  assert.equal(c.sent.at(-1).method,'turn/start');
  c.receive({id:3,result:{turn:{id:'t'}}});
  c.receive({id:55,method:'item/commandExecution/requestApproval',params:{threadId:'abc',turnId:'t',command:'show'}});
  c.prompts[0].answer(false);
  assert.deepEqual(c.sent.at(-1),{id:55,result:{decision:'decline'}});
  c.receive({method:'item/agentMessage/delta',params:{threadId:'abc',turnId:'t',delta:'hello'}});
  c.receive({method:'turn/completed',params:{threadId:'abc',turn:{id:'t',status:'completed'}}});
  assert.equal(c.complete(),true);assert.deepEqual(c.output,['hello']);
  const bad=session('codex',{permission:'read'});
  bad.receive({id:1,result:{}});
  assert.throws(()=>bad.receive({id:2,result:reply}));
  assert.equal(bad.sent.at(-1).method,'thread/start');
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

test('Codex does not mistake commentary for the final answer or duplicate completed chunks',()=>{
  const c=session('codex',{permission:'read',session:'abc'});
  c.receive({id:1,result:{}});
  assert.equal(c.sent.at(-1).method,'thread/resume');
  c.receive({id:2,result:{thread:{id:'abc',ephemeral:false},cwd:'/project',sandbox:{type:'readOnly'},approvalPolicy:'never'}});
  c.receive({id:3,result:{turn:{id:'t'}}});
  const event=(method,params)=>c.receive({method,params:{threadId:'abc',turnId:'t',...params}});
  event('item/agentMessage/delta',{itemId:'first',delta:'progress'});
  event('item/completed',{item:{type:'agentMessage',id:'first',text:'progress'}});
  event('item/completed',{item:{type:'agentMessage',id:'second',text:'answer'}});
  assert.equal(c.output.join(''),'progress\n\nanswer');
  assert.throws(()=>event('turn/completed',{turn:{id:'different',status:'completed'}}));
  assert.ok(!c.complete());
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
  assert.deepEqual(childEnvironment({NODE_OPTIONS:'secret',GIT_DIR:'bad',SC_TASK_ID:'old'},'/x'),{PWD:'/x'});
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
