import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, readFileSync} from 'node:fs';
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
