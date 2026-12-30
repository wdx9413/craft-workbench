import assert from 'node:assert/strict';
import test from 'node:test';
import {mountTimeline} from '../web/task-timeline.js';

test('local timeline import, selection, stale reads and malformed evidence',async t=>{
  const prior=globalThis.document;
  t.after(()=>{globalThis.document=prior;});
  const element=()=>({children:[],replaceChildren(){this.children=[];},append(x){this.children.push(x);}});
  globalThis.document={createElement:element};
  const nodes={};
  mountTimeline({querySelector:key=>nodes[key]=element()});
  const picker=nodes['[data-trace-file]'],select=nodes['[data-trace-run]'],status=nodes['[data-trace-status]'],list=nodes['[data-trace-list]'];
  const load=file=>{picker.files=[file];return picker.onchange();};
  const goal='c'.repeat(24);
  const row={goal,at:new Date().toISOString(),plugin:'<script>',cmd:'decision',decision:{selected:'guard',reason:'risk'}};
  const run={task:'a'.repeat(24),run:'b'.repeat(24),chainObserved:true,funnel:{displayed:1},costUsd:0,rows:[row]};
  const report={format:'craft.timeline',goals:[{goal,task:run.task,runs:2,displayed:2,adopted:1,verified:1,feedback:1}],quality:{bound:2,total:3},runs:[run,{...run,run:null,rows:Array(501).fill({...row,decision:null})}]};
  let resolve;
  const pending=load({text:()=>new Promise(r=>{resolve=r;})});
  await load({text:()=>JSON.stringify(report)});
  resolve('bad');
  await pending;
  assert.match(status.textContent,/绑定任务 2/);
  assert.equal(select.disabled,false);
  assert.match(list.children[0].textContent,/费用 \$0/);
  assert.match(JSON.stringify(list),/guard/);
  assert.match(JSON.stringify(list),/同一工作.*2 轮.*验证 1/);
  assert.doesNotMatch(JSON.stringify(list),/script/);
  select.value='1';
  select.onchange();
  assert.match(list.children.at(-1).textContent,/500/);
  select.value='2';
  select.onchange();
  assert.equal(list.children.length,0);
  for(const invalid of [{size:40*1024*1024},{text:()=>'{}'},{text:()=>'{'}]){
    await load(invalid);
    assert.match(status.textContent,/无效/);
  }
  const browser={route:'ego-mcp',reason:'connection',login:'reused',action:'reload',readback:'matched'};
  await load({text:()=>JSON.stringify({...report,runs:[{...run,rows:[{...row,cmd:'browser',browser,ms:null}]}]})});
  assert.match(JSON.stringify(list),/ego-mcp · connection · reused · reload · matched/);
  assert.match(JSON.stringify(list),/耗时缺测/);
  await load({text:()=>JSON.stringify({...report,goals:undefined})});
  assert.doesNotMatch(JSON.stringify(list),/同一工作/);
  await load(undefined);
  assert.equal(select.disabled,true);
});
