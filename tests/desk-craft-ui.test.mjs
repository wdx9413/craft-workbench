import assert from 'node:assert/strict';
import {controls} from './desk-craft-ui.mjs';
import {setImmediate as settle} from 'node:timers/promises';
import test from 'node:test';
import {t as label} from '../desk/i18n.js';

test('Craft composer pins the selected destination, keeps rejected drafts and resumes only the selected task',async t=>{
  const target='sha256:'+'a'.repeat(64),model='test-group';
  const projects=[{name:'sandbox',path:'/sandbox'},{name:'second',path:'/second'}];
  const state={projects,settings:{labs:{}},rev:1,jobs:[]};
  const submissions=[];
  let probe={ready:false,reason:'unconfigured'},conflict='craft_owned',release;
  const ui=controls(t,body=>{
    if(body.action==='status')return state;
    if(body.action==='hosts')return {hosts:[]};
    if(body.action==='craftProbe')return probe;
    if(body.action==='output')return {text:'answer'};
    if(body.action!=='submit')return {};
    submissions.push(body);
    if(conflict==='lost')throw Error('lost response');
    if(conflict)return {errorCode:conflict};
    const job={...body,title:body.text,task:body.parent||body.id,created:Date.now(),state:'review',outcome:'result',
      model,target,resumable:true,resumeCommand:'craft resume demo'};
    return {...state,rev:++state.rev,jobs:[job]};
  });
  await import('../desk/desk.js');await settle();
  const type=(node,value)=>{node.value=value;node.oninput();};
  const send=form=>form.onsubmit(new Event('submit'));
  ui.openCraft.click();await settle();
  assert.equal(ui.craftOptions.hidden,false,ui.notice.textContent);
  assert.match(ui.craftStatus.textContent,/craft auth status/);
  for(const files of [[],[{type:'image/png'}]]){
    const ev=Object.assign(new Event('paste',{cancelable:true}),{clipboardData:{files,getData:()=>''}});
    ui.prompt.dispatchEvent(ev);assert.equal(ev.defaultPrevented,!!files.length);
    ui.composer.dispatchEvent(Object.assign(new Event('drop'),{dataTransfer:{files,getData:()=>files.length?'':'file:///sample'}}));
    assert.equal(ui.notice.textContent,label('craft.unsupported'));
  }
  type(ui.prompt,'read the sample');assert.equal(ui.send.disabled,true);
  probe=new Promise(resolve=>{release=resolve;});
  const stale=ui.craftRefresh.click();
  ui.craftProject.value='1';probe={ready:true,model,target};await ui.craftProject.onchange();
  release({ready:true,model:'stale',target});await stale;
  assert.ok(ui.craftStatus.textContent.includes(model));
  type(ui.craftSession,'../outside');assert.equal(ui.send.disabled,true);
  type(ui.craftSession,'demo');type(ui.prompt,'修改文件');assert.equal(ui.send.disabled,true);
  await send(ui.composer);assert.equal(submissions.length,0);
  type(ui.prompt,'read the sample');assert.equal(ui.send.disabled,false);
  await send(ui.composer);
  assert.equal(ui.notice.textContent,label('craft.owned'));
  assert.equal(ui.prompt.value,'read the sample');assert.equal(ui.craftSession.value,'demo');
  assert.deepEqual(submissions[0],{action:'submit',id:submissions[0].id,client:'craft',permission:'read',kind:submissions[0].kind,
    text:'read the sample',project:1,sessionId:'demo',expectModel:model,expectTarget:target});
  conflict='';await send(ui.composer);await settle();
  assert.equal(ui.prompt.value,'');assert.equal(ui.craftSession.value,'');
  ui.agenda.querySelector('.home-result-reply').click();await settle();
  assert.ok(ui.historyModal.open);
  const command=ui.historyThread.querySelector('.craft-command');
  assert.equal(command.children[1].textContent,'craft resume demo');
  const copy=command.children[2];await copy.click();assert.equal(copy.textContent,label('craft.copyManually'));
  assert.equal(ui.selection,'craft resume demo');
  navigator.clipboard={writeText:async value=>{ui.copied=value;}};await copy.click();
  assert.equal(ui.copied,ui.selection);assert.equal(copy.textContent,label('craft.copied'));
  type(ui.historyPrompt,'修改文件');assert.equal(ui.historySend.disabled,true);
  assert.equal(ui.craftHistoryError.textContent,label('craft.unsupported'));
  await send(ui.historyComposer);assert.equal(submissions.length,2);
  type(ui.historyPrompt,'what about the second line?');assert.equal(ui.historySend.disabled,false);
  conflict='rejected';await send(ui.historyComposer);
  assert.equal(ui.historyPrompt.value,'what about the second line?');assert.equal(ui.historySend.disabled,true);
  assert.equal(ui.craftHistoryError.textContent,label('craft.rejected'));
  conflict='';type(ui.historyPrompt,'read the second line');await send(ui.historyComposer);
  assert.equal(ui.historyPrompt.value,'');assert.equal(submissions.length,4);
  for(const turn of submissions.slice(2)){
    assert.equal(turn.parent,submissions[1].id);assert.equal(turn.sessionId,undefined);assert.equal(turn.project,1);
    assert.equal(turn.permission,'read');assert.equal(turn.expectTarget,target);assert.equal(turn.expectModel,model);
  }
  // A lost submit response is reconciled by ID, not retried or left ready to send twice.
  for(const text of ['请继续吧。','Continue','続けて','继续']){
    type(ui.historyPrompt,text);assert.equal(ui.historySend.disabled,false,text);
  }
  conflict='lost';await send(ui.historyComposer);
  const latest=submissions.at(-1);
  assert.equal(ui.historySend.disabled,true);assert.equal(ui.historyPrompt.value,'继续');
  assert.equal(latest.text,'继续');assert.equal(latest.permission,'read');
  await send(ui.historyComposer);assert.equal(submissions.length,5);
  state.jobs=[{...latest,task:submissions[1].id,model,target,resumable:true,state:'review',outcome:'result',title:latest.text,created:Date.now()}];
  state.rev++;t.mock.timers.tick(1100);await settle();
  assert.equal(ui.historyPrompt.value,'');assert.equal(ui.historySend.disabled,true);
  assert.equal(submissions.length,5);
  type(ui.historyPrompt,'wait for receipt');await send(ui.historyComposer);
  ui.historyModal.close();ui.historyModal.dispatchEvent(new Event('close'));
  type(ui.prompt,'different draft');
  state.jobs=[{...state.jobs[0],id:submissions.at(-1).id}];state.rev++;t.mock.timers.tick(1100);await settle();
  ui.historyBtn.click();assert.equal(ui.historyPrompt.value,'');assert.equal(ui.prompt.value,'different draft');
  ui.historyModal.close();ui.historyModal.dispatchEvent(new Event('close'));
  type(ui.craftSession,'imported');await send(ui.composer);assert.equal(ui.send.disabled,true);
  const fresh=submissions.at(-1);
  state.jobs=[{...state.jobs[0],id:fresh.id,task:fresh.id}];state.rev++;t.mock.timers.tick(1100);await settle();
  assert.equal(ui.prompt.value,'');assert.equal(ui.craftSession.value,'');assert.equal(submissions.length,7);
  ui.craftToggle.click();assert.equal(ui.craftOptions.hidden,true);
});
