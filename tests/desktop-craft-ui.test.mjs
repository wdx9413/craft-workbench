import assert from 'node:assert/strict';
import {controls} from './desk-craft-ui.mjs';
import {setImmediate as settle} from 'node:timers/promises';
import test from 'node:test';
import {t as label} from '../desk/i18n.js';

test('desktop folder selection, failed turns and read-only inspection never replay work',async t=>{
  const ui=controls(t,()=>assert.fail('the desktop must use IPC'));
  const calls=[],notifications=[];
  const state={rev:1,clients:['codex','claude'],projects:[{inbox:true,path:'/inbox'},{locked:true,path:'/locked'}],settings:{labs:{}},jobs:[]};
  let folder,deny=false;
  window.__TAURI__={core:{async invoke(action,args){
    if(action==='choose_project_folder'){if(deny)throw Error();return folder;}
    if(action==='notify')notifications.push(args);
    if(action!=='workbench_request')return;
    const request=JSON.parse(args.body);calls.push(request);
    const reply=body=>({status:200,body:JSON.stringify(body)});
    if(request.action==='status')return reply(state);
    if(request.action==='add'){
      state.rev++;state.projects.push({name:'selected',path:request.path});return reply({...state,project:2});
    }
    if(request.action==='craftProbe'){
      if(request.project!==2)throw Error();
      return reply({ready:true,model:'demo',target:'sha256:'+'1'.repeat(64)});
    }
    if(request.action==='hosts')return reply({hosts:[{client:'codex',available:true,login:'ready',hooks:{untrustedCount:1}}]});
    if(request.action==='output')return reply(request.id==='report'?{text:'report',brief:{checks:[{path:'note.txt',status:'present',size:5}]}}:{text:''});
    if(request.action==='submit'&&request.parent==='report'){
      const turn={...request,task:'report',title:request.text,state:'queued',created:Date.now()};
      return reply({...state,rev:++state.rev,jobs:[turn]});
    }
    if(request.action==='submit')return {status:409,body:'{}'};
    return reply({});
  }}};
  await import('../desk/desk.js');await settle();
  assert.equal(ui.healthDot.hidden,false);
  const stats=ui.tabs.find(btn=>btn.dataset.settingsTab==='capabilities');stats.click();
  assert.equal(ui.acceptanceStats.textContent,label('cap.empty'));
  ui.craftToggle.click();await settle();
  assert.equal(ui.craftStatus.textContent,label('craft.invalid'));
  assert.equal(ui.craftProject.children[1].disabled,true);
  await ui.craftFolder.click();assert.equal(calls.some(r=>r.action==='add'),false);
  deny=true;await ui.craftFolder.click();assert.equal(ui.notice.textContent,label('craft.directory'));
  deny=false;folder='/chosen';await ui.craftFolder.click();
  assert.equal(calls.find(r=>r.action==='add').recordNote,false);assert.equal(ui.craftProject.selectedIndex,2);
  assert.ok(ui.craftStatus.textContent.includes('demo'));
  ui.prompt.value='read folder';ui.prompt.oninput();await ui.composer.onsubmit(new Event('submit'));
  assert.equal(ui.notice.textContent,label('craft.rejected'));assert.equal(ui.prompt.value,'read folder');
  const poll=async job=>{state.rev++;state.jobs=job?[job]:[];t.mock.timers.tick(1100);await settle();};
  state.projects[2].locked=true;await poll();
  assert.equal(ui.send.disabled,true);assert.equal(ui.craftStatus.textContent,label('craft.directory'));
  assert.equal(ui.craftProject.children[2].disabled,true);
  state.projects[2].locked=false;await poll();
  assert.equal(ui.craftProject.selectedIndex,2);assert.equal(ui.craftProject.children[2].disabled,false);
  assert.equal(ui.prompt.value,'read folder');assert.equal(calls.filter(r=>r.action==='submit').length,1);
  assert.equal(ui.send.disabled,true);await ui.craftRefresh.click();assert.equal(ui.send.disabled,false);
  state.projects[2]={name:'different',path:'/changed'};await poll();
  assert.equal(ui.craftProject.selectedIndex,-1);assert.equal(ui.send.disabled,true);
  assert.equal(ui.prompt.value,'read folder');
  ui.craftToggle.click();ui.prompt.value='';ui.prompt.oninput();
  const base={id:'failed',project:2,created:Date.now(),title:'read',client:'craft',state:'failed',craftError:'changed',resumable:true};
  document.hasFocus=()=>false;await poll(base);
  assert.equal(notifications.length,1);
  assert.equal(ui.agenda.querySelector('.home-result-body').children[0].textContent,label('craft.changed'));
  ui.agenda.querySelector('.unblock-actions').children[0].click();await settle();
  assert.ok(ui.historyModal.open);assert.equal(ui.historyComposer.hidden,false);
  ui.historyModal.close();ui.historyModal.dispatchEvent(new Event('close'));
  await poll({...base,client:'craft',state:'review',outcome:'blocked',craftError:undefined,resumable:false,reason:'需要重新核对'});
  assert.equal(ui.agenda.querySelector('.unblock-actions'),undefined);
  assert.equal(ui.agenda.querySelector('.home-result-body').children[0].textContent,'需要重新核对');
  const approval={id:'review',client:'codex',state:'approval',title:'check',project:2,created:Date.now(),approval:{key:'1',label:'check'},activity:{label:'reading',count:1}};
  await poll(approval);assert.equal(notifications.length,3);
  ui.historyBtn.click();await settle();
  assert.ok(ui.historyThread.querySelector('.decision'));
  assert.ok(ui.historyThread.querySelector('.activity-strip'));
  await poll({...approval,state:'accepted',approval:undefined,activity:undefined,sessionNumber:1,extraDirs:['/second']});
  assert.ok(ui.historyContent.querySelector('.ok'));
  assert.equal(notifications.length,3);
  ui.historyModal.close();ui.historyModal.dispatchEvent(new Event('close'));
  document.hasFocus=()=>true;
  state.stats={tasks:1,reviewed:0,unreviewed:1,first:0,accepted:0,corrections:0,decisions:2,
    execution:{runs:1,handoffs:0,repairs:0,failed:1,interruptions:1}};
  await poll({id:'report',client:'codex',state:'review',outcome:'result',hasFiles:true,project:2,created:Date.now(),title:'summary',resumable:true});
  stats.click();
  assert.match(ui.executionStats.textContent,/人工决定 2 次 · 打断 1 轮/);
  assert.match(ui.acceptanceStats.textContent,/未评价 1 项/);
  assert.equal(ui.agenda.querySelector('.home-result-body').children.at(-1).textContent,label('files.scope'));
  ui.historyBtn.click();await settle();
  const checks=ui.historyThread.querySelector('.checks');
  assert.equal(checks.children[0].textContent,label('files.scope'));assert.match(checks.children[1].textContent,/note.txt/);
  await checks.children.at(-1).click();assert.ok(calls.some(r=>r.action==='recheck'&&r.id==='report'));
  ui.historyModal.close();ui.historyModal.dispatchEvent(new Event('close'));
  ui.agenda.querySelector('.home-result-reply').click();
  assert.equal(ui.craftToggle.disabled,true);
  ui.prompt.value='只读核对摘要';ui.prompt.oninput();await ui.composer.onsubmit(new Event('submit'));
  const followup=calls.find(r=>r.parent==='report');
  assert.equal(followup.client,'codex');assert.equal(followup.permission,'read');
  assert.equal(ui.toast.textContent,label('home.autoContinued',{title:'summary'}));
  await poll({...base,id:'native',client:'codex',craftError:undefined,resumable:false,canHandoff:true});
  ui.historyBtn.click();await settle();
  const inspect=ui.historyThread.querySelector('.btn-ghost');
  assert.equal(inspect.textContent,label('handoff.inspect',{name:'Claude'}));inspect.click();
  ui.historyPrompt.value='核对进度';ui.historyPrompt.oninput();await ui.historyComposer.onsubmit(new Event('submit'));
  const attempts=calls.filter(r=>r.action==='submit');
  assert.equal(attempts.length,3);assert.equal(attempts[2].permission,'read');assert.equal(attempts[2].handoffFrom,'native');
  assert.equal(attempts[2].client,'claude');assert.equal(ui.historyPrompt.value,'核对进度');
});
