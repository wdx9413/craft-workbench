import test from 'node:test';
import assert from 'node:assert/strict';
import {run,inventory,decide,executable} from '../scripts/pilot.mjs';
import {readFileSync,mkdirSync,mkdtempSync,rmSync,writeFileSync,realpathSync,chmodSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('Windows discovers the native npm Claude binary, never a project shim or relative path',t=>{
  const root=mkdtempSync(join(tmpdir(),'desk native '));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const env={HOME:root,PATH:root};
  writeFileSync(join(root,'claude.cmd'),'not executable');
  assert.equal(executable('claude',env,'win32'),undefined);
  const bin=join(root,'node_modules','@anthropic-ai','claude-code','bin');
  mkdirSync(bin,{recursive:true});writeFileSync(join(bin,'claude.exe'),'native');
  assert.equal(executable('claude',env,'win32'),join(bin,'claude.exe'));
  const shims=join(root,'node_modules','.bin');mkdirSync(shims);writeFileSync(join(shims,'claude.exe'),'local');
  assert.equal(executable('claude',{HOME:root,PATH:shims},'win32'),undefined);
  assert.equal(executable('claude',{HOME:root,PATH:'.'},'win32'),undefined);
  writeFileSync(join(root,'claude.exe'),'native');
  assert.equal(executable('claude',env,'win32'),join(root,'claude.exe'));
});
test('the direct entry runs status in an isolated profile without spawning a client',t=>{
  const root=mkdtempSync(join(tmpdir(),'desk status '));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const env={HOME:root,USERPROFILE:root,PATH:'',SystemRoot:process.env.SystemRoot};
  const out=execFileSync(process.execPath,['scripts/pilot.mjs','status','--json'],{encoding:'utf8',env});
  const row=JSON.parse(out);
  assert.equal(row.plan.action,'status');assert.deepEqual(row.available,[]);
});
test('importing Pilot from stdin has no side effects',()=>{
  const out=execFileSync(process.execPath,['--input-type=module','-'],{encoding:'utf8',input:`import {executable} from './scripts/pilot.mjs'; console.log(typeof executable)`});
  assert.equal(out.trim(),'function');
});
const cwd=process.cwd();
const row={agent:'claude',pane_id:'w1:p1',cwd,agent_status:'idle',terminal_title:'private'};
const wait={...row,pane_id:'w2:p1',agent:'agy',agent_status:'blocked'};
function fixture(rows=[row]) {
  const calls=[],messages=[];
  const deps={env:{},find:name=>name,write:v=>messages.push(v),spawn:(bin,args,opts)=>{
    if (args[1]==='list') return {status:0,stdout:JSON.stringify({result:{agents:rows}})};
    calls.push([bin,args,opts.cwd]); return {status:0};
  }};
  return {calls,messages,deps,invoke:(...args)=>run(args,deps)};
}
test('only Pilot is shipped, including desktop launchers',()=>{
  const app=readFileSync('web/app.js','utf8');
  assert.doesNotMatch(app,/CRAFT_MODE_ONLY|legacyNav|control-page|workshop-page|setMode\(/);
  assert.doesNotMatch(readFileSync('web/index.html','utf8'),/mode-switch/);
  for(const file of ['package.json','desktop/package.json'])
    assert.doesNotMatch(readFileSync(file,'utf8'),/build:(?:workshop|control)/);
});
test('status is read only, blocked comes first, no titles or paths, at most three rows',()=>{
  const f=fixture([row,wait,row,row]);
  f.invoke();assert.match(f.messages[1],/agy/);assert.equal(f.messages.length,5);
  f.invoke('status','--json');assert.doesNotMatch(f.messages.at(-1),/private|cwd|terminal|Users/);
  assert.deepEqual(f.calls,[]);
});
test('go reuses the unique pane, never sends text or restarts after ambiguity',()=>{
  const f=fixture();f.invoke('go','--plan');f.invoke('go','--json');assert.equal(f.calls.length,0);
  f.invoke('go');assert.deepEqual(f.calls,[['herdr',['agent','focus',row.pane_id],cwd]]);
  const m=fixture([row,wait]);m.invoke('go');assert.equal(m.calls.length,0);
  m.invoke('focus',wait.pane_id);assert.equal(m.calls.length,1);
  assert.throws(()=>m.invoke('focus','unknown'));
  assert.equal(inventory([{...row,foreground_cwd:'/'}],cwd)[0].here,false);
});
test('explicit restore keeps provider, invokes interactive CLI with argv and no permission changes',()=>{
  for (const [client,flag] of Object.entries({codex:'resume',agy:'--conversation',claude:'--resume'})){
    const f=fixture();f.invoke('resume','abc','--agent',client);
    assert.deepEqual(f.calls,[[client,[flag,'abc'],cwd]]);
  }
  for (const args of [['resume','--full-auto'],['resume','abc'],['go','--agent','other'],['go','&&'],['focus'],['x']])
    assert.throws(()=>fixture().invoke(...args));
});
test('no silent fallback on missing agent or ambiguous herdr state',()=>{
  const f=fixture();f.deps.find=name=>name==='agy'?name:null;
  assert.throws(()=>f.invoke('go'));
  assert.throws(()=>f.invoke('new','--agent','codex'));
  f.invoke('new');assert.deepEqual(f.calls,[['agy',[],cwd]]);
  assert.equal(decide({command:'new'},inventory([wait],cwd),['agy','codex']).client,'codex');
  assert.equal(decide({command:'new'},[],['agy','codex'],'agy').client,'agy');
  assert.throws(()=>decide({command:'new'},[],[]));
});

test('unresolvable foreground and invalid pane metadata never start a duplicate',()=>{
  const f=fixture([{...row,foreground_cwd:'/missing-craft-directory-a0f4'}]);
  assert.throws(()=>f.invoke('go'),/无法核实/);
  assert.deepEqual(f.calls,[]);
  assert.throws(()=>inventory([{...row,pane_id:'--help'}],cwd));
});

test('next only switches to one uniquely blocked agent, rechecking before focus',()=>{
  const f=fixture([row,wait]);
  f.invoke('next');
  assert.deepEqual(f.calls,[['herdr',['agent','focus',wait.pane_id],cwd]]);
  const multiple=fixture([wait,{...wait,pane_id:'w2:p2'}]);
  multiple.invoke('next');
  assert.deepEqual(multiple.calls,[]);
  const idle=fixture([row]);idle.invoke('next');assert.deepEqual(idle.calls,[]);
  let n=0;
  idle.deps.spawn=()=>({status:0,stdout:JSON.stringify({result:{agents:[n++ ? row : wait]}})});
  assert.throws(()=>idle.invoke('next'),/候选已变化/);
});

test('background polls do not reset a reader or expand another task',async()=>{
  const {updateThread}=await import('../web/pilot-page.js');
  let writes=0;
  const detail=()=>({open:false,querySelector:()=>({textContent:'查看依据'})});
  const current=detail(),other=detail();
  const card=(cardId,item)=>({dataset:{cardId},querySelectorAll:()=>[item]});
  const thread={scrollTop:170,querySelectorAll:()=>writes ? [card('b',other),card('a',current)] : [card('a',detail())],
    set innerHTML(value){writes++;this.scrollTop=0;}};
  assert.equal(updateThread(thread,'same','same'),'same');
  assert.equal(writes,0);
  assert.equal(updateThread(thread,'changed','same'),'changed');
  assert.equal(thread.scrollTop,170);
  assert.equal(current.open,true);
  assert.equal(other.open,false);
});


test('local brief combines decisions with blocked panes and selects by reviewed samples only', t=>{
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'pilot-')));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'brief-latest.json');
  const stats={accepted:3,first:2,tokens:400,measured:3};
  const review={codex:stats,claude:{...stats,first:3},agy:{...stats,first:3,tokens:100}};
  const data={generated:new Date().toISOString(),status:'ready',today:{demo:false},week:{demo:false,routing:{review}},
    focus:{attention:['待决定','待验收','继续'].map(action=>({action,book:'demo',task:'test',note:'secret'}))}};
  function save(){writeFileSync(file,JSON.stringify(data),{mode:0o600});}
  save();
  const f=fixture([{...wait,cwd:dir},row]);
  f.deps.env.CRAFT_PILOT_BRIEF=file;
  f.invoke('status');
  assert.match(f.messages.join(' '),/待决定.*待验收/);
  assert.doesNotMatch(f.messages.join(' '),/secret|继续/);
  const plan=()=>{f.invoke('new','--kind','review','--json');return JSON.parse(f.messages.at(-1)).plan;};
  assert.equal(plan().client,'agy');
  assert.match(plan().reason,/3\/3.*33 Token/);
  f.invoke('go','--kind','review','--json');
  assert.equal(JSON.parse(f.messages.at(-1)).plan.pane,row.pane_id);
  f.deps.env.CRAFT_PILOT_EXHAUSTED='agy';
  assert.equal(plan().client,'claude');
  assert.throws(()=>f.invoke('new','--agent','agy'),/额度/);
  f.deps.env.CRAFT_PILOT_EXHAUSTED='agy,codex,claude';
  assert.throws(plan,/均已用尽/);
  delete f.deps.env.CRAFT_PILOT_EXHAUSTED;
  review.agy.measured=1;save();
  assert.match(plan().reason,/消耗缺测/);
  assert.equal(plan().client,'claude');
  review.agy.accepted=2;save();
  assert.match(plan().reason,/目录/);
  data.generated='2020-01-01';save();
  assert.match(plan().reason,/目录/);
  assert.throws(()=>f.invoke('status','--brief',file),/过期/);
  data.generated=new Date().toISOString();save();
  chmodSync(file,0o644);
  if(process.getuid)assert.throws(()=>f.invoke('status','--brief',file),/私有/);
  else assert.doesNotThrow(()=>f.invoke('status','--brief',file));
  assert.deepEqual(f.calls,[]);
});
