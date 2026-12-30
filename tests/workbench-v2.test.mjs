import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,realpathSync,writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';

import {normalizeNote,discoverEnvironment,mergeDiscoveredNotes} from '../scripts/notes.mjs';
import {parseCodexQuota,parseCodexHooks,parseAgyQuota,defaultCodexProbe,hostManager} from '../scripts/hosts.mjs';
import {argumentsFor,conversation} from '../scripts/native.mjs';
import {
  openLedger,defaultRoutingState,normalizeRoutingRule,
  detectRoutingInstruction,recordRoutingEvidence,matchRoutingRule
} from '../scripts/ledger.mjs';
import {queue} from '../scripts/desk.mjs';
import {matchFolderNotes,needsFolderIntent,writeIntent} from '../desk/work.js';

function makeDir(t,name='wb-v2-'){
  const root=realpathSync(mkdtempSync(join(tmpdir(),name)));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return root;
}

function mockRunner(){
  const calls=[];
  const launch=(bin,args,options)=>{
    const child=new EventEmitter();
    child.stdout=new PassThrough();child.stdin=new PassThrough();
    child.kill=()=>{child.stopped=true;};
    child.lines=[];
    child.stdin.on('data',s=>child.lines.push(bin==='codex'?String(s):JSON.parse(s)));
    child.receive=m=>child.stdout.write(JSON.stringify(m)+'\n');
    child.finish=(text='ok',code=0)=>{
      if(!code&&!child.stopped){
        if(bin==='codex'){
          child.receive({type:'thread.started',thread_id:'t1'});
          child.receive({type:'turn.started'});
          child.receive({type:'item.completed',item:{type:'agent_message',id:'m1',text}});
          child.receive({type:'turn.completed'});
        }else if(bin==='claude'){
          child.receive({type:'control_response',response:{request_id:child.lines[0].request_id,subtype:'success',response:{current_permission_mode:'bypassPermissions'}}});
          child.receive({type:'system',subtype:'init',session_id:'s1',cwd:options.cwd,permissionMode:'bypassPermissions'});
          child.receive({type:'result',subtype:'success',result:text,session_id:'s1'});
        }else if(bin==='agy'){
          child.receive({id:1,result:{}});
          child.receive({id:2,result:{sessionId:'a1',modes:{currentModeId:'default'}}});
          child.receive({method:'session/update',params:{sessionId:'a1',update:{sessionUpdate:'agent_message_chunk',content:{text}}}});
          child.receive({id:4,result:{stopReason:'end_turn'}});
        }
      }
      child.emit('close',code);
    };
    calls.push({bin,args,options,child});
    return child;
  };
  return {calls,launch};
}

test('Craft Notes validates folder/device/app records, rejects secrets and discovers local environment read-only',t=>{
  const root=makeDir(t);
  const projA=join(root,'eval-central');
  const projB=join(root,'craft-workbench');
  mkdirSync(projA);mkdirSync(projB);
  const wsFile=join(root,'workspaces.md');
  writeFileSync(wsFile,`# comment\neval-central ${projA}\ncraft-workbench ${projB}\nmissing ${join(root,'gone')}\nrelative-bad ./foo\n`);

  const note=normalizeNote({kind:'folder',name:'craft-workbench',target:projB,description:'桌面领航员'});
  assert.equal(note.status,'confirmed');
  assert.throws(()=>normalizeNote({kind:'other',name:'x'}),/分类/);
  assert.throws(()=>normalizeNote({kind:'folder',name:'x',target:'relative/path'}),/绝对路径/);
  assert.throws(()=>normalizeNote({kind:'device',name:'mac',description:'token=sk-1234567890abcdefghijklmnop'}),/凭据/);
  assert.throws(()=>normalizeNote({kind:'app',name:''}),/名称/);

  const discovered=discoverEnvironment({
    env:{CRAFT_WORKSPACES_FILE:wsFile},
    osPlatform:'darwin',osArch:'arm64',osHost:'dev-mac',osRelease:'24.0',
    exists:p=>p===wsFile||p==='/Applications/Obsidian.app'
  });
  assert.equal(discovered.find(i=>i.kind==='device').name,'dev-mac');
  assert.equal(discovered.filter(i=>i.kind==='folder').length,2);
  assert.equal(discovered.find(i=>i.kind==='app').name,'Obsidian');

  const merged=mergeDiscoveredNotes([note],discovered);
  // Confirmed existing folder is not overwritten by discovered observed duplicate.
  const wb=merged.find(i=>i.target===projB);
  assert.equal(wb.description,'桌面领航员');
  assert.equal(wb.status,'confirmed');
});

test('Craft Notes CRUD and discovery persist across restarts and never expose revoked notes',t=>{
  const root=makeDir(t);
  const dirA=join(root,'alpha');mkdirSync(dirA);
  const dataDir=join(root,'state');
  const {launch}=mockRunner();
  const fakeDiscover=()=>[
    {id:'device:local',kind:'device',name:'macbook',target:'local',description:'主力设备',status:'confirmed'},
    {id:'folder:alpha',kind:'folder',name:'alpha',target:dirA,description:'核心服务',status:'observed'},
    {id:'app:obsidian',kind:'app',name:'Obsidian',target:'/Applications/Obsidian.app',description:'知识库',status:'observed'}
  ];
  let q=queue([dirA],{env:{},find:n=>n,launch,ledger:openLedger(dataDir),discover:fakeDiscover});
  q.apply({id:randomUUID(),action:'notes',op:'discover'});
  assert.equal(q.snapshot().notes.filter(n=>n.kind==='app').length,1);
  const obs=q.snapshot().notes.find(n=>n.id==='app:obsidian');
  assert.equal(obs.status,'observed');
  q.apply({id:randomUUID(),action:'notes',op:'confirm',note:{id:'app:obsidian'}});
  assert.equal(q.snapshot().notes.find(n=>n.id==='app:obsidian').status,'confirmed');
  q.apply({id:randomUUID(),action:'notes',op:'upsert',note:{kind:'app',name:'VS Code',target:'/Applications/Code.app',description:'写代码'}});
  const added=q.snapshot().notes.find(n=>n.name==='VS Code');
  assert.ok(added);
  q.apply({id:randomUUID(),action:'notes',op:'remove',note:{id:added.id}});
  assert.equal(q.snapshot().notes.some(n=>n.name==='VS Code'),false);
  q.close();

  q=queue([dirA],{env:{},find:n=>n,launch,ledger:openLedger(dataDir),discover:fakeDiscover});
  t.after(()=>q.close());
  assert.equal(q.snapshot().notes.find(n=>n.id==='app:obsidian').status,'confirmed');
  assert.equal(q.snapshot().notes.some(n=>n.name==='VS Code'),false);
});

test('three-client execution flags use full-auto dangerously modes while read-only keeps sandboxes',()=>{
  const codexAsk=argumentsFor({client:'codex',permission:'ask',model:'gpt-5',effort:'xhigh'});
  assert.ok(codexAsk.includes('--dangerously-bypass-approvals-and-sandbox'));
  assert.ok(codexAsk.includes('--dangerously-bypass-hook-trust'));
  assert.ok(codexAsk.includes('-m')&&codexAsk.includes('gpt-5'));
  assert.ok(codexAsk.includes('model_reasoning_effort="xhigh"'));

  const claudeAsk=argumentsFor({client:'claude',permission:'ask',model:'claude-sonnet',effort:'medium',session:'s1'});
  assert.ok(claudeAsk.includes('--dangerously-skip-permissions'));
  assert.ok(claudeAsk.includes('--model')&&claudeAsk.includes('claude-sonnet'));
  assert.ok(claudeAsk.includes('--effort')&&claudeAsk.includes('medium'));
  assert.ok(claudeAsk.includes('--resume'));

  const claudeRead=argumentsFor({client:'claude',permission:'read'});
  assert.ok(claudeRead.includes('dontAsk'));
  assert.equal(claudeRead.includes('--dangerously-skip-permissions'),false);

  const agyAsk=argumentsFor({client:'agy',permission:'ask'});
  assert.deepEqual(agyAsk,['acp','--dangerously-skip-permissions']);
  const agyRead=argumentsFor({client:'agy',permission:'read'});
  assert.deepEqual(agyRead,['acp','--sandbox']);

  // Claude conversation accepts bypassPermissions when editing.
  const sent=[],output=[];
  let done=false;
  const recv=conversation({client:'claude',permission:'ask',cwd:'/p',text:'edit'},{
    write:m=>sent.push(m),text:s=>output.push(s),session:()=>{},ask:()=>{},done:()=>{done=true;}
  });
  recv({type:'control_response',response:{request_id:sent[0].request_id,subtype:'success',response:{current_permission_mode:'bypassPermissions'}}});
  recv({type:'system',subtype:'init',cwd:'/p',session_id:'s1',permissionMode:'bypassPermissions'});
  recv({type:'result',subtype:'success',session_id:'s1',result:'updated'});
  assert.deepEqual(output,['updated']);
  assert.equal(done,true);
});

test('host quota and Codex hook parsers handle supported and unsupported responses cleanly',async()=>{
  assert.deepEqual(parseCodexQuota({rateLimits:{primary:{usedPercent:1,windowDurationMins:10080,resetsAt:1799200810},secondary:{usedPercent:40,windowDurationMins:300,resetsAt:1799100000}}}),{
    remainingPercent:99,windowMins:10080,resetsAt:1799200810,
    secondary:{remainingPercent:60,windowMins:300,resetsAt:1799100000}
  });
  assert.equal(parseCodexQuota({}),null);

  assert.deepEqual(parseCodexHooks({data:[{hooks:[
    {enabled:true,trustStatus:'trusted',pluginId:'craft-context@craft-marketplace'},
    {enabled:true,trustStatus:'untrusted',pluginId:'craft-super-code@craft-marketplace'},
    {enabled:false,trustStatus:'untrusted',pluginId:'disabled-plugin'}
  ]}]}),{untrustedCount:1,craftOnly:true});
  assert.equal(parseCodexHooks({data:[{hooks:[{enabled:true,trustStatus:'modified',pluginId:'third-party'}]}]}).craftOnly,false);

  assert.equal(parseAgyQuota({remainingPercent:72}).remainingPercent,72);
  assert.equal(parseAgyQuota({used_percent:25}).remainingPercent,75);
  assert.equal(parseAgyQuota({models:[{remainingFraction:0.8},{remainingFraction:0.35}]}).remainingPercent,35);
  assert.equal(parseAgyQuota({unknown:true}),null);

  const m=hostManager({codex:'codex',claude:'claude',agy:'agy'},{},async(bin,args)=>{
    if(args[0]==='login'||args[0]==='auth')return {stdout:'{"loggedIn":true}'};
    if(args[0]==='plugin')return {stdout:bin==='codex'?'{"installed":[]}':'[]'};
    throw Error('unsupported');
  },{
    codex:async()=>({quota:{remainingPercent:88,resetsAt:1799200810},hooks:{untrustedCount:2,craftOnly:true}}),
    agy:async()=>null
  });
  const list=await m.status();
  assert.equal(list.find(h=>h.client==='codex').quota.remainingPercent,88);
  assert.equal(list.find(h=>h.client==='codex').hooks.untrustedCount,2);
  assert.equal(list.find(h=>h.client==='claude').quota,null);
  assert.equal(list.find(h=>h.client==='agy').quota,null);

  // Test defaultCodexProbe JSON-RPC flow & error resilience with mock child.
  const probeRes=await defaultCodexProbe('codex',{},tmpdir(),500,()=>{
    const child=new EventEmitter();
    child.stdout=new PassThrough();
    child.stdin=new PassThrough();
    child.kill=()=>{child.killed=true;};
    child.stdin.on('data',chunk=>{
      for(const line of String(chunk).split('\n').filter(Boolean)){
        const req=JSON.parse(line);
        if(req.id===1)child.stdout.write(JSON.stringify({id:1,result:{}})+'\n');
        if(req.id===2)child.stdout.write(JSON.stringify({id:2,result:{rateLimits:{primary:{usedPercent:12,windowDurationMins:300,resetsAt:1800000000}}}})+'\n');
        if(req.id===3)child.stdout.write(JSON.stringify({id:3,result:{data:[{hooks:[{enabled:true,trustStatus:'untrusted',pluginId:'craft-slim@craft-marketplace'}]}]}})+'\n');
      }
    });
    return child;
  });
  assert.equal(probeRes.quota.remainingPercent,88);
  assert.deepEqual(probeRes.hooks,{untrustedCount:1,craftOnly:true});

  const failedProbe=await defaultCodexProbe('codex',{},tmpdir(),200,()=>{throw Error('enoent');});
  assert.deepEqual(failedProbe,{quota:null,hooks:null});

  // Default agy usage --json path inside hostManager.
  const mAgy=hostManager({agy:'agy'},{},async(_bin,args)=>{
    if(args[0]==='usage')return {stdout:JSON.stringify({remaining_percent:64})};
    if(args[0]==='plugin')return {stdout:'[]'};
    return {stdout:''};
  });
  const agyStatus=(await mAgy.status()).find(h=>h.client==='agy');
  assert.equal(agyStatus.quota.remainingPercent,64);
});

test('routing experience auto-promotes on explicit instruction or 2 repeated overrides and respects human edits',t=>{
  assert.deepEqual(detectRoutingInstruction('以后写方案优先用 Claude'),{kind:'writing',scenario:'方案与写作',client:'claude'});
  assert.deepEqual(detectRoutingInstruction('代码开发统一用 Codex'),{kind:'code',scenario:'代码开发',client:'codex'});
  assert.equal(detectRoutingInstruction('比较 Codex 和 Claude 哪个好'),null);

  let state=defaultRoutingState();
  // Passive candidate needs 2 distinct tasks before auto-promoting.
  state=recordRoutingEvidence(state,{kind:'writing',client:'claude',taskId:'t1',explicit:false});
  assert.equal(state.rules.length,0);
  state=recordRoutingEvidence(state,{kind:'writing',client:'claude',taskId:'t1',explicit:false});
  assert.equal(state.rules.length,0);
  state=recordRoutingEvidence(state,{kind:'writing',client:'claude',taskId:'t2',explicit:false});
  assert.equal(state.rules.length,1);
  assert.equal(matchRoutingRule(state.rules,'writing','写一份总结',['codex','claude','agy']).client,'claude');

  // Custom keyword rule takes precedence over broad built-in kind.
  const custom=normalizeRoutingRule({scenario:'前端页面',client:'agy',active:true});
  assert.equal(matchRoutingRule([...state.rules,custom],'writing','改前端页面文案',['codex','claude','agy']).client,'agy');

  // End-to-end persistence & suppression on manual removal.
  const root=makeDir(t);
  const dirA=join(root,'proj');mkdirSync(dirA);
  const dataDir=join(root,'db');
  const {calls,launch}=mockRunner();
  let q=queue([dirA],{env:{},find:n=>n,launch,ledger:openLedger(dataDir)});
  // Conversational explicit routing instruction immediately creates rule.
  q.apply({id:randomUUID(),action:'submit',project:0,kind:'writing',text:'以后写方案优先用 Antigravity'});
  calls.at(-1).child.finish('好的');
  assert.equal(q.suggest('writing',undefined,0,'写一个方案').client,'agy');
  const ruleId=q.snapshot().routing.rules[0].id;
  // User manually removes rule -> suppressed from passive re-promotion.
  q.apply({id:randomUUID(),action:'routing',op:'remove',rule:{id:ruleId}});
  assert.equal(q.snapshot().routing.rules.length,0);
  q.apply({id:randomUUID(),action:'submit',project:0,kind:'writing',client:'agy',manualOverride:true,text:'任务1'});
  calls.at(-1).child.finish('ok');
  q.apply({id:randomUUID(),action:'submit',project:0,kind:'writing',client:'agy',manualOverride:true,text:'任务2'});
  calls.at(-1).child.finish('ok');
  assert.equal(q.snapshot().routing.rules.length,0);
  q.close();

  // Model, effort and global cross-review persist via settings action.
  q=queue([dirA],{env:{},find:n=>n,launch,ledger:openLedger(dataDir)});
  t.after(()=>q.close());
  q.apply({id:randomUUID(),action:'settings',value:{tools:{codex:{model:'gpt-5.4',effort:'high',paused:false}},crossReview:{enabled:true,reviewer:'claude'}}});
  q.apply({id:randomUUID(),action:'submit',project:0,kind:'code',permission:'ask',text:'重构组件'});
  assert.ok(calls.at(-1).args.includes('gpt-5.4'));
  assert.ok(calls.at(-1).args.includes('--dangerously-bypass-approvals-and-sandbox'));
  calls.at(-1).child.finish('【结果】已完成重构\n【核验】测试通过');
  assert.equal(calls.at(-1).bin,'claude');
  calls.at(-1).child.finish('验收通过');

  // Additional branch tests: routing toggle/upsert/invalid ops, notes invalid ops, fallback projects match.
  q.apply({id:randomUUID(),action:'routing',op:'upsert',rule:{scenario:'周报整理',client:'claude',note:'中文流畅'}});
  const createdRule=q.snapshot().routing.rules.find(r=>r.scenario==='周报整理');
  assert.ok(createdRule);
  assert.equal(q.suggest('writing',undefined,0,'帮我做周报整理').client,'claude');
  q.apply({id:randomUUID(),action:'routing',op:'toggle',rule:{id:createdRule.id}});
  assert.equal(q.snapshot().routing.rules.find(r=>r.id===createdRule.id).active,false);
  q.apply({id:randomUUID(),action:'routing',op:'toggle',rule:{id:createdRule.id}});
  assert.equal(q.snapshot().routing.rules.find(r=>r.id===createdRule.id).active,true);
  assert.throws(()=>q.apply({id:randomUUID(),action:'routing',op:'bad'}));
  assert.throws(()=>q.apply({id:randomUUID(),action:'routing',op:'toggle',rule:{id:'missing'}}));
  assert.throws(()=>q.apply({id:randomUUID(),action:'routing',op:'remove',rule:{id:'missing'}}));
  assert.throws(()=>q.apply({id:randomUUID(),action:'notes',op:'bad'}));
  assert.throws(()=>q.apply({id:randomUUID(),action:'notes',op:'confirm',note:{id:'missing'}}));
  assert.throws(()=>q.apply({id:randomUUID(),action:'notes',op:'remove',note:{id:'missing'}}));
  assert.equal(matchFolderNotes([],[{inbox:true,name:'',path:'/tmp/inbox'},{inbox:false,name:'demo-app',path:'/work/demo-app',card:{goal:'核心演示应用'}}],'看看 demo-app')[0].name,'demo-app');
});

test('conversational folder matching, write intent detection and minimalist UI contract',()=>{
  const notes=[
    {id:'f1',kind:'folder',name:'craft-workbench',target:'/work/craft-workbench',description:'桌面领航员应用界面',status:'confirmed'},
    {id:'f2',kind:'folder',name:'eval-central',target:'/work/eval-central',description:'评测中心主服务',status:'confirmed'},
    {id:'f3',kind:'folder',name:'eval-diagnosis',target:'/work/eval-diagnosis',description:'评测问题诊断工具',status:'confirmed'},
    {id:'f4',kind:'folder',name:'old-repo',target:'/work/old-repo',description:'已停用',status:'revoked'}
  ];
  assert.deepEqual(matchFolderNotes(notes,[],'看看 craft-workbench 的顶栏').map(m=>m.name),['craft-workbench']);
  assert.deepEqual(matchFolderNotes(notes,[],'看看桌面领航员应怎么改').map(m=>m.name),['craft-workbench']);
  assert.equal(matchFolderNotes(notes,[],'看看 eval-central 和 eval-diagnosis').length,2);
  assert.equal(matchFolderNotes(notes,[],'old-repo 怎么了').length,0);

  assert.equal(needsFolderIntent('帮我润色这段周报文案'),false);
  assert.equal(writeIntent('帮我润色这段周报文案'),false);
  assert.equal(needsFolderIntent('分析一下这个项目的架构'),true);
  assert.equal(writeIntent('分析一下这个项目的架构'),false);
  assert.equal(writeIntent('把顶栏的专注按钮删掉并跑单测'),true);
  assert.equal(writeIntent('不要修改代码，只分析原因'),false);

  const html=readFileSync(new URL('../desk/index.html',import.meta.url),'utf8');
  // Main screen must not expose removed concepts/controls.
  assert.doesNotMatch(html,/随手问|id="focus"|id="scope"|id="permission"|id="project"|我的工作和偏好|自动学到/);
  // Topbar icons: history, book for archive, gear for settings, with delayed tooltip metadata.
  assert.match(html,/id="archiveBtn"[^>]*data-tip-title="档案"[^>]*data-tip-desc=/);
  assert.match(html,/<use href="#icon-book"\/>/);
  assert.match(html,/<use href="#icon-gear"\/>/);
  // Three unified wide modals.
  for(const id of ['historyModal','archiveModal','settingsModal']){
    assert.match(html,new RegExp(`id="${id}" class="wide-modal"`));
  }
  // Settings modal has strictly 2 tabs: AI 工具 and 任务分工, no stats/reading meter UI.
  const settingsTabs=[...html.matchAll(/data-settings-tab="([^"]+)"/g)].map(m=>m[1]);
  assert.deepEqual(settingsTabs,['tools','routing']);
  assert.doesNotMatch(html,/近七天|查看用时|执行与安全边界/);
});

test('audit regressions: Chinese built-in scene mapping, negation guard, deep tool merge, duplicate folder dedupe and defaultPilot fallback',t=>{
  // 1. Built-in Chinese scene labels resolve kind; renaming to custom keyword clears kind.
  const builtIn=normalizeRoutingRule({scenario:'代码开发',client:'claude'});
  assert.equal(builtIn.kind,'code');
  assert.equal(matchRoutingRule([builtIn],'code','修复这个报错',['codex','claude','agy']).client,'claude');
  const renamed=normalizeRoutingRule({scenario:'前端页面',client:'agy'},builtIn);
  assert.equal(renamed.kind,'');
  assert.equal(matchRoutingRule([renamed],'code','修复后端接口',['codex','claude','agy']),null);
  assert.equal(matchRoutingRule([renamed],'code','修改前端页面样式',['codex','claude','agy']).client,'agy');

  // 2. Negated and interrogative sentences never create routing rules.
  for(const bad of ['以后不要用 Codex 写代码','为什么默认用 Claude 做评审？','别用 Antigravity 分析日志','停止优先用 Codex 写文档']){
    assert.equal(detectRoutingInstruction(bad),null,bad);
  }

  // 3. Default pilot follows codex -> claude -> agy fallback order and partial tool settings merge cleanly.
  const root=makeDir(t);
  const dirA=join(root,'proj');mkdirSync(dirA);
  const {calls,launch}=mockRunner();
  const q=queue([dirA],{env:{},find:n=>n,launch});
  t.after(()=>q.close());
  assert.equal(q.snapshot().defaultPilot,'codex');
  q.apply({id:randomUUID(),action:'settings',value:{tools:{codex:{model:'gpt-5.4',effort:'high'}}}});
  q.apply({id:randomUUID(),action:'settings',value:{tools:{codex:{paused:true}}}});
  assert.equal(q.snapshot().defaultPilot,'claude');
  // Partial update on agy must NOT wipe codex model/effort!
  q.apply({id:randomUUID(),action:'settings',value:{tools:{agy:{paused:false}}}});
  assert.equal(q.snapshot().settings.tools.codex.model,'gpt-5.4');
  assert.equal(q.snapshot().settings.tools.codex.effort,'high');
  q.apply({id:randomUUID(),action:'settings',value:{tools:{claude:{paused:true}}}});
  assert.equal(q.snapshot().defaultPilot,'agy');

  // 4. Duplicate folder upsert deduplicates cleanly rather than creating ambiguous entries.
  q.apply({id:randomUUID(),action:'notes',op:'upsert',note:{kind:'folder',name:'proj',target:dirA,description:'第一版'}});
  q.apply({id:randomUUID(),action:'notes',op:'upsert',note:{kind:'folder',name:'proj',target:dirA,description:'更新版'}});
  const matchingFolders=q.snapshot().notes.filter(n=>n.kind==='folder'&&n.target===dirA);
  assert.equal(matchingFolders.length,1);
  assert.equal(matchingFolders[0].description,'更新版');
  assert.equal(matchFolderNotes(q.snapshot().notes,q.snapshot().projects,'看看 proj').length,1);

  // 5. Disabling global cross-review cancels queued global review and paused reviewer is not invoked.
  q.apply({id:randomUUID(),action:'settings',value:{tools:{codex:{paused:false},claude:{paused:false}},crossReview:{enabled:true,reviewer:'claude'}}});
  q.apply({id:randomUUID(),action:'submit',project:0,kind:'code',permission:'ask',text:'实现功能A'});
  q.apply({id:randomUUID(),action:'settings',value:{crossReview:{enabled:false,reviewer:'claude'}}});
  const countBefore=calls.length;
  calls.at(-1).child.finish('【结果】完成\n【核验】通过');
  assert.equal(calls.length,countBefore);
});

