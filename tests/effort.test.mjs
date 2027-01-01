import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as settle} from 'node:timers/promises';
import {controls} from './desk-craft-ui.mjs';
import {setLocale,t as label} from '../desk/i18n.js';
import {outcomes} from '../scripts/ledger.mjs';

test('time entry is voluntary, local to a finished turn, correctable and independent of feedback and drafts',async t=>{
  const now=Date.UTC(2026,8,15,12);
  const job={id:'one',client:'codex',title:'read',project:0,kind:'review',created:now-8*86400000,
    started:now-8*86400000,state:'running'};
  const state={projects:[{name:'one',path:'/one'}],settings:{labs:{}},jobs:[job],rev:1};
  const edits=[];
  let reject=false;
  const ui=controls(t,body=>{
    if(body.action==='status')return state;
    if(body.action==='output')return {text:'answer'};
    if(body.action!=='effort')return {};
    edits.push(body);
    if(reject)return {errorCode:'changed'};
    job.humanMs=body.value;state.rev++;return state;
  });
  const poll=async()=>{state.rev++;t.mock.timers.tick(1100);await settle();};
  await import('../desk/desk.js');await settle();
  ui.historyBtn.click();await settle();
  const field=name=>ui.historyThread.querySelector('.effort-'+name);
  const save=async value=>{field('minutes').value=value;await field('form').onsubmit(new Event('submit'));};
  assert.equal(field('minutes'),undefined);
  Object.assign(job,{ended:now,state:'failed',humanMs:null});await poll();
  assert.equal(field('minutes').value,'');assert.equal(field('clear'),undefined);
  assert.equal(field('summary').textContent,label('effort.add'));
  for(const invalid of ['','  ','-1','1e3','0.001','100000','12:30']){
    await save(invalid);assert.equal(field('error').textContent,label('effort.invalid'));
  }
  assert.equal(edits.length,0);
  field('minutes').value='1.25';await poll();assert.equal(field('minutes').value,'1.25');
  ui.historyThread.querySelector('.effort').open=true;
  job.filed=true;await poll();
  assert.equal(field('minutes').value,'1.25');assert.ok(ui.historyThread.querySelector('.effort').open);
  reject=true;await save('1.25');assert.equal(field('error').textContent,label('effort.conflict'));
  assert.equal(field('minutes').value,'1.25');
  reject=false;await save('1.25');
  assert.equal(field('summary').textContent,label('effort.recorded',{minutes:'1.25'}));
  await save('0');assert.equal(field('minutes').value,'0');
  await field('clear').click();assert.equal(field('minutes').value,'');
  assert.deepEqual(edits,[[null,75000],[null,75000],[75000,0],[0,null]].map(([key,value])=>({action:'effort',id:job.id,key,value})));
  ui.historyThread.querySelector('.effort').open=true;
  field('minutes').value='1.25';job.humanMs=120000;await poll();
  assert.equal(field('minutes').value,'1.25');assert.ok(ui.historyThread.querySelector('.effort').open);
  assert.equal(field('summary').textContent,label('effort.recorded',{minutes:'2'}));
  assert.equal(field('error').textContent,label('effort.changed'));
  await save('1.25');assert.equal(edits.length,4);
  job.filed=false;await poll();assert.equal(field('minutes').value,'1.25');
  field('keep').click();await save('1.25');
  assert.deepEqual(edits.at(-1),{action:'effort',id:job.id,key:120000,value:75000});
  ui.historyThread.querySelector('.effort').open=true;
  field('minutes').value='4.2';job.humanMs=null;await poll();
  field('reset').click();assert.equal(field('minutes').value,'');assert.equal(edits.length,5);
  assert.equal(job.state,'failed');
  ui.historyModal.close();ui.historyModal.dispatchEvent(new Event('close'));
  const tab=ui.tabs.find(btn=>btn.dataset.settingsTab==='capabilities');
  const show=async rows=>{
    state.stats=outcomes(rows,now);await poll();tab.click();
    assert.doesNotMatch(ui.effortStats.textContent,/\{|undefined|null|NaN/);
    return ui.effortStats.textContent;
  };
  for(const locale of ['zh','en','ja']){
    setLocale(locale);
    assert.equal(await show([]),'');assert.ok(ui.effortStats.hidden);
    assert.equal(await show([job]),label('effort.missing',{turns:1}));
    assert.ok(!ui.effortStats.hidden);assert.notEqual(ui.executionStats.textContent,label('cap.none'));
    assert.match(ui.executionStats.textContent,/691,?200/);
    const zero={...job,id:'two',humanMs:0};
    assert.equal(await show([zero]),label('effort.total',{turns:1,minutes:'0'}));
    assert.equal(await show([job,{...zero,humanMs:90000}]),label('effort.partial',{turns:2,measured:1,minutes:'1.5'}));
  }
  setLocale('zh');
});
